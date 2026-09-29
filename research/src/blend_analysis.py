"""
Does switching toward sticky-strike fix curve delta's over-steepness?

delta_blend(wCalm, wWide): the calm mixture component's mu slides wCalm of the way with
spot, the wide (big-move) component's slides wWide. (1,1) is production sticky-moneyness;
(0,0) is fully sticky-strike (delta = 0).

Two estimators, both from the prior delta study, used for what each is good for:
  LEVEL      logit(p) ~ btc_close + ln(tau) per cell. Staleness-immune, decay-controlled.
             The spec's ground truth. Used for the per-cell required-w distribution.
             Caveat: compares one per-cell slope against the cell's MEDIAN delta, which
             is unreliable near expiry where delta varies hugely within a cell.
  POOLED     ratio regression on 60-min windows, each observation scaled by its OWN
             point-in-time delta. Handles within-cell delta variation, so this is what
             the moneyness x tau grid uses -- matching the prior study's grid exactly so
             before/after is comparable.

Run from repo root:
  research/.venv/bin/python research/src/blend_analysis.py
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd
from sklearn.linear_model import HuberRegressor

EPS = 1e-4
MIN_DELTA = 1e-7
MIN_OBS = 40
RNG_SEED = 20260803

GRID = ["1_1", "1_05", "1_0", "07_1", "07_05", "07_0", "04_1", "04_05", "04_0"]
GRID_LABEL = {"1_1": "(1.0,1.0) = PRODUCTION", "1_05": "(1.0,0.5)", "1_0": "(1.0,0.0)",
              "07_1": "(0.7,1.0)", "07_05": "(0.7,0.5)", "07_0": "(0.7,0.0)",
              "04_1": "(0.4,1.0)", "04_05": "(0.4,0.5)", "04_0": "(0.4,0.0)"}

TAU_BINS = [(0, 60, "<1h"), (60, 180, "1-3h"), (180, 360, "3-6h"), (360, 720, "6-12h"),
            (720, 1440, "12-24h"), (1440, 4320, "1-3d"), (4320, np.inf, "3d+")]
TAU_ORDER = [b[2] for b in TAU_BINS]
P_BINS = [(0.00, 0.15, "longshot OTM (p<.15)"), (0.15, 0.40, "OTM (.15-.40)"),
          (0.40, 0.60, "ATM (.40-.60)"), (0.60, 0.85, "ITM (.60-.85)"),
          (0.85, 1.01, "near-certain ITM (p>.85)")]
P_ORDER = [b[2] for b in P_BINS]
TAU_GROUPS = [(0, 360, "<6h"), (360, 1440, "6-24h"), (1440, 4320, "1-3d"), (4320, np.inf, "3d+")]
TG_ORDER = [b[2] for b in TAU_GROUPS]
CELL_TAU = [(0, 360, "<6h"), (360, 1440, "6-24h"), (1440, 4320, "1-3d"), (4320, np.inf, "3d+")]


def label_bin(x, bins):
    for lo, hi, nm in bins:
        if lo <= x < hi:
            return nm
    return bins[-1][2]


def logit(p):
    p = np.clip(p, EPS, 1 - EPS)
    return np.log(p / (1 - p))


def robust_slope(x, y, rng=None) -> float:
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


def robust_partial_slope(X, y) -> float:
    X = np.asarray(X, float); y = np.asarray(y, float)
    ok = np.isfinite(y) & np.all(np.isfinite(X), axis=1)
    X, y = X[ok], y[ok]
    if len(y) < 20 or np.std(y) == 0:
        return np.nan
    sx = X.std(axis=0)
    if np.any(sx == 0):
        return np.nan
    sy = float(np.std(y))
    try:
        h = HuberRegressor(epsilon=1.5, alpha=1e-6, max_iter=300)
        h.fit(X / sx, y / sy)
        return float(h.coef_[0]) * sy / sx[0]
    except Exception:
        return np.nan


def load(path: Path) -> pd.DataFrame:
    df = pd.read_csv(path, parse_dates=["ts"],
                     dtype={"event": "category", "strike": "float32",
                            "minutes_to_expiry": "float32", "log_moneyness": "float32"})
    return df.sort_values(["event", "strike", "ts"], kind="mergesort").reset_index(drop=True)


# ─── LEVEL estimator: per-cell measured slope + required w ───────────────────────

def build_cells(df: pd.DataFrame) -> pd.DataFrame:
    d = df.copy()
    d["lg"] = logit(d["yes_mid"].to_numpy())
    d["tau_bin"] = [label_bin(m, CELL_TAU) for m in d["minutes_to_expiry"]]
    d["_pinned"] = ((d["yes_mid"] <= 0.01) | (d["yes_mid"] >= 0.99)).astype(float)
    d["_midr"] = np.round(d["yes_mid"], 4)
    d["cell"] = (d["event"].astype(str) + "|" + d["strike"].astype(int).astype(str)
                 + "|" + d["tau_bin"])

    g = d.groupby("cell", sort=False, observed=True)
    agg = {"n": ("yes_mid", "size"), "p_med": ("yes_mid", "median"),
           "lm_med": ("log_moneyness", "median"), "n_distinct": ("_midr", "nunique"),
           "pinned": ("_pinned", "mean"), "btc_span": ("btc_close", lambda s: s.max() - s.min()),
           "tau_med": ("minutes_to_expiry", "median")}
    for k in GRID:
        agg[f"d_{k}"] = (f"cdl_{k}", "median")
    cells = g.agg(**agg).reset_index()
    cells["tau_bin"] = [c.split("|")[2] for c in cells["cell"]]

    keep = ((cells["n"] >= MIN_OBS) & (cells["pinned"] <= 0.50) & (cells["n_distinct"] >= 8)
            & (cells["btc_span"] >= 300) & (cells["d_1_1"] > MIN_DELTA))
    cells = cells[keep].copy()

    # Measured slope: logit(p) ~ btc_close + ln(tau), Huber.
    slopes = {}
    for cell, c in d[d["cell"].isin(set(cells["cell"]))].groupby("cell", sort=False, observed=True):
        X = np.column_stack([c["btc_close"].to_numpy(float),
                             np.log(np.maximum(c["minutes_to_expiry"].to_numpy(float), 1.0))])
        slopes[cell] = robust_partial_slope(X, c["lg"].to_numpy(float))
    cells["measured"] = cells["cell"].map(slopes)
    cells = cells[np.isfinite(cells["measured"])].copy()

    for k in GRID:
        cells[f"ratio_{k}"] = cells["measured"] / cells[f"d_{k}"]
    cells["p_bin"] = [label_bin(p, P_BINS) for p in cells["p_med"]]
    cells["event"] = [c.split("|")[0] for c in cells["cell"]]
    return cells


# ─── POOLED estimator: 60-min windows, per-observation delta ─────────────────────

def windows(df: pd.DataFrame, lag: int = 12, step_min: int = 60) -> pd.DataFrame:
    out = df.copy()
    out["lg"] = logit(out["yes_mid"].to_numpy())
    g = out.groupby(["event", "strike"], sort=False, observed=True)
    out["d_ts"] = g["ts"].diff(lag).dt.total_seconds() / 60.0
    out["dS"] = g["btc_close"].diff(lag)
    out["d_logit"] = g["lg"].diff(lag)
    ok = (out["d_ts"] == step_min) & out["dS"].notna() & out["d_logit"].notna()
    out = out[ok].copy()
    out["tau_bin"] = [label_bin(m, TAU_BINS) for m in out["minutes_to_expiry"]]
    out["tau_g"] = [label_bin(m, TAU_GROUPS) for m in out["minutes_to_expiry"]]
    out["p_bin"] = [label_bin(p, P_BINS) for p in out["yes_mid"]]
    return out


def pooled_ratio(s: pd.DataFrame, k: str, rng) -> float:
    """Common window set defined by PRODUCTION delta, so variants are not scored on
    different subsets (a larger-delta variant would otherwise admit smaller, more
    quantization-attenuated moves and score artificially low)."""
    s = s[(s["cdl_1_1"] > MIN_DELTA) & (s[f"cdl_{k}"] > MIN_DELTA)]
    s = s[(s["cd_prod"] * s["dS"]).abs() > 0.01]
    if len(s) < 300:
        return np.nan
    if len(s) > 40000:
        s = s.iloc[rng.choice(len(s), 40000, replace=False)]
    return robust_slope((s[f"cdl_{k}"] * s["dS"]).to_numpy(float),
                        s["d_logit"].to_numpy(float), rng)


def grid_table(w: pd.DataFrame, k: str, rng) -> pd.DataFrame:
    m = {tg: {pb: pooled_ratio(w[(w.tau_g == tg) & (w.p_bin == pb)], k, rng)
              for pb in P_ORDER} for tg in TG_ORDER}
    return pd.DataFrame(m).reindex(P_ORDER)


def score(t: pd.DataFrame) -> tuple:
    v = t.to_numpy(float)
    v = v[np.isfinite(v)]
    return float(np.median(np.abs(v - 1))), float(v.min()), float(v.max())


def fmt(t):
    return t.to_string(float_format=lambda x: f"{x:8.3f}")


def main() -> None:
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "research/data/delta_blend.csv")
    df = load(path)
    rng = np.random.default_rng(RNG_SEED)
    print(f"{len(df):,} rows | {df['event'].nunique()} events | "
          f"{df['ts'].min().date()} .. {df['ts'].max().date()}\n")

    # ── STEP 2: is there a single w? ──
    print("=" * 86)
    print("STEP 2 — IS THERE A SINGLE BLEND WEIGHT THAT FIXES IT?")
    print("=" * 86)
    cells = build_cells(df)
    print(f"cells measured (LEVEL estimator): {len(cells):,}\n")
    print("Required one-parameter slide weight w per cell (w = measured / production delta;")
    print("the slide blend is a pure scalar, so this IS the w that would set ratio = 1):")
    req = cells["ratio_1_1"].replace([np.inf, -np.inf], np.nan).dropna()
    req = req[(req > -1) & (req < 3)]
    print(f"  median {req.median():.3f}   p10 {req.quantile(.10):.3f}   p25 {req.quantile(.25):.3f}"
          f"   p75 {req.quantile(.75):.3f}   p90 {req.quantile(.90):.3f}")
    print(f"  IQR {req.quantile(.75) - req.quantile(.25):.3f}"
          f"  ({100*(req.quantile(.75)-req.quantile(.25))/abs(req.median()):.0f}% of median)")
    print("\nRequired w by bucket — if these differ, no single w exists:")
    by = cells.groupby(["tau_bin", "p_bin"], observed=True)["ratio_1_1"].median().unstack()
    print(fmt(by.reindex(index=TG_ORDER, columns=P_ORDER).T))

    # ── STEP 3: does a shape-different blend fix the PATTERN? ──
    print("\n" + "=" * 86)
    print("STEP 3 — RATIO GRID (moneyness x tau), POOLED estimator, per blend")
    print("=" * 86)
    w = windows(df)
    print(f"{len(w):,} 60-min windows\n")
    results = {}
    for k in GRID:
        t = grid_table(w, k, rng)
        results[k] = t
        med, lo, hi = score(t)
        print(f"{GRID_LABEL[k]:24s}  median|ratio-1| {med:6.3f}   worst {lo:6.3f}   best {hi:6.3f}")

    best = min(results, key=lambda k: score(results[k])[0])
    print(f"\nBEST GRID POINT: {GRID_LABEL[best]}")
    print("\n--- PRODUCTION (1.0,1.0) ---")
    print(fmt(results["1_1"]))
    print(f"\n--- BEST {GRID_LABEL[best]} ---")
    print(fmt(results[best]))
    print("\n--- change (best - production) ---")
    print(fmt(results[best] - results["1_1"]))

    print("\nThe two stubborn errors:")
    for pb, tg in [("longshot OTM (p<.15)", "3d+"), ("longshot OTM (p<.15)", "<6h"),
                   ("ATM (.40-.60)", "<6h"), ("OTM (.15-.40)", "<6h")]:
        a, b = results["1_1"].loc[pb, tg], results[best].loc[pb, tg]
        print(f"  {pb:26s} {tg:6s}  {a:.3f} -> {b:.3f}   ({b-a:+.3f})")
    print("Where production was already right (must not break):")
    for pb, tg in [("ITM (.60-.85)", "1-3d"), ("ITM (.60-.85)", "3d+"),
                   ("near-certain ITM (p>.85)", "1-3d"), ("near-certain ITM (p>.85)", "3d+")]:
        a, b = results["1_1"].loc[pb, tg], results[best].loc[pb, tg]
        print(f"  {pb:26s} {tg:6s}  {a:.3f} -> {b:.3f}   ({b-a:+.3f})")

    # ── STEP 4: out-of-sample by time ──
    print("\n" + "=" * 86)
    print("STEP 4 — OUT-OF-SAMPLE (time split, by event date)")
    print("=" * 86)
    edate = df.groupby("event", observed=True)["ts"].max()
    cut = edate.quantile(0.60)
    train_ev = set(edate[edate <= cut].index)
    test_ev = set(edate[edate > cut].index)
    print(f"train: {len(train_ev)} events (<= {cut.date()})   test: {len(test_ev)} events (> {cut.date()})\n")

    wtr = w[w["event"].isin(train_ev)]
    wte = w[w["event"].isin(test_ev)]
    rows = []
    for k in GRID:
        mtr = score(grid_table(wtr, k, rng))[0]
        mte = score(grid_table(wte, k, rng))[0]
        rows.append({"blend": GRID_LABEL[k], "train median|ratio-1|": mtr,
                     "test median|ratio-1|": mte})
    tab = pd.DataFrame(rows)
    print(tab.to_string(index=False, float_format=lambda x: f"{x:8.3f}"))

    btr = tab.loc[tab["train median|ratio-1|"].idxmin(), "blend"]
    print(f"\nbest on TRAIN: {btr}")
    print(f"best on TEST : {tab.loc[tab['test median|ratio-1|'].idxmin(), 'blend']}")
    ktr = [k for k in GRID if GRID_LABEL[k] == btr][0]
    print(f"\nTrain-selected blend {btr} evaluated OUT-OF-SAMPLE:")
    print(fmt(grid_table(wte, ktr, rng)))
    print(f"\nProduction (1.0,1.0) on the same held-out events:")
    print(fmt(grid_table(wte, "1_1", rng)))


if __name__ == "__main__":
    main()
