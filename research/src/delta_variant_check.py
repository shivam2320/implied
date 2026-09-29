"""
STEP 1b — did fattening the crash tail also fix curve delta's over-steepness?

ratio = measured price->odds slope / curve delta.  ratio ~ 1.0 means delta is right;
below 1.0 means delta is too steep. Prior work established the baseline pattern:
~1.0 for ITM/near-certain at >=1 day, ~0.60 for ATM/OTM inside 6 hours.

The measured market response is a property of the DATA and is IDENTICAL across variants
-- only the curve delta column changes. So this swaps the delta column and re-scores,
which makes the before/after strictly attributable to the fit variant.

Method (as established in the delta study): pooled ratio regression on 60-min windows,
restricted to windows whose predicted odds move clears one 1-cent tick. 60 min is long
enough that quote-staleness attenuation is small, short enough that the endpoint delta
still describes the window near expiry. Huber, not Theil-Sen (tick quantization pins a
median-based estimator at zero).

Run from repo root:
  research/.venv/bin/python research/src/delta_variant_check.py
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import HuberRegressor

RNG_SEED = 20260801
EPS = 1e-4
MIN_DELTA = 1e-7
VARIANTS = ["baseline", "B", "B2", "W"]

TAU_BINS = [(0, 60, "<1h"), (60, 180, "1-3h"), (180, 360, "3-6h"), (360, 720, "6-12h"),
            (720, 1440, "12-24h"), (1440, 4320, "1-3d"), (4320, np.inf, "3d+")]
TAU_ORDER = [b[2] for b in TAU_BINS]
P_BINS = [(0.00, 0.15, "longshot OTM (p<.15)"), (0.15, 0.40, "OTM (.15-.40)"),
          (0.40, 0.60, "ATM (.40-.60)"), (0.60, 0.85, "ITM (.60-.85)"),
          (0.85, 1.01, "near-certain ITM (p>.85)")]
P_ORDER = [b[2] for b in P_BINS]
TAU_GROUPS = [(0, 360, "<6h"), (360, 1440, "6-24h"), (1440, 4320, "1-3d"),
              (4320, np.inf, "3d+")]
TG_ORDER = [b[2] for b in TAU_GROUPS]


def label_bin(x, bins):
    for lo, hi, nm in bins:
        if lo <= x < hi:
            return nm
    return bins[-1][2]


def logit(p):
    p = np.clip(p, EPS, 1 - EPS)
    return np.log(p / (1 - p))


def robust_slope(x, y) -> float:
    x = np.asarray(x, float); y = np.asarray(y, float)
    ok = np.isfinite(x) & np.isfinite(y)
    x, y = x[ok], y[ok]
    if len(x) < 50 or np.std(x) == 0 or np.std(y) == 0:
        return np.nan
    sx, sy = float(np.std(x)), float(np.std(y))
    try:
        h = HuberRegressor(epsilon=1.5, alpha=0.0, max_iter=200)
        h.fit((x / sx).reshape(-1, 1), y / sy)
        return float(h.coef_[0]) * sy / sx
    except Exception:
        return float(np.polyfit(x, y, 1)[0])


def load(path: Path) -> pd.DataFrame:
    cols = (["event", "ts", "strike", "yes_mid", "btc_close", "minutes_to_expiry"]
            + [f"cd_{v}" for v in VARIANTS] + [f"cdl_{v}" for v in VARIANTS])
    df = pd.read_csv(path, parse_dates=["ts"], usecols=cols,
                     dtype={"event": "category", "strike": "float32",
                            "minutes_to_expiry": "float32"})
    return df.sort_values(["event", "strike", "ts"], kind="mergesort").reset_index(drop=True)


def windows(df: pd.DataFrame, lag: int, step_min: int) -> pd.DataFrame:
    out = df.copy()
    out["lg"] = logit(df["yes_mid"].to_numpy())
    g = out.groupby(["event", "strike"], sort=False, observed=True)
    out["d_ts"] = g["ts"].diff(lag).dt.total_seconds() / 60.0
    out["dS"] = g["btc_close"].diff(lag)
    out["d_logit"] = g["lg"].diff(lag)
    ok = (out["d_ts"] == step_min) & out["dS"].notna() & out["d_logit"].notna()
    return out[ok].copy()


def ratio_for(s: pd.DataFrame, v: str, rng) -> float:
    """Ratio for one variant on a COMMON window set.

    The tick filter (predicted move > 1 cent) is defined by the BASELINE delta for every
    variant. If each variant filtered on its own delta, a variant with larger deltas
    would admit smaller BTC moves -- which are more quantization-attenuated -- and score
    artificially low. Same rows for everyone; only the delta column changes.
    """
    s = s[(s["cdl_baseline"] > MIN_DELTA) & (s[f"cdl_{v}"] > MIN_DELTA)]
    s = s[(s["cd_baseline"] * s["dS"]).abs() > 0.01]
    if len(s) < 300:
        return np.nan
    if len(s) > 40000:
        s = s.iloc[rng.choice(len(s), 40000, replace=False)]
    pred = (s[f"cdl_{v}"] * s["dS"]).to_numpy(float)
    return robust_slope(pred, s["d_logit"].to_numpy(float))


def main() -> None:
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "research/data/delta_variants.csv")
    df = load(path)
    print(f"{len(df):,} rows | {df['event'].nunique()} events")
    rng = np.random.default_rng(RNG_SEED)

    d = windows(df, lag=12, step_min=60)
    d["tau_bin"] = [label_bin(m, TAU_BINS) for m in d["minutes_to_expiry"]]
    d["tau_g"] = [label_bin(m, TAU_GROUPS) for m in d["minutes_to_expiry"]]
    d["p_bin"] = [label_bin(p, P_BINS) for p in d["yes_mid"]]
    print(f"{len(d):,} 60-min windows\n")

    print("=" * 84)
    print("DELTA RATIO by time-to-expiry, per variant   (1.00 = curve delta correct)")
    print("=" * 84)
    tab = {v: {b: ratio_for(d[d.tau_bin == b], v, rng) for b in TAU_ORDER} for v in VARIANTS}
    t = pd.DataFrame(tab).reindex(TAU_ORDER)
    for v in VARIANTS[1:]:
        t[f"{v}-base"] = t[v] - t["baseline"]
    print(t.to_string(float_format=lambda x: f"{x:8.3f}"))

    print("\n" + "=" * 84)
    print("DELTA RATIO by moneyness x tau, per variant")
    print("(the worst baseline cells were near-expiry ATM/OTM at ~0.60)")
    print("=" * 84)
    for v in VARIANTS:
        print(f"\n--- {v} ---")
        m = {tg: {pb: ratio_for(d[(d.tau_g == tg) & (d.p_bin == pb)], v, rng)
                  for pb in P_ORDER} for tg in TG_ORDER}
        print(pd.DataFrame(m).reindex(P_ORDER).to_string(float_format=lambda x: f"{x:8.3f}"))

    print("\n" + "=" * 84)
    print("HOW MUCH DID THE DELTA ITSELF CHANGE?  median cd_variant / cd_baseline")
    print("(if delta barely moved, the shape change does not drive delta)")
    print("=" * 84)
    base = d["cd_baseline"].replace(0, np.nan)
    mag = {}
    for v in VARIANTS[1:]:
        d[f"_r_{v}"] = d[f"cd_{v}"] / base
        mag[v] = d.groupby("tau_bin", observed=True)[f"_r_{v}"].median()
    print(pd.DataFrame(mag).reindex(TAU_ORDER).to_string(float_format=lambda x: f"{x:8.3f}"))

    # ── Summary scoreboard: is the delta error shrinking as the tail is fixed? ──
    print("\n" + "=" * 84)
    print("DELTA SCOREBOARD — how far from correct, across moneyness x tau cells")
    print("(0.000 would mean curve delta is exactly right everywhere)")
    print("=" * 84)
    rows = []
    for v in VARIANTS:
        cells = [ratio_for(d[(d.tau_g == tg) & (d.p_bin == pb)], v, rng)
                 for tg in TG_ORDER for pb in P_ORDER]
        cells = np.array([c for c in cells if np.isfinite(c)])
        near = [ratio_for(d[(d.tau_g == "<6h") & (d.p_bin == pb)], v, rng) for pb in P_ORDER]
        near = np.array([c for c in near if np.isfinite(c)])
        rows.append({"variant": v,
                     "median |ratio-1| all cells": float(np.median(np.abs(cells - 1))),
                     "worst cell": float(cells.min()),
                     "median ratio <6h": float(np.median(near))})
    print(pd.DataFrame(rows).to_string(index=False, float_format=lambda x: f"{x:8.3f}"))

    print("\nLongshot-OTM column across ALL tenors is the tell: if it is flat and")
    print("unmoved by every tail variant -- including at 3d+ where the tail audit")
    print("says calibration is FINE -- then that error cannot be a tail problem.")


if __name__ == "__main__":
    main()
