"""Validate the frozen-diffusion clock adjustment against spot-only repricing.

The key identification slice is a fresh-quote window in which BTC is
nearly flat. Spot repricing is then negligible, so the incremental B5-B3 forecast
isolates the clock assumption. All confidence intervals resample expiry events.
"""
from __future__ import annotations

from collections import defaultdict
import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd


CHUNK_ROWS = 400_000
TRAIN_END = pd.Timestamp("2026-05-01", tz="UTC")
RNG_SEED = 20260902
N_BOOT = 2_000
MIN_TIME_MOVE = 0.005
MIN_TIME_MOVE_DP = 0.001
TAU_BANDS = ((0, 360, "<6h"), (360, 1440, "6-24h"),
             (1440, 4320, "1-3d"), (4320, np.inf, "3d+"))


class EventSums:
    def __init__(self) -> None:
        self.rows: dict[str, np.ndarray] = defaultdict(lambda: np.zeros(9, dtype=float))

    def add(self, event: np.ndarray, actual: np.ndarray, spot: np.ndarray,
            b3: np.ndarray, b5: np.ndarray) -> None:
        r3 = actual - b3
        r5 = actual - b5
        time_move = b5 - b3
        for name in np.unique(event):
            mask = event == name
            values = self.rows[str(name)]
            values += np.array([
                mask.sum(), np.abs(r3[mask]).sum(), np.abs(r5[mask]).sum(),
                np.square(r3[mask]).sum(), np.square(r5[mask]).sum(),
                np.dot(time_move[mask], r3[mask]), np.dot(time_move[mask], time_move[mask]),
                (np.sign(time_move[mask]) == np.sign(r3[mask])).sum(),
                np.dot(r5[mask], spot[mask]),
            ])

    def result(self, rng: np.random.Generator, unit: str = "logit") -> dict[str, float | int | list[float] | None]:
        matrix = np.stack(list(self.rows.values())) if self.rows else np.empty((0, 9))
        total = matrix.sum(axis=0) if len(matrix) else np.zeros(9)
        n = total[0]
        if n == 0:
            return {"n": 0, "events": 0}
        mae3, mae5 = total[1] / n, total[2] / n
        slope = total[5] / total[6] if total[6] > 0 else np.nan
        boot_delta = np.empty(N_BOOT)
        boot_slope = np.empty(N_BOOT)
        for index in range(N_BOOT):
            sample = matrix[rng.integers(0, len(matrix), len(matrix))].sum(axis=0)
            boot_delta[index] = (sample[2] - sample[1]) / sample[0]
            boot_slope[index] = sample[5] / sample[6] if sample[6] > 0 else np.nan
        return {
            "n": int(n),
            "events": int(len(matrix)),
            "event_improvement_rate": float(np.mean(matrix[:, 2] / matrix[:, 0] < matrix[:, 1] / matrix[:, 0])),
            f"spot_only_mae_{unit}": float(mae3),
            f"spot_plus_time_mae_{unit}": float(mae5),
            "relative_mae_improvement": float((mae3 - mae5) / mae3),
            "paired_mae_difference_b5_minus_b3": float(mae5 - mae3),
            "paired_mae_difference_95ci": [float(x) for x in np.quantile(boot_delta, [0.025, 0.975])],
            f"spot_only_rmse_{unit}": float(np.sqrt(total[3] / n)),
            f"spot_plus_time_rmse_{unit}": float(np.sqrt(total[4] / n)),
            "incremental_time_slope": None if not np.isfinite(slope) else float(slope),
            "incremental_time_slope_95ci": [float(x) for x in np.nanquantile(boot_slope, [0.025, 0.975])],
            "incremental_direction_accuracy": float(total[7] / n),
        }


def main() -> None:
    source = Path(sys.argv[1] if len(sys.argv) > 1 else
                  "research/data/counterfactual_spot_time_60m.csv.gz")
    output = Path(sys.argv[2] if len(sys.argv) > 2 else
                  "research/data/time_counterfactual_validation.json")
    columns = ["event", "to_ts", "horizon_min", "pinned", "stale_mid", "spot_from", "spot_to",
               "tau_min", "actual_dp", "actual_dlogit", "m3_previous_exact_dp",
               "m5_previous_exact_spot_time_dp", "m3_previous_exact_dlogit",
               "m5_previous_exact_spot_time_dlogit"]
    scopes: dict[str, EventSums] = defaultdict(EventSums)
    probability_scopes: dict[str, EventSums] = defaultdict(EventSums)
    raw_rows = clean_rows = 0
    horizons: set[float] = set()

    for frame in pd.read_csv(source, usecols=columns, chunksize=CHUNK_ROWS):
        raw_rows += len(frame)
        horizons.update(float(value) for value in frame["horizon_min"].dropna().unique())
        numeric = ["spot_from", "spot_to", "tau_min", "actual_dp", "actual_dlogit",
                   "m3_previous_exact_dp", "m5_previous_exact_spot_time_dp",
                   "m3_previous_exact_dlogit", "m5_previous_exact_spot_time_dlogit"]
        valid = np.isfinite(frame[numeric].to_numpy(float)).all(axis=1)
        frame = frame[valid & (frame["pinned"] == 0) & (frame["stale_mid"] == 0)].copy()
        if frame.empty:
            continue
        clean_rows += len(frame)
        timestamp = pd.to_datetime(frame["to_ts"], utc=True)
        log_spot = np.log(frame["spot_to"].to_numpy(float) / frame["spot_from"].to_numpy(float))
        actual = frame["actual_dlogit"].to_numpy(float)
        b3 = frame["m3_previous_exact_dlogit"].to_numpy(float)
        b5 = frame["m5_previous_exact_spot_time_dlogit"].to_numpy(float)
        actual_dp = frame["actual_dp"].to_numpy(float)
        b3_dp = frame["m3_previous_exact_dp"].to_numpy(float)
        b5_dp = frame["m5_previous_exact_spot_time_dp"].to_numpy(float)
        event = frame["event"].to_numpy(str)
        time_move = b5 - b3
        holdout = (timestamp >= TRAIN_END).to_numpy()
        month = timestamp.dt.strftime("%Y-%m").to_numpy()
        meaningful_time = np.abs(time_move) >= MIN_TIME_MOVE
        meaningful_time_dp = np.abs(b5_dp - b3_dp) >= MIN_TIME_MOVE_DP

        masks: list[tuple[str, np.ndarray]] = [
            ("all_clean", np.ones(len(frame), dtype=bool)),
            ("holdout_clean", holdout),
            ("flat_5bp", (np.abs(log_spot) <= 0.0005) & meaningful_time),
            ("holdout_flat_5bp", holdout & (np.abs(log_spot) <= 0.0005) & meaningful_time),
            ("flat_1bp", (np.abs(log_spot) <= 0.0001) & meaningful_time),
            ("holdout_flat_1bp", holdout & (np.abs(log_spot) <= 0.0001) & meaningful_time),
        ]
        tau = frame["tau_min"].to_numpy(float)
        masks.extend((f"holdout_tau:{label}", holdout & (tau >= low) & (tau < high))
                     for low, high, label in TAU_BANDS)
        masks.extend((f"holdout_flat_5bp_tau:{label}", holdout & (np.abs(log_spot) <= 0.0005)
                      & meaningful_time & (tau >= low) & (tau < high))
                     for low, high, label in TAU_BANDS)
        masks.extend((f"month:{label}", month == label) for label in np.unique(month))
        for name, mask in masks:
            if mask.any():
                scopes[name].add(event[mask], actual[mask], log_spot[mask], b3[mask], b5[mask])
        probability_masks: list[tuple[str, np.ndarray]] = [
            ("all_clean", np.ones(len(frame), dtype=bool)),
            ("holdout_clean", holdout),
            ("flat_5bp", (np.abs(log_spot) <= 0.0005) & meaningful_time_dp),
            ("holdout_flat_5bp", holdout & (np.abs(log_spot) <= 0.0005) & meaningful_time_dp),
            ("flat_1bp", (np.abs(log_spot) <= 0.0001) & meaningful_time_dp),
            ("holdout_flat_1bp", holdout & (np.abs(log_spot) <= 0.0001) & meaningful_time_dp),
        ]
        probability_masks.extend((f"holdout_tau:{label}", holdout & (tau >= low) & (tau < high))
                                 for low, high, label in TAU_BANDS)
        probability_masks.extend((f"holdout_flat_5bp_tau:{label}",
                                  holdout & (np.abs(log_spot) <= 0.0005) & meaningful_time_dp
                                  & (tau >= low) & (tau < high))
                                 for low, high, label in TAU_BANDS)
        probability_masks.extend((f"month:{label}", month == label) for label in np.unique(month))
        for name, mask in probability_masks:
            if mask.any():
                probability_scopes[name].add(
                    event[mask], actual_dp[mask], log_spot[mask], b3_dp[mask], b5_dp[mask],
                )

    rng = np.random.default_rng(RNG_SEED)
    result = {
        "source": str(source),
        "definition": "B5 adds frozen-diffusion clock decay to B3 exact frozen-surface spot repricing",
        "filters": {"fresh_changed_quotes_only": True, "unpinned": True,
                    "flat_5bp": "absolute BTC log return over the comparison window <= 5bp",
                    "flat_1bp": "absolute BTC log return over the comparison window <= 1bp",
                    "minimum_incremental_time_move_logit": MIN_TIME_MOVE,
                    "minimum_incremental_time_move_probability": MIN_TIME_MOVE_DP,
                    "holdout_start": str(TRAIN_END)},
        "counts": {"raw": raw_rows, "clean": clean_rows},
        "horizon_minutes": sorted(horizons),
        "scopes": {name: sums.result(rng) for name, sums in scopes.items()},
        "probability_scopes": {name: sums.result(rng, "probability") for name, sums in probability_scopes.items()},
    }
    output.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n")
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
