"""
Is the moneyness pattern in the ratio real, or is it tau leaking in?

Deep-OTM/ITM strikes are not evenly spread across time-to-expiry, so a raw moneyness
table can inherit the (large, real) time-to-expiry gradient. This cross-tabulates
ratio by moneyness WITHIN each tau bucket, using the per-observation point-in-time
delta so within-cell delta variation cannot distort it.

Run from repo root:
  PYTHONPATH=research/src research/.venv/bin/python research/src/moneyness_check.py
"""
from __future__ import annotations

import numpy as np
import pandas as pd

import analysis as A
from near_expiry_check import FINE_TAU

TAU_GROUPS = [(0, 360, "<6h"), (360, 1440, "6-24h"), (1440, 4320, "1-3d"),
              (4320, np.inf, "3d+")]
TAU_G_ORDER = [b[2] for b in TAU_GROUPS]


def main() -> None:
    df = A.load("research/data/ladder_delta.csv")
    rng = np.random.default_rng(A.RNG_SEED)

    # 60-min windows: long enough that staleness attenuation is small, short enough
    # that the endpoint delta still describes the window near expiry.
    d = A.diffs(df, lag=12, step_min=60)
    d = d[d["curve_delta_logit"] > A.MIN_DELTA].copy()
    d = d[(d["curve_delta"] * d["dS"]).abs() > 0.01]
    d["p_bin"] = [A.label_bin(p, A.P_BINS) for p in d["yes_mid"]]
    d["tau_g"] = [A.label_bin(m, TAU_GROUPS) for m in d["minutes_to_expiry"]]

    def ratio(s: pd.DataFrame) -> float:
        if len(s) < 300:
            return np.nan
        if len(s) > 40000:
            s = s.iloc[rng.choice(len(s), 40000, replace=False)]
        pred = (s["curve_delta_logit"] * s["dS"]).to_numpy(float)
        return A.robust_slope(pred, s["d_logit"].to_numpy(float), rng)

    print("RATIO by moneyness WITHIN each time-to-expiry band (60-min windows,")
    print("predicted move > 1 tick, per-observation point-in-time delta)\n")
    tab = {tg: {pb: ratio(d[(d.tau_g == tg) & (d.p_bin == pb)]) for pb in A.P_ORDER}
           for tg in TAU_G_ORDER}
    out = pd.DataFrame(tab).reindex(A.P_ORDER)
    print(out.to_string(float_format=lambda v: f"{v:8.3f}"))

    print("\nsample counts")
    cnt = {tg: {pb: int(((d.tau_g == tg) & (d.p_bin == pb)).sum()) for pb in A.P_ORDER}
           for tg in TAU_G_ORDER}
    print(pd.DataFrame(cnt).reindex(A.P_ORDER).to_string())

    print("\nspread across moneyness WITHIN a tau band (max - min):")
    for tg in TAU_G_ORDER:
        col = out[tg].dropna()
        if len(col) >= 3:
            print(f"  {tg:7s} {col.max() - col.min():+.3f}   "
                  f"({col.min():.3f} .. {col.max():.3f})")
    print("\nspread across tau WITHIN a moneyness band (max - min):")
    for pb in A.P_ORDER:
        row = out.loc[pb].dropna()
        if len(row) >= 3:
            print(f"  {pb:28s} {row.max() - row.min():+.3f}   "
                  f"({row.min():.3f} .. {row.max():.3f})")


if __name__ == "__main__":
    main()
