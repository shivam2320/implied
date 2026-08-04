"""
Is the time-to-expiry gradient in the ratio REAL, or is it just residual quote-staleness
attenuation that happens to differ by bucket?

Test: run the ratio regression per tau bucket at several window lengths. Attenuation
shrinks as the window grows. If the gradient survives at every window AND persists as
the window lengthens, it is a property of curve delta, not of the measurement.

Also reports the no-tick rate per bucket: if near-expiry contracts are LESS stale than
far-dated ones, then near-expiry is LESS attenuated, and a lower near-expiry ratio
cannot be blamed on staleness.

Run from repo root:
  PYTHONPATH=research/src research/.venv/bin/python research/src/tau_window_check.py
"""
from __future__ import annotations

import numpy as np
import pandas as pd

import analysis as A
from near_expiry_check import FINE_TAU, FINE_ORDER


def main() -> None:
    df = A.load("research/data/ladder_delta.csv")
    rng = np.random.default_rng(A.RNG_SEED)

    ratio_tab, stale_tab = {}, {}
    for lag, mins in [(6, 30), (12, 60), (24, 120), (48, 240)]:
        d = A.diffs(df, lag=lag, step_min=mins)
        d = d[d["curve_delta_logit"] > A.MIN_DELTA].copy()
        d["ftau"] = [A.label_bin(m, FINE_TAU) for m in d["minutes_to_expiry"]]
        # windows whose predicted odds move clears one tick
        d = d[(d["curve_delta"] * d["dS"]).abs() > 0.01]
        col, stale = {}, {}
        for b in FINE_ORDER:
            s = d[d["ftau"] == b]
            if len(s) < 300:
                continue
            stale[b] = float((s["d_p"] == 0).mean())
            if len(s) > 40000:
                s = s.iloc[rng.choice(len(s), 40000, replace=False)]
            pred = (s["curve_delta_logit"] * s["dS"]).to_numpy(float)
            col[b] = A.robust_slope(pred, s["d_logit"].to_numpy(float), rng)
        ratio_tab[f"{mins}min"] = col
        stale_tab[f"{mins}min"] = stale
        print(f"  done {mins}min", flush=True)

    r = pd.DataFrame(ratio_tab).reindex(FINE_ORDER).dropna(how="all")
    s = pd.DataFrame(stale_tab).reindex(FINE_ORDER).dropna(how="all")
    print("\nRATIO by time-to-expiry x window length")
    print("(all windows restricted to predicted move > 1 tick)")
    print(r.to_string(float_format=lambda v: f"{v:8.3f}"))
    print("\nNO-TICK RATE (staleness) by time-to-expiry x window length")
    print(s.to_string(float_format=lambda v: f"{v:8.1%}"))

    print("\nGradient (3d+ minus <1h) at each window:")
    for c in r.columns:
        if "<1h" in r.index and "3d+" in r.index:
            print(f"  {c:7s} {r.loc['3d+', c] - r.loc['<1h', c]:+.3f}")


if __name__ == "__main__":
    main()
