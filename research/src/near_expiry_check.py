"""
Diagnostic: is the near-expiry ratio collapse real, or an artifact of comparing a
single per-cell regression slope against the cell's MEDIAN curve delta?

Near expiry curve delta moves fast within a cell, so `median delta` is a bad summary
of it. This check re-measures using estimators that scale every observation by its OWN
point-in-time delta, so within-cell delta variation cannot distort the answer:

  * pooled ratio regression at a long (60-min) window, per tau bucket -- long enough
    that the window scan shows staleness attenuation has died out
  * within-cell delta dispersion, to show how bad the median-delta summary actually is

Run: research/.venv/bin/python research/src/near_expiry_check.py
"""
from __future__ import annotations

import numpy as np
import pandas as pd

import analysis as A

FINE_TAU = [(0, 60, "<1h"), (60, 180, "1-3h"), (180, 360, "3-6h"), (360, 720, "6-12h"),
            (720, 1440, "12-24h"), (1440, 4320, "1-3d"), (4320, np.inf, "3d+")]
FINE_ORDER = [b[2] for b in FINE_TAU]


def main() -> None:
    df = A.load("research/data/ladder_delta.csv")
    print(f"{len(df):,} rows")

    # Within-cell delta dispersion: how much does curve delta move inside one cell?
    d5 = A.add_bins(A.diffs(df, lag=1, step_min=5))
    disp = (d5.groupby(["event", "strike", "tau_bin"], observed=True)["curve_delta"]
              .agg(["median", lambda s: s.quantile(.75) - s.quantile(.25)]))
    disp.columns = ["med", "iqr"]
    disp["rel"] = disp["iqr"] / disp["med"].abs()
    print("\nWITHIN-CELL curve-delta dispersion (IQR / median) by tau bucket")
    print("  -- if this is large, 'ratio vs the cell's median delta' is meaningless")
    print(disp.reset_index().groupby("tau_bin", observed=True)["rel"]
          .describe()[["count", "25%", "50%", "75%"]].to_string(float_format=lambda v: f"{v:8.3f}"))

    # Pooled ratio regression per tau bucket at a long window, where each observation
    # carries its own point-in-time delta.
    print("\nPOOLED RATIO REGRESSION per tau bucket (each obs scaled by its OWN")
    print("point-in-time delta; slope IS the ratio). 60-min windows.")
    rng = np.random.default_rng(A.RNG_SEED)
    d60 = A.diffs(df, lag=12, step_min=60)
    d60["ftau"] = [A.label_bin(m, FINE_TAU) for m in d60["minutes_to_expiry"]]
    d60 = d60[d60["curve_delta_logit"] > A.MIN_DELTA]

    rows = []
    for b in FINE_ORDER:
        s = d60[d60["ftau"] == b]
        if len(s) < 500:
            continue
        n_all = len(s)
        # Restrict to windows whose PREDICTED odds move clears one tick -- below that,
        # the response is quantization, not signal.
        big = s[(s["curve_delta"] * s["dS"]).abs() > 0.01]
        out = {"tau": b, "n": n_all, "n_big": len(big)}
        for nm, ss in (("ratio_all", s), ("ratio_move>1tick", big)):
            if len(ss) < 200:
                out[nm] = np.nan
                continue
            if len(ss) > 40000:
                ss = ss.iloc[rng.choice(len(ss), 40000, replace=False)]
            pred = (ss["curve_delta_logit"] * ss["dS"]).to_numpy(float)
            out[nm] = A.robust_slope(pred, ss["d_logit"].to_numpy(float), rng)
        rows.append(out)
    print(pd.DataFrame(rows).set_index("tau").to_string(float_format=lambda v: f"{v:8.3f}"))

    # Same thing pooled across all tau, by move size, on windows that clear a tick.
    print("\nMOVE-SIZE, 60-min windows, restricted to predicted move > 1 tick")
    big = d60[(d60["curve_delta"] * d60["dS"]).abs() > 0.01].copy()
    print(A.move_size_table(big).to_string(float_format=lambda v: f"{v:8.3f}"))


if __name__ == "__main__":
    main()
