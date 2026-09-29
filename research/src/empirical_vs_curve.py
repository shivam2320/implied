"""
DECISIVE HEAD-TO-HEAD — empirical delta vs curve delta, out-of-sample.

Train empirical delta on Sep 2025 - Apr 2026. Evaluate both deltas against the real
price->odds slope measured on HELD-OUT May - Jul 2026. Never train and test on the same
rows.

GROUND TRUTH is the staleness-immune LEVEL estimator: logit(p) ~ ln(btc_close) + ln(tau),
Huber, fitted per (event, strike, tau_bin) cell. Not a 5-min difference -- 43% of those
windows have no tick and the resulting slope is quantization, not signal.

TWO TRAPS THIS CODE AVOIDS
  1. Never regress within a probability bin. Binning on p and then regressing logit(p) on
     price conditions on the dependent variable and attenuates the slope. The regression
     unit is (event, strike, tau_bin); cells are LABELLED by median p afterwards.
  2. Work in a scale-free unit. dlogit/d$ carries units of 1/$ and does not transfer from
     BTC at 70k to BTC at 110k. Everything here is dlogit/dln(S) (= dlogit/d$ x spot),
     which is dimensionless, so a slope learned in training is meaningful in test.

Run from repo root:
  research/.venv/bin/python research/src/empirical_vs_curve.py
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import HuberRegressor

EPS = 1e-4
MIN_OBS = 40           # clean observations per (event, strike, tau_bin) regression cell
MIN_BTC_SPAN = 300.0   # price must actually move for the slope to be identified
RNG_SEED = 20260803
N_BOOT = 1000

TRAIN_END = pd.Timestamp("2026-05-01")

# Regression-cell tau bins.
CELL_TAU = [(0, 360, "<6h"), (360, 1440, "6-24h"), (1440, 4320, "1-3d"), (4320, np.inf, "3d+")]
TG_ORDER = [b[2] for b in CELL_TAU]
P_BINS = [(0.00, 0.15, "longshot OTM (p<.15)"), (0.15, 0.40, "OTM (.15-.40)"),
          (0.40, 0.60, "ATM (.40-.60)"), (0.60, 0.85, "ITM (.60-.85)"),
          (0.85, 1.01, "near-certain ITM (p>.85)")]
P_ORDER = [b[2] for b in P_BINS]

# Cells where prior work established curve delta is broken.
KNOWN_BROKEN = [("ATM (.40-.60)", "<6h"), ("OTM (.15-.40)", "<6h"),
                ("longshot OTM (p<.15)", "<6h"), ("longshot OTM (p<.15)", "6-24h"),
                ("longshot OTM (p<.15)", "1-3d"), ("longshot OTM (p<.15)", "3d+")]


def label_bin(x, bins):
    for lo, hi, nm in bins:
        if lo <= x < hi:
            return nm
    return bins[-1][2]


def logit(p):
    return np.log(np.clip(p, EPS, 1 - EPS) / (1 - np.clip(p, EPS, 1 - EPS)))


def robust_partial_slope(X, y) -> float:
    """Huber; returns the first coefficient. Used for logit(p) ~ ln(S) + ln(tau).

    REGRESSORS MUST BE CENTERED, not just scaled. ln(S) ~ 11.4 with a within-cell std of
    ~0.005, so dividing by std alone produces a design column with mean ~2280 and std 1.
    That is almost perfectly collinear with the intercept, the l-BFGS solver fails or
    returns noise, and the estimated slope collapses to ~0 with half the cells coming out
    negative. Centering first makes the two parameterizations (raw $ and ln S) agree
    exactly, as they must.
    """
    X = np.asarray(X, float); y = np.asarray(y, float)
    ok = np.isfinite(y) & np.all(np.isfinite(X), axis=1)
    X, y = X[ok], y[ok]
    if len(y) < 20 or np.std(y) == 0:
        return np.nan
    sx = X.std(axis=0)
    if np.any(sx == 0):
        return np.nan
    sy = float(np.std(y))
    Xc = (X - X.mean(axis=0)) / sx
    yc = (y - y.mean()) / sy
    try:
        h = HuberRegressor(epsilon=1.5, alpha=1e-6, max_iter=300)
        h.fit(Xc, yc)
        return float(h.coef_[0]) * sy / sx[0]
    except Exception:
        b = np.linalg.lstsq(np.column_stack([Xc, np.ones(len(yc))]), yc, rcond=None)[0]
        return float(b[0]) * sy / sx[0]


# ─── Load + clean ────────────────────────────────────────────────────────────────

def load_clean(path: Path) -> tuple[pd.DataFrame, pd.DataFrame]:
    df = pd.read_csv(
        path, parse_dates=["ts"],
        usecols=["event", "ts", "strike", "yes_mid", "btc_close", "minutes_to_expiry",
                 "log_moneyness", "curve_delta", "curve_delta_logit"],
        dtype={"event": "category", "strike": "float32", "minutes_to_expiry": "float32",
               "log_moneyness": "float32"})
    df = df.sort_values(["event", "strike", "ts"], kind="mergesort").reset_index(drop=True)
    n0 = len(df)

    # 1. tick-floor rows: odds physically cannot move off the grid.
    pinned = (df["yes_mid"] <= 0.01) | (df["yes_mid"] >= 0.99)
    # 2. no-tick rows: the quote did not update since the previous bar, so it carries no
    #    fresh information about the current price and would drag the level slope toward 0.
    prev = df.groupby(["event", "strike"], sort=False, observed=True)["yes_mid"].shift(1)
    stale = df["yes_mid"].eq(prev)

    rep = pd.DataFrame([
        {"filter": "total rows", "rows": n0, "pct": 100.0},
        {"filter": "tick-floored (p<=.01 or >=.99)", "rows": int(pinned.sum()),
         "pct": 100 * pinned.mean()},
        {"filter": "no-tick (quote unchanged)", "rows": int(stale.sum()),
         "pct": 100 * stale.mean()},
        {"filter": "either", "rows": int((pinned | stale).sum()),
         "pct": 100 * (pinned | stale).mean()},
    ])
    df = df[~(pinned | stale)].copy()
    rep = pd.concat([rep, pd.DataFrame([
        {"filter": "SURVIVING clean rows", "rows": len(df), "pct": 100 * len(df) / n0}])])

    # Scale-free units.
    df["lg"] = logit(df["yes_mid"].to_numpy())
    df["ln_s"] = np.log(df["btc_close"].to_numpy())
    df["ln_tau"] = np.log(np.maximum(df["minutes_to_expiry"].to_numpy(float), 1.0))
    # curve delta expressed as dlogit/dln(S)
    df["curve_lnS"] = df["curve_delta_logit"] * df["btc_close"]
    df["tau_bin"] = [label_bin(m, CELL_TAU) for m in df["minutes_to_expiry"]]
    return df, rep


# ─── Regression cells ────────────────────────────────────────────────────────────

def measure_cells(d: pd.DataFrame, use_ln: bool = True) -> pd.DataFrame:
    """One row per (event, strike, tau_bin): the measured dlogit/dlnS, plus its label."""
    d = d.copy()
    d["cell"] = (d["event"].astype(str) + "|" + d["strike"].astype(int).astype(str)
                 + "|" + d["tau_bin"])
    g = d.groupby("cell", sort=False, observed=True)
    cells = g.agg(n=("yes_mid", "size"), p_med=("yes_mid", "median"),
                  lm_med=("log_moneyness", "median"), tau_med=("minutes_to_expiry", "median"),
                  btc_span=("btc_close", lambda s: s.max() - s.min()),
                  curve=("curve_lnS", "median"), spot_med=("btc_close", "median")).reset_index()
    cells = cells[(cells["n"] >= MIN_OBS) & (cells["btc_span"] >= MIN_BTC_SPAN)].copy()

    slopes = {}
    keep = set(cells["cell"])
    for cell, c in d[d["cell"].isin(keep)].groupby("cell", sort=False, observed=True):
        price = c["ln_s"].to_numpy() if use_ln else c["btc_close"].to_numpy(float)
        X = np.column_stack([price, c["ln_tau"].to_numpy()])
        slopes[cell] = robust_partial_slope(X, c["lg"].to_numpy())
    cells["measured"] = cells["cell"].map(slopes)
    cells = cells[np.isfinite(cells["measured"])].copy()
    cells["tau_bin"] = [c.split("|")[2] for c in cells["cell"]]
    cells["p_bin"] = [label_bin(p, P_BINS) for p in cells["p_med"]]
    # standardized moneyness, for the smooth surface
    tau_days = np.maximum(cells["tau_med"].to_numpy(float) / 1440.0, 1e-4)
    cells["u"] = cells["lm_med"].to_numpy(float) / np.sqrt(tau_days)
    cells["ln_tau_d"] = np.log(tau_days)
    return cells


# ─── Empirical delta: raw per-bin, and a smoothed parametric surface ─────────────

def fit_surface(train: pd.DataFrame):
    """log|slope| as a quadratic in (standardized moneyness, ln tau) -- a bell in
    standardized-moneyness space, which is the shape a density-like delta has."""
    t = train[train["measured"] > 0].copy()
    if len(t) < 200:
        return None
    X = np.column_stack([t["u"], t["u"] ** 2, t["ln_tau_d"], t["ln_tau_d"] ** 2,
                         t["u"] * t["ln_tau_d"]])
    y = np.log(t["measured"].to_numpy(float))
    mx, sx = X.mean(axis=0), X.std(axis=0)
    sy, ym = float(np.std(y)), float(y.mean())
    if np.any(sx == 0):
        return None
    h = HuberRegressor(epsilon=1.5, alpha=1e-4, max_iter=500)
    h.fit((X - mx) / sx, (y - ym) / sy)
    return (h, mx, sx, sy, ym)


def predict_surface(model, cells: pd.DataFrame) -> np.ndarray:
    h, mx, sx, sy, ym = model
    X = np.column_stack([cells["u"], cells["u"] ** 2, cells["ln_tau_d"],
                         cells["ln_tau_d"] ** 2, cells["u"] * cells["ln_tau_d"]])
    return np.exp(h.predict((X - mx) / sx) * sy + ym)


# ─── Reporting ───────────────────────────────────────────────────────────────────

def grid(series: pd.Series) -> pd.DataFrame:
    return series.unstack().reindex(index=P_ORDER, columns=TG_ORDER)


def fmt(t, f="{:8.3f}"):
    return t.to_string(float_format=lambda x: f.format(x))


def boot_median_ci(x, rng):
    x = np.asarray(x, float)
    x = x[np.isfinite(x)]
    if len(x) < 5:
        return np.nan, np.nan
    b = [np.median(x[rng.integers(0, len(x), len(x))]) for _ in range(N_BOOT)]
    return float(np.quantile(b, .025)), float(np.quantile(b, .975))


def main() -> None:
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "research/data/ladder_delta.csv")
    rng = np.random.default_rng(RNG_SEED)
    df, rep = load_clean(path)
    print("=" * 92)
    print("CLEANING")
    print("=" * 92)
    print(rep.to_string(index=False, float_format=lambda x: f"{x:8.1f}"))
    print(f"\ncoverage {df['ts'].min().date()} .. {df['ts'].max().date()}")

    tr_raw = df[df["ts"] < TRAIN_END]
    te_raw = df[df["ts"] >= TRAIN_END]
    print(f"train rows {len(tr_raw):,} ({tr_raw['ts'].min().date()}..{tr_raw['ts'].max().date()})")
    print(f"test  rows {len(te_raw):,} ({te_raw['ts'].min().date()}..{te_raw['ts'].max().date()})")

    train = measure_cells(tr_raw)
    test = measure_cells(te_raw)
    print(f"\nregression cells: train {len(train):,}   test {len(test):,}")

    # SELF-CHECK. The slope must not depend on whether price enters as raw $ or ln(S)
    # (they are the same regression, related by a factor of spot). If these disagree the
    # regressors are badly conditioned and every number downstream is noise.
    chk = measure_cells(te_raw, use_ln=False)
    # `test.measured` is already dlogit/dlnS. The raw-$ run gives dlogit/d$, so it must be
    # multiplied by spot to be comparable.
    a = test.set_index("cell")["measured"].rename("from_ln")
    b = (chk.set_index("cell")["measured"] * chk.set_index("cell")["spot_med"]).rename("from_raw")
    j = pd.concat([a, b], axis=1).dropna()
    rel = ((j["from_ln"] / j["from_raw"] - 1).abs()).median()
    neg = float((test["measured"] < 0).mean())
    # A few 1e-3 is the genuine ln-vs-linear curvature difference across a cell's price
    # range. Ill-conditioning shows up as O(1e9), which is what the uncentered version gave.
    print(f"  self-check: ln(S) vs raw-$ parameterization median rel. diff {rel:.2e}"
          f"   -> {'OK (curvature only)' if rel < 0.02 else '*** REGRESSORS ILL-CONDITIONED ***'}")
    print(f"  sanity: cells with NEGATIVE slope {neg:.1%} "
          f"(odds must rise with spot, so this should be a small noise tail)")

    # ── STEP 1: data-sufficiency map ──
    print("\n" + "=" * 92)
    print("STEP 1 — DATA-SUFFICIENCY MAP (training window)")
    print("=" * 92)
    cnt = train.groupby(["p_bin", "tau_bin"], observed=True)["cell"].size()
    obs = train.groupby(["p_bin", "tau_bin"], observed=True)["n"].sum()
    print("\ntraining CELLS per bin:")
    print(fmt(grid(cnt), "{:8.0f}"))
    print("\ntraining CLEAN OBSERVATIONS per bin:")
    print(fmt(grid(obs), "{:9.0f}"))

    CELL_THRESH = 100
    rich = grid(cnt) >= CELL_THRESH
    print(f"\nGROUP A (data-rich, >= {CELL_THRESH} training cells) vs GROUP B (thin):")
    print(rich.replace({True: "A-rich", False: "B-thin"}).to_string())

    # ── reproducibility ceiling: does the slope even replicate within training? ──
    mid = tr_raw["ts"].quantile(0.5)
    h1 = measure_cells(tr_raw[tr_raw["ts"] < mid])
    h2 = measure_cells(tr_raw[tr_raw["ts"] >= mid])
    m1 = h1.groupby(["p_bin", "tau_bin"], observed=True)["measured"].median()
    m2 = h2.groupby(["p_bin", "tau_bin"], observed=True)["measured"].median()
    rep2 = pd.concat([m1.rename("h1"), m2.rename("h2")], axis=1).dropna()
    rep2["rel_gap"] = (rep2.h2 - rep2.h1).abs() / rep2.h1.abs()
    print("\nREPRODUCIBILITY CEILING — empirical slope, training first half vs second half")
    print("(if the measurement cannot reproduce itself in-sample, it cannot transfer)")
    print(f"  median |relative gap| across bins: {rep2['rel_gap'].median():.1%}")
    print(f"  p75 {rep2['rel_gap'].quantile(.75):.1%}   p90 {rep2['rel_gap'].quantile(.90):.1%}")

    # ── empirical delta from TRAIN only ──
    emp_raw = train.groupby(["p_bin", "tau_bin"], observed=True)["measured"].median()
    surf = fit_surface(train)
    train_pred = predict_surface(surf, train)
    test["emp_smooth"] = predict_surface(surf, test)
    emp_smooth = test.groupby(["p_bin", "tau_bin"], observed=True)["emp_smooth"].median()

    # ── STEP 2: head-to-head on held-out data ──
    print("\n" + "=" * 92)
    print("STEP 2 — HEAD-TO-HEAD ON HELD-OUT MAY-JUL 2026")
    print("=" * 92)
    real = test.groupby(["p_bin", "tau_bin"], observed=True)["measured"].median()
    curve = test.groupby(["p_bin", "tau_bin"], observed=True)["curve"].median()
    ntest = test.groupby(["p_bin", "tau_bin"], observed=True)["cell"].size()

    comp = pd.concat([real.rename("real"), curve.rename("curve"),
                      emp_raw.rename("emp_raw"), emp_smooth.rename("emp_smooth"),
                      ntest.rename("n_test"), cnt.rename("n_train")], axis=1).dropna(subset=["real"])
    comp["curve_err"] = (comp["curve"] - comp["real"]).abs()
    comp["emp_err"] = (comp["emp_raw"] - comp["real"]).abs()
    comp["emp_s_err"] = (comp["emp_smooth"] - comp["real"]).abs()
    comp["winner"] = np.where(comp["emp_err"] < comp["curve_err"], "empirical", "curve")
    comp["curve_ratio"] = comp["real"] / comp["curve"]
    comp["emp_ratio"] = comp["real"] / comp["emp_raw"]

    # noise band on the held-out truth
    ci = {k: boot_median_ci(g["measured"], rng)
          for k, g in test.groupby(["p_bin", "tau_bin"], observed=True)}
    comp["real_lo"] = [ci.get(i, (np.nan, np.nan))[0] for i in comp.index]
    comp["real_hi"] = [ci.get(i, (np.nan, np.nan))[1] for i in comp.index]
    # a "tie" = both deltas inside the held-out truth's 95% band
    comp["tie"] = ((comp["curve"].between(comp["real_lo"], comp["real_hi"]))
                   & (comp["emp_raw"].between(comp["real_lo"], comp["real_hi"])))
    comp.loc[comp["tie"], "winner"] = "tie"

    show = comp.reset_index()
    show.columns = ["p_bin", "tau_bin"] + list(show.columns[2:])
    print("\nheld-out truth vs both deltas (units: dlogit/dln S, scale-free)")
    print(show[["p_bin", "tau_bin", "n_train", "n_test", "real", "curve", "emp_raw",
                "curve_err", "emp_err", "winner"]]
          .to_string(index=False, float_format=lambda x: f"{x:8.3f}"))

    tally = comp["winner"].value_counts()
    print(f"\nOVERALL TALLY  empirical {int(tally.get('empirical',0))} : "
          f"curve {int(tally.get('curve',0))} : tie {int(tally.get('tie',0))}")
    print(f"  median |error|  curve {comp['curve_err'].median():.4f}   "
          f"empirical(raw) {comp['emp_err'].median():.4f}   "
          f"empirical(smooth) {comp['emp_s_err'].median():.4f}")
    print(f"  smoothed vs raw: {'smoothed generalizes better' if comp['emp_s_err'].median() < comp['emp_err'].median() else 'raw generalizes better'}")

    # ── STEP 3: split by data sufficiency ──
    print("\n" + "=" * 92)
    print("STEP 3 — VERDICT SPLIT BY DATA SUFFICIENCY")
    print("=" * 92)
    comp["group"] = np.where(comp["n_train"] >= CELL_THRESH, "A (data-rich)", "B (thin)")
    for grp, g in comp.groupby("group"):
        t = g["winner"].value_counts()
        print(f"\n{grp}:  {len(g)} cells   empirical {int(t.get('empirical',0))} : "
              f"curve {int(t.get('curve',0))} : tie {int(t.get('tie',0))}")
        print(f"   median |err| curve {g['curve_err'].median():.4f}  empirical {g['emp_err'].median():.4f}")
        print(f"   median ratio real/curve {g['curve_ratio'].median():.3f}   "
              f"real/empirical {g['emp_ratio'].median():.3f}")

    # ── STEP 4: the cells that matter ──
    print("\n" + "=" * 92)
    print("STEP 4 — THE KNOWN-BROKEN CELLS (curve delta is wrong here)")
    print("=" * 92)
    kb = comp[comp.index.isin(KNOWN_BROKEN)]
    k = kb.reset_index()
    k.columns = ["p_bin", "tau_bin"] + list(k.columns[2:])
    print(k[["p_bin", "tau_bin", "n_train", "n_test", "real", "curve", "emp_raw",
             "curve_err", "emp_err", "curve_ratio", "emp_ratio", "group", "winner"]]
          .to_string(index=False, float_format=lambda x: f"{x:8.3f}"))
    t = kb["winner"].value_counts()
    print(f"\nknown-broken tally  empirical {int(t.get('empirical',0))} : "
          f"curve {int(t.get('curve',0))} : tie {int(t.get('tie',0))}")

    comp.to_csv("research/data/headtohead.csv")
    print("\nper-cell results -> research/data/headtohead.csv")


if __name__ == "__main__":
    main()
