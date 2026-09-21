from __future__ import annotations

from collections import defaultdict
import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd


HOLDOUT = pd.Timestamp("2026-05-01", tz="UTC")
CHUNK = 400_000
N_BOOT = 2_000
RNG = np.random.default_rng(20260904)
TAU_EDGES = (
    (0, 60, "<1h"),
    (60, 180, "1-3h"),
    (180, 360, "3-6h"),
    (360, 1440, "6-24h"),
    (1440, 4320, "1-3d"),
    (4320, np.inf, "3d+"),
)
COLS = [
    "event", "to_ts", "horizon_min", "strike", "pinned", "tau_min",
    "p_to", "model_p_from", "m3_previous_exact_dp",
    "m5_previous_exact_spot_time_dp",
]
EPS = 1e-6


def tau_label(values: np.ndarray) -> np.ndarray:
    out = np.full(len(values), "", dtype=object)
    for lo, hi, label in TAU_EDGES:
        out[(values >= lo) & (values < hi)] = label
    return out


def percentile(parts: list[np.ndarray], q: float) -> float:
    if not parts:
        return float("nan")
    return float(np.quantile(np.concatenate(parts), q))


def bootstrap_event_means(matrix: np.ndarray) -> dict:
    # columns: n, abs_time, brier_time
    boot = np.empty((N_BOOT, 2))
    for i in range(N_BOOT):
        b = matrix[RNG.integers(0, len(matrix), len(matrix))].sum(axis=0)
        boot[i] = (b[1] / b[0], b[2] / b[0])
    return {
        "spot_time_mae_cents_95ci": [
            float(x * 100) for x in np.quantile(boot[:, 0], (0.025, 0.975))
        ],
        "spot_time_brier_95ci": [
            float(x) for x in np.quantile(boot[:, 1], (0.025, 0.975))
        ],
    }


def main() -> None:
    source = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/time_multihorizon_full.csv.gz")
    pit_path = Path(sys.argv[2] if len(sys.argv) > 2 else "research/data/pit.csv")
    output = Path(sys.argv[3] if len(sys.argv) > 3 else "/tmp/time_absolute_accuracy.json")

    pit = pd.read_csv(pit_path, usecols=["event", "terminal_spot"]).drop_duplicates("event")
    terminal = dict(zip(pit.event.astype(str), pit.terminal_spot.astype(float)))

    # n, abs_time, sq_time, signed_time, within .5c/1c/2c,
    # abs_spot, sq_spot, brier_time, brier_spot, brier_market
    totals = defaultdict(lambda: np.zeros(12, dtype=float))
    abs_errors: dict[str, list[np.ndarray]] = defaultdict(list)
    event_totals = defaultdict(lambda: defaultdict(lambda: np.zeros(3, dtype=float)))
    raw_rows = eligible_rows = labelled_rows = 0

    for chunk_i, d in enumerate(pd.read_csv(source, usecols=COLS, chunksize=CHUNK), 1):
        raw_rows += len(d)
        ts = pd.to_datetime(d.to_ts, utc=True)
        numeric = [c for c in COLS if c not in ("event", "to_ts")]
        valid = (
            (ts >= HOLDOUT)
            & (d.pinned == 0)
            & np.isfinite(d[numeric].to_numpy(float)).all(axis=1)
        )
        d = d[valid].copy()
        eligible_rows += len(d)
        d = d[d.event.astype(str).isin(terminal)].copy()
        labelled_rows += len(d)
        if d.empty:
            continue

        event = d.event.astype(str).to_numpy()
        h = d.horizon_min.to_numpy(int)
        tb = tau_label(d.tau_min.to_numpy(float))
        actual = np.clip(d.p_to.to_numpy(float), 0, 1)
        p_from = d.model_p_from.to_numpy(float)
        q_spot = np.clip(p_from + d.m3_previous_exact_dp.to_numpy(float), 0, 1)
        q_time = np.clip(p_from + d.m5_previous_exact_spot_time_dp.to_numpy(float), 0, 1)
        strikes = d.strike.to_numpy(float)
        outcome = np.fromiter(
            (float(terminal[e] > strike) for e, strike in zip(event, strikes)),
            dtype=float,
            count=len(d),
        )

        err_time = q_time - actual
        err_spot = q_spot - actual
        ae_time = np.abs(err_time)
        ae_spot = np.abs(err_spot)
        bt = (outcome - q_time) ** 2
        bs = (outcome - q_spot) ** 2
        bm = (outcome - actual) ** 2

        frame = pd.DataFrame({"h": h, "tau": tb, "event": event})
        for (hh, band), idx in frame.groupby(["h", "tau"], sort=False).indices.items():
            if not band:
                continue
            key = f"{int(hh)}m:{band}"
            at = ae_time[idx]
            es = err_time[idx]
            asp = ae_spot[idx]
            totals[key] += [
                len(idx), at.sum(), np.dot(es, es), es.sum(),
                (at <= 0.005).sum(), (at <= 0.01).sum(), (at <= 0.02).sum(),
                asp.sum(), np.dot(err_spot[idx], err_spot[idx]),
                bt[idx].sum(), bs[idx].sum(), bm[idx].sum(),
            ]
            abs_errors[key].append(at.astype(np.float32, copy=True))

            subevents = event[idx]
            for ev in np.unique(subevents):
                ei = idx[subevents == ev]
                event_totals[key][ev] += [len(ei), ae_time[ei].sum(), bt[ei].sum()]

        if chunk_i % 10 == 0:
            print(
                f"chunks={chunk_i} raw={raw_rows:,} holdout={eligible_rows:,} labelled={labelled_rows:,}",
                flush=True,
            )

    results = {}
    for key, t in totals.items():
        n = t[0]
        events = event_totals[key]
        cis = bootstrap_event_means(np.stack(list(events.values())))
        results[key] = {
            "n": int(n),
            "events": len(events),
            "spot_time_mae_cents": float(100 * t[1] / n),
            "spot_time_rmse_cents": float(100 * np.sqrt(t[2] / n)),
            "spot_time_bias_cents": float(100 * t[3] / n),
            "spot_time_median_abs_error_cents": float(100 * percentile(abs_errors[key], 0.5)),
            "spot_time_p90_abs_error_cents": float(100 * percentile(abs_errors[key], 0.9)),
            "within_0_5c_rate": float(t[4] / n),
            "within_1c_rate": float(t[5] / n),
            "within_2c_rate": float(t[6] / n),
            "spot_only_mae_cents": float(100 * t[7] / n),
            "spot_only_rmse_cents": float(100 * np.sqrt(t[8] / n)),
            "spot_time_brier": float(t[9] / n),
            "spot_only_brier": float(t[10] / n),
            "future_market_quote_brier": float(t[11] / n),
            **cis,
        }

    payload = {
        "source": str(source),
        "holdout_start": str(HOLDOUT),
        "outcome_source": str(pit_path),
        "counts": {
            "raw_rows": raw_rows,
            "eligible_holdout_rows": eligible_rows,
            "settlement_labelled_rows": labelled_rows,
        },
        "results": dict(sorted(results.items(), key=lambda kv: (int(kv[0].split("m:")[0]), kv[0]))),
        "notes": [
            "Quote MAE/RMSE compare the frozen spot-plus-time prediction made at t with the actual Polymarket midpoint at t+h.",
            "One probability point equals one cent; reported quote errors are in cents.",
            "Unchanged quotes are retained and raw midpoint error is reported; historical bid/ask is unavailable.",
            "Brier scores compare predictions with the final binary outcome and are secondary to short-horizon quote error.",
            "The future market quote Brier is an at-t+h benchmark and was not available when the framework prediction was made.",
            "Terminal BTC spot from pit.csv proxies the exact Polymarket resolution source.",
            "Confidence intervals resample entire expiry events.",
        ],
    }
    output.write_text(json.dumps(payload, indent=2, allow_nan=False) + "\n")
    print(json.dumps({"output": str(output), "counts": payload["counts"], "cells": len(results)}, indent=2))


if __name__ == "__main__":
    main()
