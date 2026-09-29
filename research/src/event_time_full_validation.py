"""Event-time spot-only versus spot-plus-time counterfactual validation.

Runs only after `event_time_readiness.py` passes unless `--force` is supplied. The
estimator supports terminal HIT_PRICE, PRICE_RANGE, and officially anchored UP_DOWN
contracts. Touch/dip contracts remain excluded.
"""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.special import ndtr
from sklearn.linear_model import HuberRegressor

EPS = 1e-4
HORIZONS_MIN = [1, 2, 5, 15, 30, 60]


def logit(value: float) -> float:
    p = np.clip(value, EPS, 1 - EPS)
    return float(np.log(p / (1 - p)))


def cdf(strike: float, params: dict, shift: float = 0) -> float:
    if not strike or strike <= 0:
        return 0.0
    z1 = (np.log(strike) - (float(params["mu1"]) + shift)) / float(params["sigma1"])
    z2 = (np.log(strike) - (float(params["mu2"]) + shift)) / float(params["sigma2"])
    lam = float(params["lambda"])
    return float(lam * ndtr(z1) + (1 - lam) * ndtr(z2))


def native_quote(structure: dict, reference: float | None, params: dict, shift: float) -> float | None:
    kind = structure.get("kind")
    if kind == "HIT_PRICE" and structure.get("basis") != "touch":
        strike = float(structure.get("strike", 0))
        mass = cdf(strike, params, shift)
        return 1 - mass if structure.get("comparator") == "gte" else mass
    if kind == "PRICE_RANGE":
        low, high = structure.get("lower"), structure.get("upper")
        if low is None or high is None:
            return None
        return cdf(float(high), params, shift) - cdf(float(low), params, shift)
    if kind == "UP_DOWN" and reference is not None and reference > 0:
        mass = cdf(float(reference), params, shift)
        return 1 - mass if structure.get("direction") == "up" else mass
    return None


def translated(params: dict, shift: float) -> dict:
    return {**params, "mu1": float(params["mu1"]) + shift, "mu2": float(params["mu2"]) + shift}


def frozen_time(params: dict, from_spot: float, to_spot: float,
                from_tau_h: float, to_tau_h: float) -> dict | None:
    if not (from_spot > 0 and to_spot > 0 and from_tau_h > 0
            and 0 <= to_tau_h <= from_tau_h):
        return None
    ratio = to_tau_h / from_tau_h
    return {
        **params,
        "mu1": np.log(to_spot) + (float(params["mu1"]) - np.log(from_spot)) * ratio,
        "mu2": np.log(to_spot) + (float(params["mu2"]) - np.log(from_spot)) * ratio,
        "sigma1": max(float(params["sigma1"]) * np.sqrt(ratio), 1e-12),
        "sigma2": max(float(params["sigma2"]) * np.sqrt(ratio), 1e-12),
    }


def attach_spot(quotes: pd.DataFrame, spots: pd.DataFrame) -> pd.DataFrame:
    spot = spots[["received_at", "price"]].sort_values("received_at").rename(
        columns={"received_at": "spot_received_at", "price": "spot"})
    return pd.merge_asof(
        quotes.sort_values("received_at"), spot,
        left_on="received_at", right_on="spot_received_at",
        direction="nearest", tolerance=pd.Timedelta(seconds=90),
    )


def attach_fits(quotes: pd.DataFrame, fits: pd.DataFrame) -> pd.DataFrame:
    pieces = []
    fits = fits.rename(columns={
        "observed_at": "fit_observed_at", "spot": "fit_spot", "params": "fit_params",
        "fit_rmse": "prior_fit_rmse",
    })
    for expiry, group in quotes.groupby("expires_at", sort=False):
        candidates = fits[fits["expires_at"] == expiry]
        if candidates.empty:
            continue
        pieces.append(pd.merge_asof(
            group.sort_values("received_at"), candidates.sort_values("fit_observed_at"),
            left_on="received_at", right_on="fit_observed_at", direction="backward",
            tolerance=pd.Timedelta(minutes=15), suffixes=("", "_fit"),
        ))
    return pd.concat(pieces, ignore_index=True) if pieces else quotes.iloc[0:0].copy()


def build_windows(data: pd.DataFrame) -> pd.DataFrame:
    records = []
    for market_id, group in data.groupby("market_id", sort=False):
        g = group.sort_values("received_at").reset_index(drop=True)
        times = g["received_at"].astype("int64").to_numpy()
        for horizon in HORIZONS_MIN:
            targets = times + horizon * 60 * 1_000_000_000
            future_index = np.searchsorted(times, targets, side="left")
            valid = (future_index < len(g))
            starts = np.flatnonzero(valid)
            ends = future_index[valid]
            close_enough = times[ends] <= targets[starts] + 90 * 1_000_000_000
            for start, end in zip(starts[close_enough], ends[close_enough]):
                a, b = g.iloc[start], g.iloc[end]
                if not (0.01 < a.midpoint < 0.99 and 0.01 < b.midpoint < 0.99):
                    continue
                if a.spread > 0.05 or b.spread > 0.05 or not (a.spot > 0 and b.spot > 0):
                    continue
                try:
                    raw_params = json.loads(a.fit_params)
                    structure = json.loads(a.structure)
                except (TypeError, json.JSONDecodeError):
                    continue
                reference = None if pd.isna(a.reference_price) else float(a.reference_price)
                if not (a.fit_spot > 0):
                    continue
                params = translated(raw_params, np.log(float(a.spot) / float(a.fit_spot)))
                q0 = native_quote(structure, reference, params, 0)
                q_spot = native_quote(structure, reference, params, np.log(float(b.spot) / float(a.spot)))
                tau_a = max(0, (a.expires_at - a.received_at).total_seconds() / 3600)
                tau_b = max(0, (a.expires_at - b.received_at).total_seconds() / 3600)
                evolved = frozen_time(params, float(a.spot), float(b.spot), tau_a, tau_b)
                q_time = None if evolved is None else native_quote(structure, reference, evolved, 0)
                if q0 is None or q_spot is None or q_time is None or not (
                    0 < q0 < 1 and 0 < q_spot < 1 and 0 < q_time < 1
                ):
                    continue
                actual_dp = float(b.midpoint) - float(a.midpoint)
                actual_dlogit = logit(float(b.midpoint)) - logit(float(a.midpoint))
                spot_dp = q_spot - q0
                time_dp = q_time - q0
                records.append({
                    "market_id": market_id, "start_at": a.received_at, "horizon_min": horizon,
                    "family": structure.get("kind"), "tau_hours": tau_a,
                    "actual_dp": actual_dp, "actual_dlogit": actual_dlogit,
                    "spot_dp": spot_dp, "time_dp": time_dp,
                    "spot_dlogit": logit(q_spot) - logit(q0),
                    "time_dlogit": logit(q_time) - logit(q0),
                    "start_mid": float(a.midpoint), "end_bid": float(b.best_bid), "end_ask": float(b.best_ask),
                    "spot_log_return": np.log(float(b.spot) / float(a.spot)),
                })
    return pd.DataFrame(records)


def score(cell: pd.DataFrame, model: str) -> dict:
    x = cell[f"{model}_dp"].to_numpy(float)
    y = cell["actual_dp"].to_numpy(float)
    if len(cell) < 200 or np.std(x) == 0:
        return {"n": int(len(cell)), "status": "insufficient"}
    slope = float(np.dot(x, y) / np.dot(x, x))
    residual = y - slope * x
    raw_residual = y - x
    predicted_mid = np.clip(cell["start_mid"].to_numpy(float) + x, EPS, 1-EPS)
    inside = ((predicted_mid >= cell["end_bid"].to_numpy(float)) &
              (predicted_mid <= cell["end_ask"].to_numpy(float)))
    x_logit = cell[f"{model}_dlogit"].to_numpy(float)
    y_logit = cell["actual_dlogit"].to_numpy(float)
    return {
        "n": int(len(cell)), "status": "estimated", "pass_through": slope,
        "raw_residual_spot_corr": float(np.corrcoef(raw_residual, cell["spot_log_return"])[0, 1]),
        "raw_residual_mae_probability": float(np.mean(np.abs(raw_residual))),
        "raw_residual_mae_logit": float(np.mean(np.abs(y_logit-x_logit))),
        "counterfactual_inside_future_book": float(inside.mean()),
    }


def main() -> None:
    prefix = Path(sys.argv[1] if len(sys.argv) > 1 else "research/data/event_time")
    output = Path(sys.argv[2] if len(sys.argv) > 2 else f"{prefix}.response.json")
    force = "--force" in sys.argv
    readiness_path = Path(f"{prefix}.readiness.json")
    readiness = json.loads(readiness_path.read_text()) if readiness_path.exists() else {"ready": False}
    if not readiness.get("ready") and not force:
        result = {"status": "not_ready", "readiness": readiness, "estimates": {}}
        output.write_text(json.dumps(result, indent=2) + "\n")
        print(json.dumps(result, indent=2))
        return

    quotes = pd.read_csv(
        f"{prefix}.quotes.csv.gz",
        parse_dates=["observed_at", "received_at", "expires_at"],
    )
    spots = pd.read_csv(f"{prefix}.spots.csv.gz", parse_dates=["received_at"])
    fits = pd.read_csv(f"{prefix}.fits.csv.gz", parse_dates=["expires_at", "observed_at"])
    quotes = quotes[(quotes["observed_at_source"] == "exchange")]
    latency = (quotes["received_at"] - quotes["observed_at"]).dt.total_seconds()
    quotes = quotes[(latency >= -5) & (latency <= 60)]
    data = attach_fits(attach_spot(quotes, spots).dropna(subset=["spot"]), fits)
    windows = build_windows(data)
    estimates = {}
    by_family = {}
    if not windows.empty:
        estimates = {
            str(h): {model: score(windows[windows["horizon_min"] == h], model)
                     for model in ("spot", "time")}
            for h in HORIZONS_MIN
        }
        by_family = {
            str(family): {
                str(h): {model: score(cell[cell["horizon_min"] == h], model)
                         for model in ("spot", "time")}
                for h in HORIZONS_MIN
            }
            for family, cell in windows.groupby("family", observed=True)
        }
    result = {
        "status": "estimated" if windows.size else "insufficient_supported_windows",
        "supported_contracts": ["terminal_hit_price", "price_range", "officially_anchored_up_down"],
        "touch_dip_excluded": True,
        "window_rows": int(len(windows)),
        "estimates": estimates,
        "by_family": by_family,
    }
    output.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n")
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
