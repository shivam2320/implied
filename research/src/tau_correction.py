"""
A live, targeted correction for curve delta's near-expiry over-steepness.

    corrected_delta = curve_delta * f(tau)          [ or f(tau, p) ]

f is a smooth 2-parameter multiplier, ~1.0 beyond a day and declining toward the measured
~0.65-0.70 as tau -> 0. curve_delta stays LIVE (refit every cycle from current quotes and
vol); f only corrects the known, stable, near-expiry steepness. This shape was chosen
because a frozen empirical table provably fails to transfer -- the market's sensitivity
drifted +19% train->test, which a live curve tracks and a lookup table cannot.

MEASUREMENT. The coarse (event, strike, tau_bin) cells used previously cannot resolve a
decay whose scale is a few hours: at a 5-min stride a <30min cell holds at most 6 rows,
far under the 40 needed for a per-cell regression. So the ratio is estimated per FINE tau
bin with a WITHIN-CONTRACT (fixed-effects) ratio regression:

    demeaned logit(p)  ~  b * [ curve_delta_lnS * demeaned ln(S) ]  +  c * demeaned ln(tau)

demeaning within each (event, strike) group removes every contract-level level effect, the
regressor is the model's OWN predicted logit move (so each observation carries its own
point-in-time delta, which matters near expiry where delta varies fast), and the fitted
b IS the ratio. b = 1 means curve delta is correct.

Everything is out-of-sample: f is fitted on Sep 2025 - Apr 2026 and evaluated on the
held-out May - Jul 2026.

Run from repo root:
  research/.venv/bin/python research/src/tau_correction.py
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
from scipy.optimize import least_squares
from sklearn.linear_model import HuberRegressor

sys.path.insert(0, str(Path(__file__).parent))
from empirical_vs_curve import load_clean, TRAIN_END  # noqa: E402

RNG_SEED = 20260803
N_BOOT = 400
MIN_GROUP = 3          # observations per (contract x tau bin) before demeaning is meaningful
MIN_BIN_OBS = 2000

FINE_TAU = [(0, 15), (15, 30), (30, 60), (60, 120), (120, 240), (240, 360),
            (360, 720), (720, 1440), (1440, 2880), (2880, 5760), (5760, 11520),
            (11520, np.inf)]
FINE_LABEL = ["0-15m", "15-30m", "30-60m", "1-2h", "2-4h", "4-6h", "6-12h", "12-24h",
              "1-2d", "2-4d", "4-8d", "8d+"]
P_BINS = [(0.00, 0.15, "longshot OTM (p<.15)"), (0.15, 0.40, "OTM (.15-.40)"),
          (0.40, 0.60, "ATM (.40-.60)"), (0.60, 0.85, "ITM (.60-.85)"),
          (0.85, 1.01, "near-certain ITM (p>.85)")]
P_ORDER = [b[2] for b in P_BINS]


def label_bin(x, bins, labels=None):
    for i, b in enumerate(bins):
        lo, hi = b[0], b[1]
        if lo <= x < hi:
            return labels[i] if labels else b[2]
    return labels[-1] if labels else bins[-1][2]


def prep(df: pd.DataFrame, tau_bins=FINE_TAU, tau_labels=FINE_LABEL) -> pd.DataFrame:
    """Demean within (contract x tau_bin), then form the model's predicted logit move.

    DEMEANING MUST BE WITHIN THE TAU BIN, not over the contract's whole life. Over a full
    life logit(p) carries an enormous deterministic decay toward +-inf as tau -> 0; a
    single linear ln(tau) control cannot absorb it, so near-expiry deviations end up
    dominated by decay rather than price and the fitted ratio collapses (0.23 at 1-2h,
    against a known ~0.69). Restricting the demeaning window to one tau bin keeps the
    decay locally linear, which the ln(tau) control then handles.
    """
    d = df.copy()
    d["tau_bin"] = [label_bin(m, tau_bins, tau_labels) for m in d["minutes_to_expiry"]]
    d["grp"] = (d["event"].astype(str) + "|" + d["strike"].astype(int).astype(str)
                + "|" + d["tau_bin"].astype(str))
    g = d.groupby("grp", sort=False, observed=True)
    d["cnt"] = g["lg"].transform("size")
    d = d[d["cnt"] >= MIN_GROUP].copy()
    g = d.groupby("grp", sort=False, observed=True)
    d["lg_d"] = d["lg"] - g["lg"].transform("mean")
    d["lns_d"] = d["ln_s"] - g["ln_s"].transform("mean")
    d["lntau_d"] = d["ln_tau"] - g["ln_tau"].transform("mean")
    # the model's own predicted logit deviation, per observation
    d["pred"] = d["curve_lnS"] * d["lns_d"]
    d["p_bin"] = [label_bin(p, P_BINS) for p in d["yes_mid"]]
    return d


def ratio_reg(s: pd.DataFrame) -> float:
    """Fitted b: realized logit deviation vs model-predicted. b = 1 -> curve delta right."""
    X = np.column_stack([s["pred"].to_numpy(float), s["lntau_d"].to_numpy(float)])
    y = s["lg_d"].to_numpy(float)
    ok = np.isfinite(y) & np.all(np.isfinite(X), axis=1)
    X, y = X[ok], y[ok]
    if len(y) < 200:
        return np.nan
    sx = X.std(axis=0)
    sy = float(np.std(y))
    if np.any(sx == 0) or sy == 0:
        return np.nan
    Xc = (X - X.mean(axis=0)) / sx
    yc = (y - y.mean()) / sy
    try:
        h = HuberRegressor(epsilon=1.5, alpha=1e-6, max_iter=300)
        h.fit(Xc, yc)
        return float(h.coef_[0]) * sy / sx[0]
    except Exception:
        b = np.linalg.lstsq(np.column_stack([Xc, np.ones(len(yc))]), yc, rcond=None)[0]
        return float(b[0]) * sy / sx[0]


def bin_ratios(d: pd.DataFrame, by_p: bool = False, rng=None, boot: bool = True) -> pd.DataFrame:
    keys = ["tau_bin", "p_bin"] if by_p else ["tau_bin"]
    rows = []
    for k, s in d.groupby(keys, sort=False, observed=True):
        if len(s) < MIN_BIN_OBS:
            continue
        r = ratio_reg(s)
        if not np.isfinite(r):
            continue
        rec = dict(zip(keys, k if isinstance(k, tuple) else (k,)))
        rec.update({"n": len(s), "ratio": r,
                    "tau_mid": float(np.median(s["minutes_to_expiry"]))})
        if boot and rng is not None:
            ev = s["event"].astype(str).to_numpy()
            uniq = pd.unique(ev)
            idx = {e: np.where(ev == e)[0] for e in uniq}
            bs = []
            for _ in range(60):  # cluster bootstrap over EVENTS
                pick = rng.choice(uniq, len(uniq), replace=True)
                sel = np.concatenate([idx[e] for e in pick])
                v = ratio_reg(s.iloc[sel])
                if np.isfinite(v):
                    bs.append(v)
            rec["se"] = float(np.std(bs)) if len(bs) > 10 else np.nan
        rows.append(rec)
    return pd.DataFrame(rows)


# ─── the correction ──────────────────────────────────────────────────────────────

def f_tau(tau_h, a, b):
    """1 - a*exp(-tau/b). ->1 for large tau, ->1-a at expiry. Monotone, 2 params."""
    return 1.0 - a * np.exp(-np.asarray(tau_h, float) / b)


def fit_f(bins: pd.DataFrame):
    tau_h = bins["tau_mid"].to_numpy(float) / 60.0
    y = bins["ratio"].to_numpy(float)
    se = bins["se"].to_numpy(float) if "se" in bins else np.ones(len(y))
    wgt = 1.0 / np.clip(np.nan_to_num(se, nan=np.nanmedian(se)), 1e-3, None)

    def resid(p):
        return (f_tau(tau_h, p[0], p[1]) - y) * wgt

    out = least_squares(resid, x0=[0.3, 3.0], loss="soft_l1", f_scale=0.05,
                        bounds=([0.0, 0.25], [0.9, 72.0]))
    return float(out.x[0]), float(out.x[1])


def main() -> None:
    rng = np.random.default_rng(RNG_SEED)
    df, _ = load_clean(Path("research/data/ladder_delta.csv"))
    tr = prep(df[df["ts"] < TRAIN_END])
    te = prep(df[df["ts"] >= TRAIN_END])
    print(f"train obs {len(tr):,}   test obs {len(te):,}")

    # BENCHMARK. Run the same within-estimator on the COARSE bins used by the earlier
    # per-cell study. If this reproduces its numbers (~0.69 near-expiry, ~0.95 far), the
    # estimator is sound and the fine-grained version can be trusted.
    COARSE = [(0, 360), (360, 1440), (1440, 4320), (4320, np.inf)]
    CLAB = ["<6h", "6-24h", "1-3d", "3d+"]
    bench = bin_ratios(prep(df[df["ts"] >= TRAIN_END], COARSE, CLAB), rng=rng, boot=False)
    bench["_o"] = [CLAB.index(t) for t in bench["tau_bin"]]
    print("\nBENCHMARK vs the earlier per-cell study (held-out window, coarse bins)")
    print("  earlier per-cell study found: <6h ~0.60-0.69, 6-24h ~0.73-0.83, >=1d ~0.92-0.96")
    print(bench.sort_values("_o")[["tau_bin", "n", "ratio"]]
          .to_string(index=False, float_format=lambda x: f"{x:9.3f}"))

    # ── STEP 1: shape ──
    print("\n" + "=" * 88)
    print("STEP 1 — MEASURED RATIO BY TIME-TO-EXPIRY (training window)")
    print("=" * 88)
    btr = bin_ratios(tr, rng=rng).sort_values("tau_mid")
    print(btr[["tau_bin", "n", "tau_mid", "ratio", "se"]]
          .to_string(index=False, float_format=lambda x: f"{x:9.3f}"))

    a, b = fit_f(btr)
    print(f"\nfitted  f(tau) = 1 - a*exp(-tau/b)     a = {a:.4f}   b = {b:.3f} hours")
    print(f"  f(0) = {f_tau(0,a,b):.3f}   f(1h) = {f_tau(1,a,b):.3f}   f(6h) = {f_tau(6,a,b):.3f}"
          f"   f(24h) = {f_tau(24,a,b):.3f}   f(72h) = {f_tau(72,a,b):.3f}")

    # does it need a moneyness term?
    print("\n" + "=" * 88)
    print("STEP 1b — DOES THE CORRECTION NEED A MONEYNESS TERM?")
    print("=" * 88)
    btrp = bin_ratios(tr, by_p=True, rng=rng, boot=False)
    btrp["f"] = f_tau(btrp["tau_mid"] / 60.0, a, b)
    btrp["resid"] = btrp["ratio"] / btrp["f"]
    piv = btrp.pivot_table(index="p_bin", columns="tau_bin", values="resid")
    cols = [c for c in FINE_LABEL if c in piv.columns]
    print("\nresidual after f(tau) alone  (1.00 = f(tau) fully explains this cell)")
    print(piv.reindex(index=P_ORDER, columns=cols).to_string(float_format=lambda x: f"{x:7.3f}"))
    near = btrp[btrp["tau_mid"] < 360]
    spread = near.groupby("p_bin", observed=True)["resid"].median()
    print("\nnear-expiry (<6h) residual by moneyness:")
    print(spread.reindex(P_ORDER).to_string(float_format=lambda x: f"{x:7.3f}"))
    rng_sp = float(spread.max() - spread.min())
    print(f"\n  spread across moneyness = {rng_sp:.3f}"
          f"  -> {'MONEYNESS TERM NEEDED' if rng_sp > 0.20 else 'f(tau) alone is adequate'}")

    # ── STEP 2: out-of-sample ──
    print("\n" + "=" * 88)
    print("STEP 2 — HELD-OUT VALIDATION (May-Jul 2026), f fitted on TRAIN only")
    print("=" * 88)
    bte = bin_ratios(te, rng=rng).sort_values("tau_mid")
    bte["f_train"] = f_tau(bte["tau_mid"] / 60.0, a, b)
    bte["corrected"] = bte["ratio"] / bte["f_train"]
    print(bte[["tau_bin", "n", "ratio", "se", "f_train", "corrected"]]
          .to_string(index=False, float_format=lambda x: f"{x:9.3f}"))
    print("\n  'ratio'     = real / raw curve delta        (want 1.0, is low near expiry)")
    print("  'corrected' = real / (curve delta x f)      (want 1.0 everywhere)")

    nearm = bte["tau_mid"] < 360
    farm = bte["tau_mid"] >= 1440
    print(f"\nNEAR-EXPIRY (<6h)   before {bte.loc[nearm,'ratio'].median():.3f}"
          f"  ->  after {bte.loc[nearm,'corrected'].median():.3f}")
    print(f"FAR (>=1 day)       before {bte.loc[farm,'ratio'].median():.3f}"
          f"  ->  after {bte.loc[farm,'corrected'].median():.3f}")
    err_before = float(np.median(np.abs(bte["ratio"] - 1)))
    err_after = float(np.median(np.abs(bte["corrected"] - 1)))
    print(f"\nmedian |ratio-1| across all tau bins:  before {err_before:.3f}   after {err_after:.3f}"
          f"   -> {'IMPROVED' if err_after < err_before else 'NOT IMPROVED'}")

    # stability of the fit itself
    a2, b2 = fit_f(bte)
    print(f"\nf refitted on TEST alone: a = {a2:.4f}  b = {b2:.3f}h   "
          f"(train: a = {a:.4f}  b = {b:.3f}h)")

    # ── STEP 3: does it break anything? ──
    print("\n" + "=" * 88)
    print("STEP 3 — DOES IT BREAK ANYTHING? (held-out, by moneyness x tau)")
    print("=" * 88)
    btep = bin_ratios(te, by_p=True, rng=rng, boot=False)
    btep["f"] = f_tau(btep["tau_mid"] / 60.0, a, b)
    btep["corrected"] = btep["ratio"] / btep["f"]
    for nm, col in (("BEFORE (real / curve)", "ratio"), ("AFTER  (real / curve x f)", "corrected")):
        piv = btep.pivot_table(index="p_bin", columns="tau_bin", values=col)
        cols = [c for c in FINE_LABEL if c in piv.columns]
        print(f"\n{nm}")
        print(piv.reindex(index=P_ORDER, columns=cols).to_string(float_format=lambda x: f"{x:7.3f}"))

    far = btep[btep["tau_mid"] >= 1440]
    print(f"\nfar-from-expiry (>=1d) cells: before median {far['ratio'].median():.3f},"
          f" after {far['corrected'].median():.3f}"
          f"   max |change| {float((far['corrected']-far['ratio']).abs().max()):.4f}")
    nc = btep[(btep["p_bin"] == "near-certain ITM (p>.85)") & (btep["tau_mid"] < 360)]
    if len(nc):
        print(f"near-certain ITM <6h: before {nc['ratio'].median():.3f} -> after {nc['corrected'].median():.3f}"
              f"   {'(over-corrected)' if nc['corrected'].median() > 1.15 else '(ok)'}")

    pd.DataFrame({"a": [a], "b_hours": [b]}).to_csv("research/data/f_params.csv", index=False)
    bte.to_csv("research/data/f_heldout.csv", index=False)
    print("\nparams -> research/data/f_params.csv")


if __name__ == "__main__":
    main()
