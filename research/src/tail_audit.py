"""
Fit calibration audit — PIT + coverage, per variant per horizon.

PIT = F_fit(S_T): where the realized terminal price fell in the fitted distribution.
If the fit is calibrated, PIT ~ Uniform(0,1), so:
    P(PIT < 0.05) should be  5%   <- the CRASH tail (outcome below the curve's P05)
    P(PIT < 0.10) should be 10%
    P(PIT < 0.50) should be 50%   <- the middle (median calibration)
    P(PIT > 0.95) should be  5%   <- the upside tail
A crash tail that is TOO THIN shows up as P(PIT<0.05) well ABOVE 5%: the outcome keeps
landing below where the curve said it plausibly could.

CLUSTERING. Every snapshot of one event shares a single realized S_T, so PITs within an
event are massively correlated -- the effective sample size is the number of EVENTS, not
snapshots. The extractor already emits at most one row per (event, horizon, variant), and
all confidence intervals here bootstrap over EVENTS.

Run from repo root:
  research/.venv/bin/python research/src/tail_audit.py
"""
from __future__ import annotations

import sys
from pathlib import Path

import numpy as np
import pandas as pd

RNG_SEED = 20260801
N_BOOT = 2000

HORIZON_LABEL = {5: "5m", 15: "15m", 30: "30m", 60: "1h", 120: "2h", 240: "4h",
                 360: "6h", 720: "12h", 1440: "1d", 2880: "2d", 4320: "3d", 10080: "7d"}
# Horizons grouped for the "did we harm horizons that were already fine" check.
NEAR = [5, 15, 30, 60, 120, 240, 360]
FAR = [720, 1440, 2880, 4320, 10080]


def load(path: Path) -> pd.DataFrame:
    df = pd.read_csv(path)
    df = df[np.isfinite(df["pit"])]
    return df


def boot_ci(flags: np.ndarray, events: np.ndarray, rng) -> tuple[float, float]:
    """Bootstrap a rate by resampling EVENTS (not rows)."""
    uniq = pd.unique(events)
    idx = {e: np.where(events == e)[0] for e in uniq}
    out = []
    for _ in range(N_BOOT):
        pick = rng.choice(uniq, len(uniq), replace=True)
        sel = np.concatenate([idx[e] for e in pick])
        out.append(flags[sel].mean())
    return float(np.quantile(out, .025)), float(np.quantile(out, .975))


def rates(s: pd.DataFrame, rng) -> dict:
    p = s["pit"].to_numpy(float)
    ev = s["event"].to_numpy()
    lo05, hi05 = boot_ci((p < 0.05).astype(float), ev, rng)
    return {
        "n": len(p),
        "P05": float((p < 0.05).mean()),
        "P05_lo": lo05, "P05_hi": hi05,
        "P10": float((p < 0.10).mean()),
        "P50": float((p < 0.50).mean()),
        "P90": float((p > 0.90).mean()),
        "P95": float((p > 0.95).mean()),
        "mean_pit": float(p.mean()),
    }


def verdict(r: dict) -> str:
    """Step-3 scoreboard for one cell."""
    p05, lo, hi = r["P05"], r["P05_lo"], r["P05_hi"]
    if lo <= 0.05 <= hi:
        tail = "OK"
    elif p05 > 0.05:
        tail = "THIN"      # too many outcomes below P05 -> crash tail too thin
    else:
        tail = "FAT"       # too few -> over-corrected
    mid = "OK" if abs(r["P50"] - 0.50) <= 0.06 else "BROKEN"
    return f"{tail}/{mid}"


def table(df: pd.DataFrame, variant: str, rng) -> pd.DataFrame:
    s = df[df["variant"] == variant]
    rows = []
    for h in sorted(s["horizon_min"].unique()):
        sub = s[s["horizon_min"] == h]
        if len(sub) < 30:
            continue
        r = rates(sub, rng)
        r["horizon"] = HORIZON_LABEL.get(h, str(h))
        r["_h"] = h
        r["tail/mid"] = verdict(r)
        rows.append(r)
    t = pd.DataFrame(rows).sort_values("_h")
    return t.set_index("horizon")[["n", "P05", "P05_lo", "P05_hi", "P10", "P50", "P95", "mean_pit", "tail/mid"]]


def fmt(t: pd.DataFrame) -> str:
    def f(v):
        return f"{v:7.3f}" if isinstance(v, float) else str(v)
    return t.to_string(formatters={c: (lambda v: f"{v:7.1%}") for c in
                                   ["P05", "P05_lo", "P05_hi", "P10", "P50", "P95"]},
                       float_format=lambda v: f"{v:7.3f}")


def pooled(df: pd.DataFrame, variant: str, horizons: list, rng) -> dict:
    s = df[(df["variant"] == variant) & (df["horizon_min"].isin(horizons))]
    return rates(s, rng) if len(s) else {}


def main() -> None:
    path = Path(sys.argv[1] if len(sys.argv) > 1 else "research/data/pit.csv")
    df = load(path)
    rng = np.random.default_rng(RNG_SEED)
    variants = [v for v in ["baseline", "B", "B2", "W"] if v in set(df["variant"])]
    print(f"{len(df):,} pit rows | {df['event'].nunique()} events | variants {variants}")
    print("Targets: P05=5%  P10=10%  P50=50%  P95=5%.  CIs bootstrap over EVENTS.\n")

    # Is variant A literally identical to baseline?
    b = df[df.variant == "baseline"].set_index(["event", "horizon_min"])["pit"]
    if "A" in variants:
        a = df[df.variant == "A"].set_index(["event", "horizon_min"])["pit"]
        j = pd.concat([b.rename("b"), a.rename("a")], axis=1).dropna()
        print(f"VARIANT A vs BASELINE: max |PIT diff| = {(j.a - j.b).abs().max():.3e}"
              f"  -> {'IDENTICAL (A is a no-op)' if (j.a-j.b).abs().max() < 1e-12 else 'differs'}\n")

    for v in variants:
        print("=" * 100)
        print(f"VARIANT {v}")
        print("=" * 100)
        print(fmt(table(df, v, rng)))
        print()

    print("=" * 100)
    print("SIDE BY SIDE — crash tail P(PIT<0.05), target 5%")
    print("=" * 100)
    piv = {}
    for v in variants:
        t = table(df, v, rng)
        piv[v] = t["P05"]
    print(pd.DataFrame(piv).to_string(float_format=lambda x: f"{x:7.1%}"))

    print("\nSIDE BY SIDE — middle P(PIT<0.50), target 50% (must NOT break)")
    piv = {v: table(df, v, rng)["P50"] for v in variants}
    print(pd.DataFrame(piv).to_string(float_format=lambda x: f"{x:7.1%}"))

    print("\nPOOLED near-expiry (<=6h) vs far (>=12h)")
    rows = []
    for v in variants:
        for nm, hs in (("near <=6h", NEAR), ("far >=12h", FAR)):
            r = pooled(df, v, hs, rng)
            if r:
                rows.append({"variant": v, "group": nm, "n": r["n"], "P05": r["P05"],
                             "P05_CI": f"[{r['P05_lo']:.1%},{r['P05_hi']:.1%}]",
                             "P10": r["P10"], "P50": r["P50"], "P95": r["P95"]})
    print(pd.DataFrame(rows).to_string(index=False, float_format=lambda x: f"{x:7.1%}"))

    # Fitted log-skew actually achieved, to confirm the anchor bites.
    print("\nFITTED LOG-SKEW achieved (median by variant x horizon group)")
    df["grp"] = np.where(df["horizon_min"].isin(NEAR), "near <=6h", "far >=12h")
    print(df.pivot_table(index="grp", columns="variant", values="log_skew", aggfunc="median")
            .to_string(float_format=lambda x: f"{x:8.4f}"))


if __name__ == "__main__":
    main()
