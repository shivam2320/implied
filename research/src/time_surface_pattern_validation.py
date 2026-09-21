from __future__ import annotations

from collections import defaultdict
import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd


HOLDOUT = pd.Timestamp("2026-05-01", tz="UTC")
CHUNK = 500_000
MIN_STRIKES = 3
MIN_CLOCK_RMS = 0.001  # 0.1c across the ladder
COLS = ["event", "from_ts", "to_ts", "horizon_min", "pinned", "tau_min",
        "actual_dp", "m3_previous_exact_dp", "m5_previous_exact_spot_time_dp"]
KEY = ["event", "from_ts", "to_ts", "horizon_min"]


def tau_band(value):
    if value < 360: return "<6h"
    if value < 1440: return "6-24h"
    if value < 4320: return "1-3d"
    return "3d+"


def main():
    source = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/time_multihorizon_full.csv.gz")
    output = Path(sys.argv[2] if len(sys.argv) > 2 else "/tmp/time_surface_pattern_validation.json")
    carry = pd.DataFrame()
    aggregate = defaultdict(lambda: np.zeros(10))
    event_aggregate = defaultdict(lambda: np.zeros(4))

    def consume(d):
        if d.empty: return
        ts = pd.to_datetime(d.to_ts, utc=True)
        finite = np.isfinite(d[["horizon_min", "pinned", "tau_min", "actual_dp",
                                "m3_previous_exact_dp", "m5_previous_exact_spot_time_dp"]].to_numpy(float)).all(axis=1)
        d = d[(ts >= HOLDOUT) & (d.pinned == 0) & finite].copy()
        if d.empty: return
        d["x"] = d.m5_previous_exact_spot_time_dp - d.m3_previous_exact_dp
        d["y"] = d.actual_dp - d.m3_previous_exact_dp
        d["xx"] = d.x * d.x; d["yy"] = d.y * d.y; d["xy"] = d.x * d.y
        grouped = d.groupby(KEY, sort=False).agg(
            n=("x", "size"), sx=("x", "sum"), sy=("y", "sum"),
            sxx=("xx", "sum"), syy=("yy", "sum"), sxy=("xy", "sum"),
            minx=("x", "min"), maxx=("x", "max"), tau=("tau_min", "mean"),
        ).reset_index()
        grouped = grouped[(grouped.n >= MIN_STRIKES) &
                          (np.sqrt(grouped.sxx / grouped.n) >= MIN_CLOCK_RMS) &
                          (grouped.syy > 0)]
        for row in grouped.itertuples(index=False):
            label = f"{int(row.horizon_min)}m:{tau_band(row.tau)}"
            cosine = row.sxy / np.sqrt(row.sxx * row.syy)
            sse_time = row.syy - 2 * row.sxy + row.sxx
            sse_location = max(0, row.syy - row.sy * row.sy / row.n)
            sse_location_time = max(0, sse_time - (row.sy - row.sx) ** 2 / row.n)
            vals = np.array([
                1, row.n, cosine, float(cosine > 0), float(row.minx < 0 < row.maxx),
                row.syy, sse_time, sse_location, sse_location_time, row.sxx,
            ])
            aggregate[label] += vals
            event_aggregate[(label, row.event)] += [row.n, row.syy, sse_time, sse_location_time - sse_location]

    for ci, chunk in enumerate(pd.read_csv(source, usecols=COLS, chunksize=CHUNK), 1):
        d = pd.concat([carry, chunk], ignore_index=True) if not carry.empty else chunk
        last = d.iloc[-1]
        tail = np.ones(len(d), dtype=bool)
        for col in KEY:
            tail &= d[col].to_numpy() == last[col]
        carry = d[tail].copy()
        consume(d[~tail])
        if ci % 10 == 0:
            print(f"surface chunks={ci}", flush=True)
    consume(carry)

    result = {}
    for label, a in aggregate.items():
        windows, rows, cos, positive, both, sse0, sse1, ssel0, ssel1, sxx = a
        result[label] = {
            "windows": int(windows), "strike_rows": int(rows),
            "mean_window_cosine": float(cos / windows),
            "positive_cosine_window_rate": float(positive / windows),
            "both_clock_signs_window_rate": float(both / windows),
            "fixed_clock_rmse_improvement": float(1 - np.sqrt(sse1 / rows) / np.sqrt(sse0 / rows)),
            "clock_after_free_location_rmse_improvement": float(1 - np.sqrt(ssel1 / rows) / np.sqrt(ssel0 / rows)) if ssel0 > 0 else None,
            "clock_rms_cents": float(100 * np.sqrt(sxx / rows)),
        }
    output.write_text(json.dumps({
        "source": str(source), "holdout_start": str(HOLDOUT),
        "minimum_strikes": MIN_STRIKES, "minimum_clock_rms_cents": 100 * MIN_CLOCK_RMS,
        "results": result,
        "interpretation": "Clock factor is evaluated across complete strike ladders; location-adjusted improvement asks whether it adds shape information after allowing an unrestricted common probability shift.",
    }, indent=2, allow_nan=False) + "\n")
    print(json.dumps({"output": str(output), "cells": len(result)}, indent=2))


if __name__ == "__main__":
    main()
