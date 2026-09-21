"""Does the surface residual improve next-window belief-move prediction?

Rows are first aggregated across strikes for each event/window. A signal measured over
[t-60m,t] is matched only to the next non-overlapping [t,t+60m] window. Confidence
intervals resample complete expiry events.
"""
from __future__ import annotations

from collections import defaultdict
import csv
import gzip
import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd


HOLDOUT_START = pd.Timestamp("2026-05-01", tz="UTC")
N_BOOT = 5000
RNG_SEED = 20260902
MIN_STRIKES = 3
SIGNALS = ("raw_odds_move", "spot_only_residual", "spot_plus_time_residual")


class PredictiveSums:
    def __init__(self) -> None:
        self.by_event: dict[str, np.ndarray] = defaultdict(lambda: np.zeros(7))

    def add(self, event: str, x: float, y: float) -> None:
        self.by_event[event] += np.array([1, x, y, x*x, y*y, x*y, float(np.sign(x) == np.sign(y))])

    @staticmethod
    def metrics(total: np.ndarray) -> tuple[float, float, float]:
        n, sx, sy, sx2, sy2, sxy, correct = total
        cov = sxy - sx*sy/n
        vx = sx2 - sx*sx/n
        vy = sy2 - sy*sy/n
        corr = cov / np.sqrt(vx*vy) if vx > 0 and vy > 0 else np.nan
        slope = cov / vx if vx > 0 else np.nan
        return float(corr), float(slope), float(correct/n)

    def result(self, rng: np.random.Generator) -> dict:
        matrix = np.stack(list(self.by_event.values())) if self.by_event else np.empty((0, 7))
        if not len(matrix):
            return {"n": 0, "events": 0}
        total = matrix.sum(axis=0)
        corr, slope, direction = self.metrics(total)
        boot_corr = np.empty(N_BOOT)
        for index in range(N_BOOT):
            sample = matrix[rng.integers(0, len(matrix), len(matrix))].sum(axis=0)
            boot_corr[index] = self.metrics(sample)[0]
        return {
            "n": int(total[0]), "events": len(matrix),
            "next_residual_correlation": corr,
            "correlation_95ci": [float(x) for x in np.nanquantile(boot_corr, [0.025, 0.975])],
            "predictive_slope": slope,
            "direction_accuracy": direction,
        }


def main() -> None:
    source = Path(sys.argv[1] if len(sys.argv) > 1 else
                  "research/data/counterfactual_spot_time_60m.csv.gz")
    output = Path(sys.argv[2] if len(sys.argv) > 2 else
                  "research/data/residual_predictiveness.json")
    stats_all = {name: PredictiveSums() for name in SIGNALS}
    stats_holdout = {name: PredictiveSums() for name in SIGNALS}
    previous_by_end: dict[tuple[str, str], dict[str, float]] = {}
    current_key: tuple[str, str, str] | None = None
    values: list[tuple[float, float, float]] = []
    surface_windows = matched_windows = 0

    def finish_group() -> None:
        nonlocal values, surface_windows, matched_windows
        if current_key is None or len(values) < MIN_STRIKES:
            values = []
            return
        event, from_ts, to_ts = current_key
        array = np.asarray(values)
        aggregate = {
            "raw_odds_move": float(array[:, 0].mean()),
            "spot_only_residual": float(array[:, 1].mean()),
            "spot_plus_time_residual": float(array[:, 2].mean()),
        }
        surface_windows += 1
        prior = previous_by_end.get((event, from_ts))
        if prior is not None:
            target = aggregate["spot_plus_time_residual"]
            for name in SIGNALS:
                stats_all[name].add(event, prior[name], target)
                if pd.Timestamp(to_ts, tz="UTC") >= HOLDOUT_START:
                    stats_holdout[name].add(event, prior[name], target)
            matched_windows += 1
        previous_by_end[(event, to_ts)] = aggregate
        values = []

    with gzip.open(source, "rt", newline="") as handle:
        reader = csv.DictReader(handle)
        for row in reader:
            key = (row["event"], row["from_ts"], row["to_ts"])
            if current_key != key:
                finish_group()
                if current_key is not None and current_key[0] != key[0]:
                    previous_by_end.clear()
                current_key = key
            try:
                if int(row["pinned"]) or int(row["stale_mid"]):
                    continue
                actual = float(row["actual_dp"])
                b3 = float(row["m3_previous_exact_dp"])
                b5 = float(row["m5_previous_exact_spot_time_dp"])
                if not np.isfinite([actual, b3, b5]).all():
                    continue
                values.append((actual, actual-b3, actual-b5))
            except (ValueError, KeyError):
                continue
        finish_group()

    rng = np.random.default_rng(RNG_SEED)
    result = {
        "source": str(source),
        "target": "next non-overlapping 60-minute spot-plus-time residual",
        "aggregation": "equal-weight mean across at least three fresh, unpinned strikes",
        "historical_model_fitted": False,
        "surface_windows": surface_windows,
        "matched_nonoverlapping_windows": matched_windows,
        "all": {name: stat.result(rng) for name, stat in stats_all.items()},
        "holdout": {name: stat.result(rng) for name, stat in stats_holdout.items()},
    }
    output.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n")
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
