"""
Does the near-expiry correction need a moneyness term, and if so what shape?

f(tau) alone fixes the near-expiry over-steepness but over-corrects near-certain ITM
(held-out: 1.045 -> 1.297), because that bucket was already at or above 1.0 and does not
want correcting. This fits

    f(tau, p) = 1 - a(p) * exp(-tau / b),     a(p) = a0 * (1 - p)^c

with b shared across moneyness. (1-p)^c is monotone decreasing in p: full correction for
low-probability contracts, tapering to none for near-certain ITM, which is the asymmetry
the data shows. Two extra parameters over f(tau); collapsibility to c = 0 (i.e. f(tau)
alone) is tested explicitly.

Coarser tau bins than tau_correction.py, because splitting near-expiry five ways by
moneyness starves the fine bins (they came out NaN).

Run from repo root:
  research/.venv/bin/python research/src/tau_moneyness.py
"""
from __future__ import annotations

from pathlib import Path

import numpy as np
import pandas as pd
from scipy.optimize import least_squares

from empirical_vs_curve import load_clean, TRAIN_END
from tau_correction import prep, ratio_reg, P_BINS, P_ORDER, f_tau

RNG_SEED = 20260803
MIN_CELL = 600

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


def f_tp(tau_h, p, a0, b, c):
    return 1.0 - a0 * np.power(np.clip(1.0 - np.asarray(p, float), 1e-3, 1.0), c) \
        * np.exp(-np.asarray(tau_h, float) / b)


def fit(cells: pd.DataFrame, with_p: bool):
    tau_h = cells["tau_h"].to_numpy(float)
    p = cells["p"].to_numpy(float)
    y = cells["ratio"].to_numpy(float)
    w = np.sqrt(cells["n"].to_numpy(float))
    w = w / w.mean()

    if with_p:
        def resid(q):
            return (f_tp(tau_h, p, q[0], q[1], q[2]) - y) * w
        out = least_squares(resid, [0.3, 24.0, 0.5], loss="soft_l1", f_scale=0.05,
                            bounds=([0.0, 0.25, 0.0], [0.95, 96.0, 4.0]))
        return tuple(float(v) for v in out.x)
    else:
        def resid(q):
            return (f_tau(tau_h, q[0], q[1]) - y) * w
        out = least_squares(resid, [0.3, 24.0], loss="soft_l1", f_scale=0.05,
                            bounds=([0.0, 0.25], [0.95, 96.0]))
        return float(out.x[0]), float(out.x[1])


def grid(cells: pd.DataFrame, col: str) -> pd.DataFrame:
    piv = cells.pivot_table(index="p_bin", columns="tau_bin", values=col)
    cols = [c for c in TLAB if c in piv.columns]
    return piv.reindex(index=P_ORDER, columns=cols)


def fmt(t):
    return t.to_string(float_format=lambda x: f"{x:7.3f}")


def main() -> None:
    df, _ = load_clean(Path("research/data/ladder_delta.csv"))
    tr = prep(df[df["ts"] < TRAIN_END], TAU, TLAB)
    te = prep(df[df["ts"] >= TRAIN_END], TAU, TLAB)
    ctr, cte = cell_ratios(tr), cell_ratios(te)
    print(f"train cells {len(ctr)}   test cells {len(cte)}")

    print("\nTRAIN — measured ratio (real / curve delta)")
    print(fmt(grid(ctr, "ratio")))
    print("\nTRAIN — cell counts")
    print(grid(ctr, "n").to_string(float_format=lambda x: f"{x:7.0f}"))

    # required correction per moneyness bucket, near expiry
    near = ctr[ctr["tau_h"] < 6]
    print("\nrequired near-expiry (<6h) correction by moneyness (1 - ratio):")
    print((1 - near.groupby("p_bin", observed=True)["ratio"].median()).reindex(P_ORDER)
          .to_string(float_format=lambda x: f"{x:7.3f}"))

    a1, b1 = fit(ctr, with_p=False)
    a0, b2, c = fit(ctr, with_p=True)
    print(f"\nf(tau)      : a = {a1:.4f}  b = {b1:.2f}h")
    print(f"f(tau, p)   : a0 = {a0:.4f}  b = {b2:.2f}h  c = {c:.3f}")
    print(f"  a(p): p=0.05 -> {a0*(1-0.05)**c:.3f}   p=0.30 -> {a0*(1-0.30)**c:.3f}   "
          f"p=0.50 -> {a0*(1-0.50)**c:.3f}   p=0.90 -> {a0*(1-0.90)**c:.3f}")

    # ── held-out comparison ──
    cte = cte.copy()
    cte["f1"] = f_tau(cte["tau_h"], a1, b1)
    cte["f2"] = f_tp(cte["tau_h"], cte["p"], a0, b2, c)
    cte["corr1"] = cte["ratio"] / cte["f1"]
    cte["corr2"] = cte["ratio"] / cte["f2"]

    print("\n" + "=" * 84)
    print("HELD-OUT (May-Jul 2026) — both corrections fitted on TRAIN only")
    print("=" * 84)
    for nm, col in (("BEFORE  real/curve", "ratio"),
                    ("AFTER f(tau)", "corr1"),
                    ("AFTER f(tau,p)", "corr2")):
        print(f"\n{nm}")
        print(fmt(grid(cte, col)))

    def sc(col):
        v = cte[col].to_numpy(float)
        w = np.sqrt(cte["n"].to_numpy(float))
        return (float(np.median(np.abs(v - 1))),
                float(np.average(np.abs(v - 1), weights=w)),
                float(np.max(np.abs(v - 1))))

    print("\nheld-out |ratio-1|      median   wgt-mean      worst")
    for nm, col in (("raw curve delta", "ratio"), ("curve x f(tau)", "corr1"),
                    ("curve x f(tau,p)", "corr2")):
        m, a, w = sc(col)
        print(f"  {nm:20s} {m:8.3f}   {a:8.3f}   {w:8.3f}")

    nearte = cte[cte["tau_h"] < 6]
    farte = cte[cte["tau_h"] >= 24]
    print(f"\nnear-expiry (<6h) median ratio: before {nearte['ratio'].median():.3f}"
          f"   f(tau) {nearte['corr1'].median():.3f}   f(tau,p) {nearte['corr2'].median():.3f}")
    print(f"far (>=1d)        median ratio: before {farte['ratio'].median():.3f}"
          f"   f(tau) {farte['corr1'].median():.3f}   f(tau,p) {farte['corr2'].median():.3f}")

    nc = cte[cte["p_bin"] == "near-certain ITM (p>.85)"]
    print(f"\nnear-certain ITM (the over-correction risk):")
    print(f"  before {nc['ratio'].median():.3f}   f(tau) {nc['corr1'].median():.3f}"
          f"   f(tau,p) {nc['corr2'].median():.3f}")
    print(f"  worst cell: f(tau) {nc['corr1'].max():.3f}   f(tau,p) {nc['corr2'].max():.3f}")

    pd.DataFrame([{"a0": a0, "b_hours": b2, "c": c, "a_tau_only": a1, "b_tau_only": b1}]
                 ).to_csv("research/data/f_params.csv", index=False)
    cte.to_csv("research/data/f_heldout_grid.csv", index=False)
    print("\nparams -> research/data/f_params.csv")


if __name__ == "__main__":
    main()
