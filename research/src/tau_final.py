"""
The shipped correction: isolate the NEAR-EXPIRY decay only.

The raw ratio grid mixes two independent defects:
  1. near-expiry over-steepness  -- what we are correcting
  2. a tenor-independent per-moneyness offset (longshot OTM sits at ~0.79 even at 4-8d,
     near-certain ITM at ~1.05) -- established by prior work as a SEPARATE problem that
     no curve reshape or delta blend fixed. Out of scope here.

Fitting one function to the raw grid tries to absorb both, which is why a (1-p)^c form
collapsed (0.057 correction at ATM where 0.324 is needed) and the tau scale ran to its
bound. So each moneyness bucket is first normalised by its OWN far-tenor level L(p):

    g(tau, p) = ratio(tau, p) / L(p),        L(p) = ratio at tau >= 2d

g isolates the pure near-expiry decay, is 1.0 far from expiry BY CONSTRUCTION, and is what
f is fitted to. L(p) is never shipped -- it is only scaffolding used to identify f. The
shipped correction is

    corrected_delta = curve_delta * f(tau)        f(tau) = 1 - a * exp(-tau / b)

which leaves far-from-expiry untouched (f -> 1) and only lifts the near-expiry cells.
f(tau, p) is fitted too and the held-out data decides whether the moneyness term earns
its parameters.

Run from repo root:
  PYTHONPATH=research/src research/.venv/bin/python research/src/tau_final.py
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd
from scipy.optimize import least_squares

from empirical_vs_curve import load_clean, TRAIN_END
from tau_correction import prep, ratio_reg, P_ORDER

MIN_CELL = 600
FAR_H = 48.0   # tau at/above which the bucket is treated as un-defective in tau

TAU = [(0, 180), (180, 360), (360, 720), (720, 1440), (1440, 2880), (2880, 5760),
       (5760, 11520), (11520, np.inf)]
TLAB = ["0-3h", "3-6h", "6-12h", "12-24h", "1-2d", "2-4d", "4-8d", "8d+"]


def cell_ratios(d: pd.DataFrame) -> pd.DataFrame:
    rows = []
    for (tb, pb), s in d.groupby(["tau_bin", "p_bin"], sort=False, observed=True):
        if len(s) < MIN_CELL:
            continue
        r = ratio_reg(s)
        if not np.isfinite(r):
            continue
        rows.append({"tau_bin": tb, "p_bin": pb, "n": len(s), "ratio": r,
                     "tau_h": float(np.median(s["minutes_to_expiry"])) / 60.0,
                     "p": float(np.median(s["yes_mid"]))})
    return pd.DataFrame(rows)


def f_tau(tau_h, a, b):
    return 1.0 - a * np.exp(-np.asarray(tau_h, float) / b)


def f_tp(tau_h, p, a0, b, lam):
    """a(p) = a0*(1 - lam*p^2): full correction at low p, tapering as p -> 1, which is
    the shape the measured requirement shows (~0.30 for p<0.6, ~0.15 above)."""
    a = a0 * (1.0 - lam * np.asarray(p, float) ** 2)
    return 1.0 - np.clip(a, 0.0, 0.95) * np.exp(-np.asarray(tau_h, float) / b)


def fit(cells, col, with_p):
    tau_h = cells["tau_h"].to_numpy(float)
    p = cells["p"].to_numpy(float)
    y = cells[col].to_numpy(float)
    w = np.sqrt(cells["n"].to_numpy(float)); w = w / w.mean()
    if with_p:
        out = least_squares(lambda q: (f_tp(tau_h, p, q[0], q[1], q[2]) - y) * w,
                            [0.3, 6.0, 0.5], loss="soft_l1", f_scale=0.05,
                            bounds=([0.0, 0.25, 0.0], [0.95, 72.0, 1.0]))
        return tuple(float(v) for v in out.x)
    out = least_squares(lambda q: (f_tau(tau_h, q[0], q[1]) - y) * w,
                        [0.3, 6.0], loss="soft_l1", f_scale=0.05,
                        bounds=([0.0, 0.25], [0.95, 72.0]))
    return float(out.x[0]), float(out.x[1])


def grid(c, col):
    piv = c.pivot_table(index="p_bin", columns="tau_bin", values=col)
    return piv.reindex(index=P_ORDER, columns=[x for x in TLAB if x in piv.columns])


def fmt(t):
    return t.to_string(float_format=lambda x: f"{x:7.3f}")


def main() -> None:
    df, _ = load_clean(Path("research/data/ladder_delta.csv"))
    ctr = cell_ratios(prep(df[df["ts"] < TRAIN_END], TAU, TLAB))
    cte = cell_ratios(prep(df[df["ts"] >= TRAIN_END], TAU, TLAB))

    # L(p) from TRAIN far-tenor cells only.
    L = (ctr[ctr["tau_h"] >= FAR_H].groupby("p_bin", observed=True)
         .apply(lambda s: np.average(s["ratio"], weights=s["n"]), include_groups=False))
    print("far-tenor level L(p) (train, >=2d) — scaffolding only, NOT shipped:")
    print(L.reindex(P_ORDER).to_string(float_format=lambda x: f"{x:7.3f}"))

    for c in (ctr, cte):
        c["L"] = c["p_bin"].map(L)
        c["g"] = c["ratio"] / c["L"]

    print("\nTRAIN — g = near-expiry decay, isolated (1.0 = no tau defect)")
    print(fmt(grid(ctr, "g")))

    a1, b1 = fit(ctr, "g", with_p=False)
    a0, b2, lam = fit(ctr, "g", with_p=True)
    print(f"\nf(tau)     : a = {a1:.4f}   b = {b1:.2f} h")
    print(f"f(tau,p)   : a0 = {a0:.4f}  b = {b2:.2f} h  lambda = {lam:.3f}")
    print(f"  a(p): 0.05 -> {a0*(1-lam*0.05**2):.3f}   0.50 -> {a0*(1-lam*0.5**2):.3f}"
          f"   0.90 -> {a0*(1-lam*0.9**2):.3f}")
    print(f"  f(tau): f(0)={f_tau(0,a1,b1):.3f} f(1h)={f_tau(1,a1,b1):.3f} "
          f"f(6h)={f_tau(6,a1,b1):.3f} f(24h)={f_tau(24,a1,b1):.3f} f(72h)={f_tau(72,a1,b1):.3f}")

    # ── held-out ──
    cte["f1"] = f_tau(cte["tau_h"], a1, b1)
    cte["f2"] = f_tp(cte["tau_h"], cte["p"], a0, b2, lam)
    cte["c1"] = cte["ratio"] / cte["f1"]
    cte["c2"] = cte["ratio"] / cte["f2"]

    print("\n" + "=" * 84)
    print("HELD-OUT May-Jul 2026  (both fitted on TRAIN only)")
    print("=" * 84)
    for nm, col in (("BEFORE  real/curve", "ratio"), ("AFTER  curve x f(tau)", "c1"),
                    ("AFTER  curve x f(tau,p)", "c2")):
        print(f"\n{nm}")
        print(fmt(grid(cte, col)))

    near = cte[cte["tau_h"] < 6]
    far = cte[cte["tau_h"] >= 24]
    print("\n                          before   f(tau)  f(tau,p)")
    print(f"  near-expiry (<6h) med  {near['ratio'].median():7.3f} {near['c1'].median():8.3f} {near['c2'].median():9.3f}")
    print(f"  far (>=1d) med         {far['ratio'].median():7.3f} {far['c1'].median():8.3f} {far['c2'].median():9.3f}")
    print(f"  far max |change|              -  {float((far['c1']-far['ratio']).abs().max()):8.4f} "
          f"{float((far['c2']-far['ratio']).abs().max()):9.4f}")
    nc = cte[cte["p_bin"] == "near-certain ITM (p>.85)"]
    print(f"  near-certain ITM worst {nc['ratio'].max():7.3f} {nc['c1'].max():8.3f} {nc['c2'].max():9.3f}")

    w = np.sqrt(cte["n"].to_numpy(float))
    print("\nheld-out |ratio-1| over all cells     median  wgt-mean     worst")
    for nm, col in (("raw curve delta", "ratio"), ("curve x f(tau)", "c1"),
                    ("curve x f(tau,p)", "c2")):
        v = cte[col].to_numpy(float)
        print(f"  {nm:22s} {np.median(np.abs(v-1)):8.3f} {np.average(np.abs(v-1),weights=w):9.3f}"
              f" {np.max(np.abs(v-1)):9.3f}")

    # stability: refit on test
    a1t, b1t = fit(cte, "g", with_p=False)
    print(f"\nstability — f(tau) refit on TEST: a={a1t:.4f} b={b1t:.2f}h   "
          f"(train a={a1:.4f} b={b1:.2f}h)")

    pd.DataFrame([{"a": a1, "b_hours": b1, "a0_p": a0, "b_p": b2, "lambda_p": lam}]
                 ).to_csv("research/data/f_final.csv", index=False)
    cte.to_csv("research/data/f_final_grid.csv", index=False)


if __name__ == "__main__":
    main()
