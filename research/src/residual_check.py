"""
Downstream check: does the corrected delta actually clean up the momentum residual?

The momentum engine forms  resid = dP - delta*dS  and treats what is left as belief
change beyond what spot explains. If delta is too steep, resid keeps a NEGATIVE
correlation with dS (the subtraction overshoots). A correct delta leaves corr(resid, dS)
at ~0.

Evaluated on HELD-OUT May-Jul 2026 only, near-expiry vs far, raw vs corrected.

Windows: 60-min is the headline. At the engine's native 5-min bar, 43% of windows carry
no odds tick at all, so dP is attenuated by staleness and resid stays negatively
correlated with dS at ANY delta -- that is a quote-staleness artefact, not a delta error,
and must not be used to tune delta. Both are reported.

Run from repo root:
  PYTHONPATH=research/src research/.venv/bin/python research/src/residual_check.py
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd

from empirical_vs_curve import load_clean, TRAIN_END

A, B_H = 0.2364, 10.13   # fitted on TRAIN in tau_final.py


def f_tau(tau_min):
    return 1.0 - A * np.exp(-(np.asarray(tau_min, float) / 60.0) / B_H)


def windows(df, lag, step_min):
    d = df.sort_values(["event", "strike", "ts"], kind="mergesort").copy()
    g = d.groupby(["event", "strike"], sort=False, observed=True)
    d["d_ts"] = g["ts"].diff(lag).dt.total_seconds() / 60.0
    d["dS"] = g["btc_close"].diff(lag)
    d["dP"] = g["yes_mid"].diff(lag)
    d = d[(d["d_ts"] == step_min) & d["dS"].notna() & d["dP"].notna()].copy()
    d["f"] = f_tau(d["minutes_to_expiry"])
    d["resid_raw"] = d["dP"] - d["curve_delta"] * d["dS"]
    d["resid_corr"] = d["dP"] - (d["curve_delta"] * d["f"]) * d["dS"]
    return d


def main() -> None:
    df, _ = load_clean(Path("research/data/ladder_delta.csv"))
    te = df[df["ts"] >= TRAIN_END]
    print(f"held-out rows {len(te):,}\n")

    bands = [(0, 360, "<6h"), (360, 1440, "6-24h"), (1440, 4320, "1-3d"),
             (4320, np.inf, "3d+")]
    for lag, step in ((12, 60), (1, 5)):
        w = windows(te, lag, step)
        print("=" * 78)
        print(f"{step}-MIN WINDOWS — corr(residual, dS)   [0 = delta fully explains price]")
        if step == 5:
            print("  (staleness-dominated; shown for completeness, not for tuning)")
        print("=" * 78)
        rows = []
        for lo, hi, nm in bands:
            s = w[(w["minutes_to_expiry"] >= lo) & (w["minutes_to_expiry"] < hi)]
            s = s[np.isfinite(s["dS"]) & (s["dS"] != 0)]
            if len(s) < 500:
                continue
            rows.append({
                "tau": nm, "n": len(s),
                "corr_raw": float(np.corrcoef(s["resid_raw"], s["dS"])[0, 1]),
                "corr_corrected": float(np.corrcoef(s["resid_corr"], s["dS"])[0, 1]),
                "sd_raw": float(np.std(s["resid_raw"])),
                "sd_corrected": float(np.std(s["resid_corr"])),
            })
        t = pd.DataFrame(rows)
        t["|corr| better?"] = np.where(t["corr_corrected"].abs() < t["corr_raw"].abs(),
                                       "yes", "no")
        print(t.to_string(index=False, float_format=lambda x: f"{x:9.4f}"))
        print()


if __name__ == "__main__":
    main()
