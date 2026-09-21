"""Out-of-sample champion/challenger validation for momentum residual attribution.

The extractor gives every model the same price/quote windows. This script freezes the
split at 2026-05-01, fits one smooth pass-through challenger on training only, and
reports calibration, residual spot leakage, robust error, bid/ask consistency, and
event-clustered bootstrap intervals on the untouched holdout.

Run:
  research/.venv/bin/python research/src/counterfactual_validation.py \
    research/data/counterfactual_60m.csv.gz \
    research/data/counterfactual_60m_summary.json
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import HuberRegressor

TRAIN_END = pd.Timestamp("2026-05-01", tz="UTC")
RNG_SEED = 20260901
N_BOOT = 500
MAX_TRAIN_ROWS = 300_000
MIN_BASELINE_MOVE = 0.01
EPS = 1e-4

MODELS = {
    "M0 current-fit linear (raw)": "m0_current_linear",
    "M1 shipped current-fit linear": "m1_current_corrected",
    "M2 previous-fit linear": "m2_previous_linear",
    "M3 previous-fit exact (raw)": "m3_previous_exact",
    "M4 previous-fit exact + tau": "m4_previous_exact_corrected",
}

TAU_BANDS = [
    (0, 360, "<6h"),
    (360, 1440, "6-24h"),
    (1440, 4320, "1-3d"),
    (4320, np.inf, "3d+"),
]


def logit(p: np.ndarray) -> np.ndarray:
    clipped = np.clip(np.asarray(p, float), EPS, 1 - EPS)
    return np.log(clipped / (1 - clipped))


def sigmoid(x: np.ndarray) -> np.ndarray:
    x = np.asarray(x, float)
    return np.where(x >= 0, 1 / (1 + np.exp(-x)), np.exp(x) / (1 + np.exp(x)))


def load(path: Path) -> pd.DataFrame:
    df = pd.read_csv(path, parse_dates=["from_ts", "to_ts"])
    for column in ("from_ts", "to_ts"):
        if df[column].dt.tz is None:
            df[column] = df[column].dt.tz_localize("UTC")
    required = {
        "event", "p_from", "p_to", "dS", "tau_min", "stale_mid", "pinned",
        "actual_dp", "actual_dlogit",
        *(f"{prefix}_{unit}" for prefix in MODELS.values() for unit in ("dp", "dlogit")),
    }
    missing = sorted(required - set(df.columns))
    if missing:
        raise ValueError(f"missing columns: {', '.join(missing)}")
    return df


def pass_through_features(df: pd.DataFrame, prediction: np.ndarray) -> np.ndarray:
    tau_h = np.maximum(df["tau_min"].to_numpy(float) / 60, 1 / 60)
    z_tau = np.clip(np.log1p(tau_h) / 5, 0, 2)
    tail = np.abs(2 * df["p_from"].to_numpy(float) - 1)
    log_return = np.abs(np.log(df["spot_to"].to_numpy(float) / df["spot_from"].to_numpy(float)))
    move = np.clip(log_return / 0.02, 0, 2)
    basis = np.column_stack([np.ones(len(df)), z_tau, z_tau**2, tail, tail**2, move])
    return prediction[:, None] * basis


def fit_pass_through(train: pd.DataFrame, rng: np.random.Generator) -> tuple[HuberRegressor, np.ndarray]:
    if len(train) > MAX_TRAIN_ROWS:
        train = train.iloc[rng.choice(len(train), MAX_TRAIN_ROWS, replace=False)]
    base = train["m4_previous_exact_corrected_dlogit"].to_numpy(float)
    x = pass_through_features(train, base)
    y = train["actual_dlogit"].to_numpy(float)
    scale = np.maximum(np.std(x, axis=0), 1e-9)
    model = HuberRegressor(epsilon=1.5, alpha=1e-4, fit_intercept=False, max_iter=500)
    model.fit(x / scale, y)
    return model, scale


def predict_pass_through(model: HuberRegressor, scale: np.ndarray, df: pd.DataFrame) -> np.ndarray:
    base = df["m4_previous_exact_corrected_dlogit"].to_numpy(float)
    raw = model.predict(pass_through_features(df, base) / scale)
    ratio = np.divide(raw, base, out=np.ones_like(raw), where=np.abs(base) > 1e-12)
    return base * np.clip(ratio, 0, 1.5)


def tau_band_mask(df: pd.DataFrame, low: float, high: float) -> np.ndarray:
    return (df["tau_min"].to_numpy(float) >= low) & (df["tau_min"].to_numpy(float) < high)


def fit_stratified_pass_through(
    train: pd.DataFrame, rng: np.random.Generator,
) -> dict[str, tuple[HuberRegressor, np.ndarray]]:
    models = {}
    for low, high, label in TAU_BANDS:
        cell = train[tau_band_mask(train, low, high)]
        if len(cell) < 1_000:
            continue
        models[label] = fit_pass_through(cell, rng)
    return models


def predict_stratified_pass_through(
    models: dict[str, tuple[HuberRegressor, np.ndarray]], df: pd.DataFrame,
) -> np.ndarray:
    prediction = np.full(len(df), np.nan)
    for low, high, label in TAU_BANDS:
        mask = tau_band_mask(df, low, high)
        if not mask.any() or label not in models:
            continue
        model, scale = models[label]
        prediction[mask] = predict_pass_through(model, scale, df.loc[mask])
    return prediction


def cluster_bootstrap_slope(df: pd.DataFrame, pred_col: str, rng: np.random.Generator) -> tuple[float, float]:
    parts = []
    for _, group in df.groupby("event", sort=False, observed=True):
        x = group[pred_col].to_numpy(float)
        y = group["actual_dlogit"].to_numpy(float)
        parts.append((float(np.dot(x, y)), float(np.dot(x, x))))
    if len(parts) < 5:
        return np.nan, np.nan
    stats = np.asarray(parts)
    slopes = np.empty(N_BOOT)
    for index in range(N_BOOT):
        sample = stats[rng.integers(0, len(stats), len(stats))].sum(axis=0)
        slopes[index] = sample[0] / sample[1] if sample[1] > 0 else np.nan
    return tuple(float(value) for value in np.nanquantile(slopes, [0.025, 0.975]))


def metrics(df: pd.DataFrame, prefix: str, rng: np.random.Generator) -> dict[str, float | int | None]:
    pred = df[f"{prefix}_dlogit"].to_numpy(float)
    actual = df["actual_dlogit"].to_numpy(float)
    residual = actual - pred
    dlog_spot = np.log(df["spot_to"].to_numpy(float) / df["spot_from"].to_numpy(float))
    denom = float(np.dot(pred, pred))
    slope = float(np.dot(pred, actual) / denom) if denom > 0 else np.nan
    intercept = float(np.mean(actual - slope * pred)) if np.isfinite(slope) else np.nan
    corr = float(np.corrcoef(residual, dlog_spot)[0, 1]) if np.std(residual) and np.std(dlog_spot) else np.nan
    low, high = cluster_bootstrap_slope(df, f"{prefix}_dlogit", rng)

    available = df["bid_to"].notna() & df["ask_to"].notna()
    inside = np.nan
    if available.any():
        counterfactual = sigmoid(logit(df.loc[available, "p_from"].to_numpy()) + pred[available.to_numpy()])
        inside = float(np.mean(
            (counterfactual >= df.loc[available, "bid_to"].to_numpy(float)) &
            (counterfactual <= df.loc[available, "ask_to"].to_numpy(float))))
    return {
        "n": int(len(df)),
        "calibration_slope": slope,
        "slope_ci_low": low,
        "slope_ci_high": high,
        "intercept_logit": intercept,
        "residual_spot_corr": corr,
        "residual_mae_logit": float(np.median(np.abs(residual))),
        "residual_rmse_logit": float(np.sqrt(np.mean(residual**2))),
        "residual_sd_logit": float(np.std(residual)),
        "book_coverage": None if not np.isfinite(inside) else inside,
        "book_rows": int(available.sum()),
    }


def clean_common(df: pd.DataFrame) -> pd.DataFrame:
    numeric = ["actual_dlogit", "dS", *(f"{prefix}_dlogit" for prefix in MODELS.values())]
    finite = np.all(np.isfinite(df[numeric].to_numpy(float)), axis=1)
    common = df[finite & (df["pinned"] == 0) & (df["dS"] != 0)].copy()
    # One common, predeclared row set for all variants prevents model-dependent selection.
    common = common[np.abs(common["m0_current_linear_dp"]) >= MIN_BASELINE_MOVE]
    return common


def print_table(rows: list[dict[str, object]]) -> None:
    frame = pd.DataFrame(rows)
    columns = ["model", "n", "calibration_slope", "slope_ci_low", "slope_ci_high",
               "residual_spot_corr", "residual_mae_logit", "residual_sd_logit", "book_coverage"]
    print(frame[columns].to_string(index=False, float_format=lambda value: f"{value:8.4f}"))


def main() -> None:
    input_path = Path(sys.argv[1] if len(sys.argv) > 1 else "research/data/counterfactual_60m.csv.gz")
    output_path = Path(sys.argv[2] if len(sys.argv) > 2 else "research/data/counterfactual_60m_summary.json")
    rng = np.random.default_rng(RNG_SEED)
    raw = load(input_path)
    common = clean_common(raw)
    train = common[common["to_ts"] < TRAIN_END].copy()
    holdout_all = common[common["to_ts"] >= TRAIN_END].copy()
    holdout = holdout_all[holdout_all["stale_mid"] == 0].copy()
    if train.empty or holdout.empty:
        raise ValueError(
            f"split has train={len(train):,}, fresh holdout={len(holdout):,}; "
            "run the extractor over dates on both sides of 2026-05-01")

    pass_model, feature_scale = fit_pass_through(train, rng)
    common["m5_pass_through_dlogit"] = predict_pass_through(pass_model, feature_scale, common)
    common["m5_pass_through_dp"] = sigmoid(
        logit(common["p_from"].to_numpy()) + common["m5_pass_through_dlogit"].to_numpy()) - common["p_from"].to_numpy()
    stratified_models = fit_stratified_pass_through(train, rng)
    common["m6_stratified_pass_through_dlogit"] = predict_stratified_pass_through(stratified_models, common)
    common["m6_stratified_pass_through_dp"] = sigmoid(
        logit(common["p_from"].to_numpy()) + common["m6_stratified_pass_through_dlogit"].to_numpy()) - common["p_from"].to_numpy()
    holdout_all = common[common["to_ts"] >= TRAIN_END].copy()
    holdout = holdout_all[holdout_all["stale_mid"] == 0].copy()

    print("=" * 116)
    print("FROZEN-SURFACE COUNTERFACTUAL VALIDATION — untouched holdout, fresh quote windows")
    print("=" * 116)
    print(f"raw={len(raw):,} common={len(common):,} train={len(train):,} "
          f"holdout={len(holdout_all):,} fresh_holdout={len(holdout):,}")
    print(f"holdout stale/no-tick rate: {1 - len(holdout) / max(len(holdout_all), 1):.1%}")
    print(f"common filter: not pinned, nonzero spot move, baseline mechanical move >= {MIN_BASELINE_MOVE:.2f}")

    result_rows = []
    summary: dict[str, object] = {
        "input": str(input_path),
        "train_end": str(TRAIN_END),
        "counts": {
            "raw": len(raw), "common": len(common), "train": len(train),
            "holdout_all": len(holdout_all), "holdout_fresh": len(holdout),
        },
        "models": {},
        "by_tau": {},
    }
    evaluation_models = {
        **MODELS,
        "M5 M4 + global pass-through": "m5_pass_through",
        "M6 M4 + expiry-stratified pass-through": "m6_stratified_pass_through",
    }
    for label, prefix in evaluation_models.items():
        score = metrics(holdout, prefix, rng)
        result_rows.append({"model": label, **score})
        summary["models"][label] = score
    print_table(result_rows)

    print("\nBY TIME TO EXPIRY")
    for low, high, label in TAU_BANDS:
        cell = holdout[(holdout["tau_min"] >= low) & (holdout["tau_min"] < high)]
        if len(cell) < 200:
            continue
        rows = []
        for model_label, prefix in evaluation_models.items():
            score = metrics(cell, prefix, rng)
            rows.append({"model": model_label, **score})
        print(f"\n{label}  rows={len(cell):,}")
        print_table(rows)
        summary["by_tau"][label] = {row["model"]: {key: value for key, value in row.items() if key != "model"} for row in rows}

    baseline = summary["models"]["M1 shipped current-fit linear"]
    challenger = summary["models"]["M6 M4 + expiry-stratified pass-through"]
    improvement = 1 - challenger["residual_mae_logit"] / baseline["residual_mae_logit"]
    key_cells = list(summary["by_tau"].values())
    cell_scores = [cell["M6 M4 + expiry-stratified pass-through"] for cell in key_cells]
    gates = {
        "calibration_slope_0.95_1.05": 0.95 <= challenger["calibration_slope"] <= 1.05,
        "residual_spot_corr_abs_below_0.05": abs(challenger["residual_spot_corr"]) < 0.05,
        "mae_improvement_at_least_10pct": improvement >= 0.10,
        "slope_ci_contains_one": challenger["slope_ci_low"] <= 1 <= challenger["slope_ci_high"],
        "every_tau_cell_slope_0.90_1.10": all(0.90 <= cell["calibration_slope"] <= 1.10 for cell in cell_scores),
        "every_tau_cell_residual_corr_abs_below_0.05": all(
            abs(cell["residual_spot_corr"]) < 0.05 for cell in cell_scores),
    }
    summary["gates"] = {**gates, "mae_improvement_vs_m1": improvement}
    print("\nPROVISIONAL GATES (must all pass before shadow deployment)")
    for gate, passed in gates.items():
        print(f"  {'PASS' if passed else 'FAIL'}  {gate}")
    print(f"  MAE improvement vs M1: {improvement:.1%}")

    output_path.parent.mkdir(parents=True, exist_ok=True)
    output_path.write_text(json.dumps(summary, indent=2, allow_nan=False) + "\n")
    print(f"\nsummary -> {output_path}")


if __name__ == "__main__":
    main()
