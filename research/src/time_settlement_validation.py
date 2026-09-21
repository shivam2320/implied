from __future__ import annotations

from collections import defaultdict
import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd


HOLDOUT = pd.Timestamp("2026-05-01", tz="UTC")
ANCHORS = (60, 360, 1440, 4320)
COLS = ["event", "to_ts", "horizon_min", "strike", "pinned", "tau_min",
        "model_p_from", "m3_previous_exact_dp", "m5_previous_exact_spot_time_dp"]
EPS = 1e-6


def main():
    source = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/time_multihorizon_full.csv.gz")
    pit_path = Path(sys.argv[2] if len(sys.argv) > 2 else
                    "/Users/shivamalekar/poly/implied/research/data/pit.csv")
    output = Path(sys.argv[3] if len(sys.argv) > 3 else "/tmp/time_settlement_validation.json")
    pit = pd.read_csv(pit_path, usecols=["event", "terminal_spot"]).drop_duplicates("event")
    terminal = dict(zip(pit.event.astype(str), pit.terminal_spot.astype(float)))
    # key -> event -> [n, brier spot/time, logloss spot/time]
    sums = defaultdict(lambda: defaultdict(lambda: np.zeros(5)))
    rows = 0
    for ci, d in enumerate(pd.read_csv(source, usecols=COLS, chunksize=500_000), 1):
        ts = pd.to_datetime(d.to_ts, utc=True)
        d = d[(ts >= HOLDOUT) & (d.pinned == 0) & d.event.isin(terminal)].copy()
        if d.empty: continue
        distances = np.stack([np.abs(d.tau_min.to_numpy(float) - a) for a in ANCHORS], axis=1)
        nearest = np.argmin(distances, axis=1)
        mind = distances[np.arange(len(d)), nearest]
        d = d[mind <= 3].copy()
        if d.empty: continue
        d["anchor"] = np.asarray(ANCHORS)[nearest[mind <= 3]]
        qspot = np.clip(d.model_p_from.to_numpy(float) + d.m3_previous_exact_dp.to_numpy(float), EPS, 1-EPS)
        qtime = np.clip(d.model_p_from.to_numpy(float) + d.m5_previous_exact_spot_time_dp.to_numpy(float), EPS, 1-EPS)
        outcome = np.array([float(terminal[e] > k) for e, k in zip(d.event.astype(str), d.strike.astype(float))])
        bs = (outcome - qspot) ** 2; bt = (outcome - qtime) ** 2
        ls = -(outcome*np.log(qspot) + (1-outcome)*np.log(1-qspot))
        lt = -(outcome*np.log(qtime) + (1-outcome)*np.log(1-qtime))
        for (h, anchor, event), idx in d.groupby(["horizon_min", "anchor", "event"]).indices.items():
            sums[f"{int(h)}m:tau~{int(anchor)}m"][str(event)] += [len(idx), bs[idx].sum(), bt[idx].sum(), ls[idx].sum(), lt[idx].sum()]
            rows += len(idx)
        if ci % 10 == 0: print(f"settlement chunks={ci} selected={rows:,}", flush=True)
    result = {}
    rng = np.random.default_rng(20260904)
    for key, events in sums.items():
        matrix = np.stack(list(events.values())); total = matrix.sum(axis=0); n = total[0]
        boot = np.empty((2000, 2))
        for i in range(2000):
            b = matrix[rng.integers(0, len(matrix), len(matrix))].sum(axis=0)
            boot[i] = [(b[2]-b[1])/b[0], (b[4]-b[3])/b[0]]
        result[key] = {
            "n": int(n), "events": len(matrix),
            "spot_brier": float(total[1]/n), "time_brier": float(total[2]/n),
            "time_minus_spot_brier": float((total[2]-total[1])/n),
            "brier_difference_95ci": [float(x) for x in np.quantile(boot[:,0],[.025,.975])],
            "spot_log_loss": float(total[3]/n), "time_log_loss": float(total[4]/n),
            "time_minus_spot_log_loss": float((total[4]-total[3])/n),
            "log_loss_difference_95ci": [float(x) for x in np.quantile(boot[:,1],[.025,.975])],
        }
    output.write_text(json.dumps({
        "source": str(source), "outcome_source": str(pit_path),
        "warning": "Terminal BTC spot is a dataset proxy for the exact Polymarket resolution source; results are secondary diagnostics.",
        "results": result,
    }, indent=2, allow_nan=False)+"\n")
    print(json.dumps({"output": str(output), "selected_rows": rows, "cells": len(result)}, indent=2))


if __name__ == "__main__": main()
