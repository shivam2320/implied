"""
Is curve delta correct?

Measure the true price->odds slope from historical Polymarket ladders and compare it
directly against the production bump-and-reprice curve delta (extracted point-in-time
by research/src/extract.ts, which imports the real production fit).

    ratio = real_measured_slope / curve_delta
        ~1.0  -> curve delta correct
        <1.0  -> too big by that factor (odds move LESS than predicted)
        >1.0  -> too small

Because the market reacts fast, the measurement window is not a confound: we use 5-min
windows and confirm stability at 10 min.

Run: research/.venv/bin/python research/src/analysis.py [ladder_csv]
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.stats import theilslopes
from sklearn.linear_model import HuberRegressor

# Matches production cfg.debias.logitEps.
EPS = 1e-4
# A cell needs this many usable windows before we trust a slope from it.
MIN_OBS = 40
# Theil-Sen is O(n^2) exactly; above this many pairs we take a random-pair median
# instead, which estimates the same slope in linear time.
MAX_PAIRS = 200_000
MAX_OBS = 4000
RNG_SEED = 12345
# Curve deltas below this are numerically meaningless as a ratio denominator
# (1e-7 prob/$ = 0.001 probability points per $100 BTC move).
MIN_DELTA = 1e-7

TAU_BINS = [(0, 60, "<1h"), (60, 360, "1-6h"), (360, 1440, "6-24h"),
            (1440, 4320, "1-3d"), (4320, np.inf, "3d+")]
TAU_ORDER = [b[2] for b in TAU_BINS]

P_BINS = [(0.00, 0.15, "longshot OTM (p<.15)"), (0.15, 0.40, "OTM (.15-.40)"),
          (0.40, 0.60, "ATM (.40-.60)"), (0.60, 0.85, "ITM (.60-.85)"),
          (0.85, 1.01, "near-certain ITM (p>.85)")]
P_ORDER = [b[2] for b in P_BINS]

LM_BINS = [(-np.inf, -0.03, "lm < -3%"), (-0.03, -0.01, "-3%..-1%"),
           (-0.01, 0.01, "|lm| < 1% (ATM)"), (0.01, 0.03, "+1%..+3%"),
           (0.03, np.inf, "lm > +3%")]
LM_ORDER = [b[2] for b in LM_BINS]


def logit(p: np.ndarray) -> np.ndarray:
    p = np.clip(p, EPS, 1 - EPS)
    return np.log(p / (1 - p))


def label_bin(x: float, bins) -> str:
    for lo, hi, name in bins:
        if lo <= x < hi:
            return name
    return bins[-1][2]


def robust_slope(x: np.ndarray, y: np.ndarray, rng: np.random.Generator | None = None) -> float:
    """Huber robust regression slope.

    WHY HUBER AND NOT THEIL-SEN. `yes_mid` is quoted on a 1-cent grid. Over a 5-min
    window the typical BTC move implies an odds change smaller than one tick, so the
    single most common realized response is EXACTLY ZERO -- often a majority of bars.
    Theil-Sen takes the MEDIAN pairwise slope, so once >50% of responses are zero its
    estimate collapses to 0 regardless of the true slope. That is a quantization
    artifact, not a measurement.

    Rounding to the tick grid is symmetric and therefore roughly unbiased in the MEAN,
    so a mean-type estimator recovers the slope. Huber is the mean-type estimator that
    still downweights the news-driven outlier bars, which is exactly what we need:
    news scatters points around the price-only trend without tilting it.

    `theilsen_slope` below is kept as a cross-check on the subset of windows where the
    move is large enough that quantization cannot dominate.
    """
    x = np.asarray(x, float)
    y = np.asarray(y, float)
    ok = np.isfinite(x) & np.isfinite(y)
    x, y = x[ok], y[ok]
    if len(x) < 10 or np.std(x) == 0 or np.std(y) == 0:
        return np.nan
    # Scale both axes to O(1) so Huber's epsilon means the same thing everywhere.
    sx, sy = float(np.std(x)), float(np.std(y))
    try:
        h = HuberRegressor(epsilon=1.5, alpha=0.0, max_iter=200)
        h.fit((x / sx).reshape(-1, 1), y / sy)
        return float(h.coef_[0]) * sy / sx
    except Exception:
        return float(np.polyfit(x, y, 1)[0])


def robust_partial_slope(X: np.ndarray, y: np.ndarray) -> float:
    """Huber regression of y on multiple regressors; returns the FIRST coefficient.

    Used for the level-based estimator: regress logit(odds) on (btc_close, ln tau) so
    the price coefficient is not contaminated by time decay, which also moves the odds
    over a cell's life and is correlated with price whenever BTC trended.
    """
    X = np.asarray(X, float)
    y = np.asarray(y, float)
    ok = np.isfinite(y) & np.all(np.isfinite(X), axis=1)
    X, y = X[ok], y[ok]
    if len(y) < 20 or np.std(y) == 0:
        return np.nan
    sx = X.std(axis=0)
    if np.any(sx == 0):
        return np.nan
    sy = float(np.std(y))
    try:
        h = HuberRegressor(epsilon=1.5, alpha=1e-6, max_iter=300)
        h.fit(X / sx, y / sy)
        return float(h.coef_[0]) * sy / sx[0]
    except Exception:
        return np.nan


def theilsen_slope(x: np.ndarray, y: np.ndarray, rng: np.random.Generator | None = None) -> float:
    """Median-of-pairwise-slopes. Exact for small n, random-pair median above
    MAX_PAIRS. See `robust_slope` for why this is a cross-check, not the headline."""
    x = np.asarray(x, float)
    y = np.asarray(y, float)
    ok = np.isfinite(x) & np.isfinite(y)
    x, y = x[ok], y[ok]
    n = len(x)
    if n < 10 or np.std(x) == 0:
        return np.nan
    xtol = max(1e-12, 1e-3 * float(np.std(x)))
    if n * (n - 1) // 2 <= MAX_PAIRS:
        return float(theilslopes(y, x)[0])
    rng = rng or np.random.default_rng(RNG_SEED)
    i = rng.integers(0, n, MAX_PAIRS)
    j = rng.integers(0, n, MAX_PAIRS)
    dx = x[j] - x[i]
    keep = np.abs(dx) > xtol
    if keep.sum() < 100:
        return np.nan
    return float(np.median((y[j] - y[i])[keep] / dx[keep]))


# ─── Load + build per-window changes ────────────────────────────────────────────

def load(path: Path) -> pd.DataFrame:
    # ~7M rows; keep it lean but leave the price/delta columns at float64 (the deltas
    # are ~1e-5 and the differencing below is sensitive).
    df = pd.read_csv(
        path,
        parse_dates=["ts"],
        usecols=["event", "ts", "strike", "yes_mid", "btc_close", "minutes_to_expiry",
                 "log_moneyness", "curve_delta", "curve_delta_logit", "fit_rmse"],
        dtype={"event": "category", "strike": "float32", "minutes_to_expiry": "float32",
               "log_moneyness": "float32", "fit_rmse": "float32"},
    )
    df = df.sort_values(["event", "strike", "ts"], kind="mergesort").reset_index(drop=True)
    return df


def diffs(df: pd.DataFrame, lag: int, step_min: int) -> pd.DataFrame:
    """Windowed changes within each (event, strike) contract.

    `lag` rows at the extractor's stride. Rows are only kept when the elapsed time is
    exactly the intended window, so gaps in the tape never masquerade as a window.
    """
    out = df.copy()
    out["lg"] = logit(df["yes_mid"].to_numpy())
    # observed=True matters: `event` is categorical, and without it pandas builds the
    # full event x strike cartesian product (millions of empty groups).
    g = out.groupby(["event", "strike"], sort=False, observed=True)
    out["d_ts"] = g["ts"].diff(lag).dt.total_seconds() / 60.0
    out["dS"] = g["btc_close"].diff(lag)
    out["d_p"] = g["yes_mid"].diff(lag)
    out["d_logit"] = g["lg"].diff(lag)
    ok = (out["d_ts"] == step_min) & out["dS"].notna() & out["d_logit"].notna()
    return out[ok].copy()


def add_bins(df: pd.DataFrame) -> pd.DataFrame:
    df = df.copy()
    df["tau_bin"] = [label_bin(m, TAU_BINS) for m in df["minutes_to_expiry"]]
    return df


# ─── Cell construction + filters ────────────────────────────────────────────────

def cell_key(d: pd.DataFrame) -> pd.Series:
    """One cell = (event, strike, tau_bin), as a single string key -- avoids
    float/categorical tuple-hashing surprises when matching groups back to cells."""
    return (d["event"].astype(str) + "|" + d["strike"].astype(int).astype(str)
            + "|" + d["tau_bin"].astype(str))


def build_cells(d: pd.DataFrame) -> pd.DataFrame:
    """One cell = (event, strike, tau_bin). Returns cells that survive the quality
    filters, with per-cell diagnostics attached."""
    d = d.copy()
    d["_pinned"] = ((d["yes_mid"] <= 0.01) | (d["yes_mid"] >= 0.99)).astype(float)
    d["_midr"] = np.round(d["yes_mid"], 4)
    g = d.groupby(["event", "strike", "tau_bin"], sort=False, observed=True)
    cells = g.agg(
        n=("yes_mid", "size"),
        p_med=("yes_mid", "median"),
        lm_med=("log_moneyness", "median"),
        n_distinct=("_midr", "nunique"),
        pinned_frac=("_pinned", "mean"),
        delta_med=("curve_delta", "median"),
        delta_logit_med=("curve_delta_logit", "median"),
        dS_std=("dS", "std"),
        fit_rmse_med=("fit_rmse", "median"),
    ).reset_index()
    cells["cell_key"] = cell_key(cells)

    cells["keep"] = (
        (cells["n"] >= MIN_OBS)
        # Tick-floored near-certain markets: odds physically cannot move, so any ratio
        # from them is garbage. Filter on being PINNED, not on probability level -- a
        # genuinely-moving p=0.95 contract is exactly what we want in the ITM bucket.
        & (cells["pinned_frac"] <= 0.50)
        & (cells["n_distinct"] >= 8)
        & (cells["dS_std"] > 0)
        & (cells["delta_med"] > MIN_DELTA)
        & (cells["delta_logit_med"] > MIN_DELTA)
    )
    return cells


# ─── The three slope estimators ─────────────────────────────────────────────────

def measure_cell(c: pd.DataFrame, rng: np.random.Generator) -> dict:
    """Per-cell measured slopes.

    A  direct probability regression : d_p     ~ dS        -> prob  per $
    B  logit regression (as spec'd)  : d_logit ~ dS        -> logit per $, and
                                       x p(1-p)            -> prob  per $
    C  binned                        : median p per BTC bucket, slope across buckets
    D  ratio regression              : d_logit ~ (curve_delta_logit * dS); slope IS
                                       the ratio, no unit conversion at all
    """
    if len(c) > MAX_OBS:
        c = c.iloc[rng.choice(len(c), MAX_OBS, replace=False)]
    dS = c["dS"].to_numpy(float)
    d_p = c["d_p"].to_numpy(float)
    d_lg = c["d_logit"].to_numpy(float)

    slope_prob_direct = robust_slope(dS, d_p, rng)
    slope_logit = robust_slope(dS, d_lg, rng)

    p_med = float(np.median(c["yes_mid"]))
    jac = p_med * (1 - p_med)  # dp/dlogit at the cell's operating point
    slope_prob_from_logit = slope_logit * jac if np.isfinite(slope_logit) else np.nan

    # C0 — LEVEL regression, decay-controlled. logit(p) ~ btc_close + ln(tau).
    # Levels, not differences, so a stale/slow-to-requote book cannot attenuate it;
    # ln(tau) absorbs time decay, which otherwise leaks into the price coefficient
    # whenever BTC trended over the cell's life.
    btc = c["btc_close"].to_numpy(float)
    tau = np.log(np.maximum(c["minutes_to_expiry"].to_numpy(float), 1.0))
    slope_level_logit = robust_partial_slope(np.column_stack([btc, tau]), c["lg"].to_numpy(float))

    # C — binned levels: bin BTC into quantile buckets, median odds per bucket, slope
    # across bucket medians. Independent of both the differencing and of C0.
    slope_binned = np.nan
    if np.ptp(btc) > 0:
        try:
            q = pd.qcut(btc, 8, duplicates="drop", labels=False)
            b = pd.DataFrame({"q": q, "btc": btc, "p": c["yes_mid"].to_numpy(float)})
            m = b.groupby("q").median()
            if len(m) >= 4:
                # bucket medians only: exact Theil-Sen, and `robust_slope`'s n>=10
                # guard does not apply to an 8-point curve.
                slope_binned = float(theilslopes(m["p"].to_numpy(), m["btc"].to_numpy())[0])
        except ValueError:
            pass

    # D — ratio regression: realized d_logit against predicted d_logit.
    pred = c["curve_delta_logit"].to_numpy(float) * dS
    ratio_reg = robust_slope(pred, d_lg, rng)

    # Theil-Sen cross-check, restricted to windows whose PREDICTED odds move exceeds
    # one tick -- where quantization cannot pin the median response at zero.
    pred_p = np.abs(c["curve_delta"].to_numpy(float) * dS)
    big = pred_p > 0.01
    slope_logit_ts = theilsen_slope(dS[big], d_lg[big], rng) if big.sum() >= 20 else np.nan

    return {
        "slope_prob_direct": slope_prob_direct,
        "slope_logit": slope_logit,
        "slope_prob_from_logit": slope_prob_from_logit,
        "slope_binned": slope_binned,
        "ratio_reg": ratio_reg,
        "slope_logit_ts": slope_logit_ts,
        "slope_level_logit": slope_level_logit,
        "slope_level_prob": slope_level_logit * jac if np.isfinite(slope_level_logit) else np.nan,
        "n_big": int(big.sum()),
        "btc_span": float(np.ptp(btc)),
        # Quantization diagnostic: share of windows where the odds did not tick at all.
        "zero_resp_frac": float(np.mean(d_p == 0)),
    }


def measure_all(d: pd.DataFrame, cells: pd.DataFrame, tag: str = "") -> pd.DataFrame:
    rng = np.random.default_rng(RNG_SEED)
    keep = set(cells.loc[cells["keep"], "cell_key"])
    recs = []
    d = d.copy()
    d["cell_key"] = cell_key(d)
    total = len(keep)
    for key, c in d[d["cell_key"].isin(keep)].groupby("cell_key", sort=False, observed=True):
        r = measure_cell(c, rng)
        r["cell_key"] = key
        recs.append(r)
        if len(recs) % 2000 == 0:
            print(f"    {tag} {len(recs):,}/{total:,} cells", flush=True)
    m = pd.DataFrame(recs).merge(cells.drop(columns=["keep"]), on="cell_key", how="left")

    m["ratio_prob"] = m["slope_prob_from_logit"] / m["delta_med"]
    m["ratio_prob_direct"] = m["slope_prob_direct"] / m["delta_med"]
    m["ratio_logit"] = m["slope_logit"] / m["delta_logit_med"]
    m["ratio_binned"] = m["slope_binned"] / m["delta_med"]
    m["ratio_logit_ts"] = m["slope_logit_ts"] / m["delta_logit_med"]
    m["ratio_level"] = m["slope_level_logit"] / m["delta_logit_med"]
    m["ratio_level_prob"] = m["slope_level_prob"] / m["delta_med"]
    # The level estimator needs the price to have actually moved within the cell,
    # otherwise the price coefficient is not identified.
    m.loc[m["btc_span"] < 0.003 * 100_000, ["ratio_level", "ratio_level_prob"]] = np.nan

    m["p_bin"] = [label_bin(p, P_BINS) for p in m["p_med"]]
    m["lm_bin"] = [label_bin(x, LM_BINS) for x in m["lm_med"]]
    return m


# ─── Reporting ──────────────────────────────────────────────────────────────────

def q(x, p):
    x = np.asarray(x, float)
    x = x[np.isfinite(x)]
    return float(np.quantile(x, p)) if len(x) else np.nan


def summarize(x) -> dict:
    x = np.asarray(x, float)
    x = x[np.isfinite(x)]
    return {"n": len(x), "median": q(x, .5), "mean": float(np.mean(x)) if len(x) else np.nan,
            "p25": q(x, .25), "p75": q(x, .75), "p10": q(x, .10), "p90": q(x, .90)}


def table(m: pd.DataFrame, by: str, order: list, col: str = "ratio_level") -> pd.DataFrame:
    rows = []
    for b in order:
        s = m[m[by] == b]
        if len(s) == 0:
            continue
        d = summarize(s[col])
        d[by] = b
        d["iqr"] = d["p75"] - d["p25"]
        rows.append(d)
    return pd.DataFrame(rows).set_index(by)[["n", "median", "mean", "p25", "p75", "iqr"]]


def fmt(df: pd.DataFrame) -> str:
    return df.to_string(float_format=lambda v: f"{v:8.3f}")


def move_size_table(d: pd.DataFrame, edges=None, names=None) -> pd.DataFrame:
    """Ratio by |BTC move| size, pooled. Slope of realized d_logit on predicted
    d_logit inside each move bucket -- the slope IS the ratio.

    Move size is intrinsically a difference concept, so this MUST be run on a long
    window (where the window scan shows attenuation has died out). On 5-min bars it
    measures quote staleness, not curve delta.
    """
    d = d[d["curve_delta_logit"] > MIN_DELTA].copy()
    d["absdS"] = d["dS"].abs()
    edges = edges or [0, 100, 250, 500, 1000, 2000, np.inf]
    names = names or ["$0-100", "$100-250", "$250-500", "$500-1k", "$1k-2k", "$2k+"]
    rng = np.random.default_rng(RNG_SEED)
    rows = []
    for (lo, hi), nm in zip(zip(edges[:-1], edges[1:]), names):
        s = d[(d["absdS"] >= lo) & (d["absdS"] < hi)]
        if len(s) < 200:
            continue
        n_all = len(s)
        if len(s) > 40000:
            s = s.iloc[rng.choice(len(s), 40000, replace=False)]
        pred = (s["curve_delta_logit"] * s["dS"]).to_numpy(float)
        rows.append({"move": nm, "n": n_all,
                     "ratio": robust_slope(pred, s["d_logit"].to_numpy(float), rng)})
    return pd.DataFrame(rows).set_index("move")


def main() -> None:
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "research/data/ladder_delta.csv")
    print(f"loading {path} ...")
    df = load(path)
    print(f"  {len(df):,} rows  {df['event'].nunique()} events  "
          f"{df['ts'].min()} .. {df['ts'].max()}")

    d5 = add_bins(diffs(df, lag=1, step_min=5))
    d10 = add_bins(diffs(df, lag=2, step_min=10))
    print(f"  5-min windows: {len(d5):,}   10-min windows: {len(d10):,}")

    cells = build_cells(d5)
    kept = cells[cells["keep"]]
    print(f"\ncells (event x strike x tau_bin): {len(cells):,}  kept {len(kept):,} "
          f"({100*len(kept)/max(len(cells),1):.1f}%)")
    drop = cells[~cells["keep"]]
    print(f"  dropped: too few obs {int((drop['n'] < MIN_OBS).sum()):,} | "
          f"tick-pinned {int((drop['pinned_frac'] > .50).sum()):,} | "
          f"frozen(<8 distinct) {int((drop['n_distinct'] < 8).sum()):,} | "
          f"delta~0 {int((drop['delta_med'] <= MIN_DELTA).sum()):,}")

    m5 = measure_all(d5, cells, tag="5min")
    print(f"  measured {len(m5):,} cells")

    print("\n" + "=" * 78)
    print("STEP 1+2+3 — OVERALL:  ratio = measured slope / curve delta")
    print("=" * 78)
    print("units: probability per $1 BTC (curve delta's own unit)")
    ov = pd.DataFrame({
        k: summarize(m5[k]) for k in
        ["ratio_level", "ratio_level_prob", "ratio_binned", "ratio_prob",
         "ratio_prob_direct", "ratio_logit", "ratio_reg", "ratio_logit_ts"]
    }).T[["n", "median", "mean", "p25", "p75", "p10", "p90"]]
    ov.index = [
        "LEVEL logit~btc+lnTau  (HEADLINE)",
        "LEVEL ->probability units",
        "LEVEL binned (median p per btc bucket)",
        "diff 5min logit-reg ->prob  [attenuated]",
        "diff 5min direct prob-reg   [attenuated]",
        "diff 5min logit-space       [attenuated]",
        "diff 5min ratio-regression  [attenuated]",
        "diff 5min Theil-Sen big moves [atten.]",
    ]
    print(fmt(ov))
    print("\n  LEVEL estimators use odds LEVELS vs price (staleness-immune, decay-controlled).")
    print("  diff estimators use 5-min CHANGES and are attenuated by quote staleness")
    print("  -- see the window scan below. They are reported, not used as the answer.")

    print(f"\nquantization diagnostic — share of 5-min windows where odds did not tick:")
    print(f"  median across cells {q(m5['zero_resp_frac'], .5):.1%}   "
          f"p25 {q(m5['zero_resp_frac'], .25):.1%}   p75 {q(m5['zero_resp_frac'], .75):.1%}")
    print("  (this is why the headline uses Huber, not a median-based estimator)")

    print("\nmagnitude sanity (same order?):")
    print(f"  measured slope (LEVEL)  median {q(m5['slope_level_prob'], .5):.3e} prob/$"
          f"   = {q(m5['slope_level_prob'], .5)*1e4:.2f} pp per $100")
    print(f"  curve delta             median {q(m5['delta_med'], .5):.3e} prob/$"
          f"   = {q(m5['delta_med'], .5)*1e4:.2f} pp per $100")

    # Window scan — is the difference-based slope stable in the window, as the
    # market-reacts-fast prior implies? If it climbs with the window and then
    # plateaus, the climb is quote staleness and the PLATEAU is the true ratio.
    print("\n" + "=" * 78)
    print("WINDOW SCAN — is the difference-based slope window-invariant?")
    print("=" * 78)
    scan = []
    d_long = d10
    for lag, mins in [(1, 5), (2, 10), (4, 20), (6, 30), (12, 60), (24, 120), (48, 240)]:
        dd = add_bins(diffs(df, lag=lag, step_min=mins))
        if len(dd) < 5000:
            continue
        cc = build_cells(dd)
        mm = measure_all(dd, cc, tag=f"{mins}min")
        scan.append({"window_min": mins, "cells": len(mm),
                     "median_ratio": q(mm["ratio_prob"], .5),
                     "zero_resp": q(mm["zero_resp_frac"], .5)})
        if mins == 240:
            d_long = dd
        print(f"  {mins:4d} min   cells {len(mm):6,}   median ratio {scan[-1]['median_ratio']:6.3f}"
              f"   no-tick windows {scan[-1]['zero_resp']:5.1%}", flush=True)
    scan = pd.DataFrame(scan)
    r5 = float(scan.loc[scan.window_min == 5, "median_ratio"].iloc[0])
    r10 = float(scan.loc[scan.window_min == 10, "median_ratio"].iloc[0])
    rel = abs(r10 - r5) / max(abs(r5), 1e-9)
    print(f"\n  5 -> 10 min change: {100*rel:.1f}%  "
          f"-> {'STABLE' if rel < 0.10 else '*** NOT STABLE — FLAGGED ***'}")
    if rel >= 0.10:
        print("  The difference-based slope is NOT window-invariant: it is attenuated by")
        print("  quote staleness (odds do not requote every bar), so short windows")
        print("  understate the true slope. The LEVEL estimator below is immune to this")
        print("  and is the headline. The scan's plateau is the cross-check.")
    tail_v = scan["median_ratio"].tail(3).to_numpy()
    print(f"  plateau of the scan (longest 3 windows): {np.median(tail_v):.3f}")

    print("\nmethod agreement — the two INDEPENDENT level estimators (regression vs binned):")
    both = m5.dropna(subset=["ratio_level", "ratio_binned"])
    if len(both):
        rr = (both["ratio_binned"] / both["ratio_level"]).replace([np.inf, -np.inf], np.nan).dropna()
        print(f"  binned / level-regression: median {q(rr,.5):.3f}  p25 {q(rr,.25):.3f}  "
              f"p75 {q(rr,.75):.3f}  (n={len(rr)})")
        print(f"  {'AGREE' if abs(q(rr,.5)-1) < 0.15 else '*** DIVERGE — FLAG ***'}")

    print("\n" + "=" * 78)
    print("STEP 3 — BY BUCKET  (ratio = measured / curve delta, probability per $1)")
    print("=" * 78)
    print("\nBY MONEYNESS (odds level):")
    print(fmt(table(m5, "p_bin", P_ORDER)))
    print("\nBY LOG-MONEYNESS  lm = ln(spot/strike):")
    print(fmt(table(m5, "lm_bin", LM_ORDER)))
    print("\nBY TIME-TO-EXPIRY:")
    print(fmt(table(m5, "tau_bin", TAU_ORDER)))
    print("\nBY BTC MOVE SIZE (pooled ratio regression on 240-min windows,")
    print("where the window scan shows staleness attenuation has died out):")
    print(fmt(move_size_table(d_long)))
    print("\n  same table on 5-min windows — measures STALENESS, not curve delta,")
    print("  shown only to make the attenuation visible:")
    print(fmt(move_size_table(d5, edges=[0, 25, 50, 100, 200, 400, np.inf],
                              names=["$0-25", "$25-50", "$50-100", "$100-200",
                                     "$200-400", "$400+"])))

    print("\ncross-check — INDEPENDENT binned-level ratio by moneyness bucket:")
    print(fmt(table(m5, "p_bin", P_ORDER, col="ratio_binned")))

    # ── Step 4: which of the four shapes? ──
    print("\n" + "=" * 78)
    print("STEP 4 — PATTERN  (on the headline LEVEL estimator)")
    print("=" * 78)
    med = q(m5["ratio_level"], .5)
    bucket_meds = {}
    for by, order in (("p_bin", P_ORDER), ("tau_bin", TAU_ORDER), ("lm_bin", LM_ORDER)):
        t = table(m5, by, order)
        for b in t.index:
            if t.loc[b, "n"] >= 30:
                bucket_meds[f"{by}:{b}"] = t.loc[b, "median"]
    vals = np.array(list(bucket_meds.values()), float)
    spread = (vals.max() - vals.min()) / max(abs(med), 1e-9)
    iqr_within = q(m5["ratio_level"], .75) - q(m5["ratio_level"], .25)
    finite = m5["ratio_level"][np.isfinite(m5["ratio_level"])]
    print(f"  overall median ratio      {med:.3f}")
    print(f"  bucket medians            {vals.min():.3f} .. {vals.max():.3f}")
    print(f"  across-bucket spread      {100*spread:.1f}% of the overall median")
    print(f"  within-bucket IQR         {iqr_within:.3f} ({100*iqr_within/max(abs(med),1e-9):.0f}% of median)")
    print(f"  mean vs median            mean {finite.mean():.3f} vs median {med:.3f}"
          f"   {'(diverge — trust the median)' if abs(finite.mean()-med) > 0.15*abs(med) else '(agree)'}")
    print(f"  bootstrap 95% CI on median: ", end="")
    bs = np.random.default_rng(RNG_SEED)
    fv = finite.to_numpy()
    meds = [np.median(fv[bs.integers(0, len(fv), len(fv))]) for _ in range(400)]
    print(f"[{np.quantile(meds, .025):.3f}, {np.quantile(meds, .975):.3f}]")
    print(f"\n  prior under test was ratio ~= 0.85 (curve delta ~15% too steep):")
    lo, hi = np.quantile(meds, .025), np.quantile(meds, .975)
    print(f"    {'CONSISTENT' if lo <= 0.85 <= hi else 'REFUTED'} — 0.85 is "
          f"{'inside' if lo <= 0.85 <= hi else 'outside'} the CI [{lo:.3f}, {hi:.3f}]")

    out = Path("research/data/cell_ratios.parquet")
    m5.to_parquet(out)
    print(f"\nper-cell results -> {out}")


if __name__ == "__main__":
    main()
