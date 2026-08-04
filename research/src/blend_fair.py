"""
Corrected head-to-head: production vs the best blend, on a STRICTLY COMMON row set.

Why this exists. The (1,0) blend anchors the wide mixture component, which drives the
delta to exactly ZERO for strikes priced entirely by that component -- longshot OTM and
near-certain ITM. A `delta > MIN_DELTA` guard then silently drops those rows from the
blend's regression while production keeps them, so the blend gets scored on an easier,
non-random subset. Survival is only ~42-45% in the near-expiry corners.

Here both models are scored on exactly the same rows: those valid under BOTH. Anything
the blend gains has to be a real gain, not a change of sample.

Run from repo root:
  research/.venv/bin/python research/src/blend_fair.py
"""
from __future__ import annotations

import numpy as np
import pandas as pd

from blend_analysis import (GRID, GRID_LABEL, MIN_DELTA, P_ORDER, TG_ORDER, load,
                            robust_slope, score, windows, fmt, RNG_SEED)


def fair_ratio(s: pd.DataFrame, k: str, mask_cols: list, rng) -> float:
    ok = np.ones(len(s), bool)
    for c in mask_cols:
        ok &= (s[c] > MIN_DELTA).to_numpy()
    s = s[ok]
    s = s[(s["cd_prod"] * s["dS"]).abs() > 0.01]
    if len(s) < 300:
        return np.nan
    if len(s) > 40000:
        s = s.iloc[rng.choice(len(s), 40000, replace=False)]
    return robust_slope((s[f"cdl_{k}"] * s["dS"]).to_numpy(float),
                        s["d_logit"].to_numpy(float), rng)


def grid(w, k, mask_cols, rng):
    m = {tg: {pb: fair_ratio(w[(w.tau_g == tg) & (w.p_bin == pb)], k, mask_cols, rng)
              for pb in P_ORDER} for tg in TG_ORDER}
    return pd.DataFrame(m).reindex(P_ORDER)


def main() -> None:
    df = load("research/data/delta_blend.csv")
    rng = np.random.default_rng(RNG_SEED)
    w = windows(df)
    print(f"{len(w):,} 60-min windows\n")

    both = ["cdl_1_1", "cdl_1_0"]
    print("=" * 86)
    print("FAIR HEAD-TO-HEAD — production vs (1.0,0.0), identical rows")
    print("=" * 86)
    a = grid(w, "1_1", both, rng)
    b = grid(w, "1_0", both, rng)
    print("\n--- PRODUCTION (1.0,1.0), common rows ---")
    print(fmt(a))
    print("\n--- BLEND (1.0,0.0), common rows ---")
    print(fmt(b))
    print("\n--- change ---")
    print(fmt(b - a))
    print(f"\nmedian|ratio-1|   production {score(a)[0]:.3f}   blend {score(b)[0]:.3f}")
    print(f"cells closer to 1: {int((np.abs(b-1) < np.abs(a-1)).sum().sum())} / "
          f"{int(np.isfinite(a.to_numpy()).sum())}")

    # Whole-grid ranking on a row set common to EVERY variant.
    allc = [f"cdl_{k}" for k in GRID]
    print("\n" + "=" * 86)
    print("ALL BLENDS, rows valid under EVERY variant")
    print("=" * 86)
    for k in GRID:
        t = grid(w, k, allc, rng)
        med, lo, hi = score(t)
        print(f"{GRID_LABEL[k]:24s}  median|ratio-1| {med:6.3f}   worst {lo:6.3f}   best {hi:6.3f}")

    # Out-of-sample, fair rows.
    edate = df.groupby("event", observed=True)["ts"].max()
    cut = edate.quantile(0.60)
    te = set(edate[edate > cut].index)
    wte = w[w["event"].isin(te)]
    print("\n" + "=" * 86)
    print(f"HELD-OUT EVENTS ONLY (> {cut.date()}, {len(te)} events), identical rows")
    print("=" * 86)
    a = grid(wte, "1_1", both, rng)
    b = grid(wte, "1_0", both, rng)
    print("\n--- production ---")
    print(fmt(a))
    print("\n--- blend (1.0,0.0) ---")
    print(fmt(b))
    print(f"\nmedian|ratio-1|   production {score(a)[0]:.3f}   blend {score(b)[0]:.3f}")


if __name__ == "__main__":
    main()
