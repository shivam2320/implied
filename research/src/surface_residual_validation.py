"""Walk-forward diagnostics for the pure previous-fit frozen-surface residual.

This script does not fit a historical delta. It scores fixed counterfactuals already
emitted by extract_counterfactual.ts and reports whether the result is stable across
calendar regimes and expiry bands. The exact raw previous-fit model (B3) is the
proposed structural estimator; historically scaled variants are diagnostic only.

Usage:
  research/.venv/bin/python research/src/surface_residual_validation.py \
    research/data/counterfactual_60m.csv.gz \
    research/data/surface_residual_validation.json
"""
from __future__ import annotations

from collections import defaultdict
import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd


CHUNK_ROWS = 400_000
MIN_BASELINE_MOVE = 0.01
MODELS = {
    "B1 current-fit linear": "m1_current_corrected_dlogit",
    "B2 previous-fit linear": "m2_previous_linear_dlogit",
    "B3 previous-fit exact frozen surface": "m3_previous_exact_dlogit",
    "B4 legacy exact plus historical tau scale": "m4_previous_exact_corrected_dlogit",
    "B5 previous-fit exact spot plus frozen time": "m5_previous_exact_spot_time_dlogit",
}
TAU_BANDS = ((0, 360, "<6h"), (360, 1440, "6-24h"), (1440, 4320, "1-3d"), (4320, np.inf, "3d+"))


class Moments:
    def __init__(self) -> None:
        self.n = 0
        self.sx2 = self.sxy = 0.0
        self.sr = self.sr2 = self.sabsr = 0.0
        self.ss = self.ss2 = self.srs = 0.0

    def add(self, prediction: np.ndarray, actual: np.ndarray, spot_return: np.ndarray) -> None:
        residual = actual - prediction
        self.n += len(residual)
        self.sx2 += float(np.dot(prediction, prediction))
        self.sxy += float(np.dot(prediction, actual))
        self.sr += float(residual.sum())
        self.sr2 += float(np.dot(residual, residual))
        self.sabsr += float(np.abs(residual).sum())
        self.ss += float(spot_return.sum())
        self.ss2 += float(np.dot(spot_return, spot_return))
        self.srs += float(np.dot(residual, spot_return))

    def result(self) -> dict[str, float | int | None]:
        if self.n == 0:
            return {"n": 0}
        slope = self.sxy / self.sx2 if self.sx2 > 0 else np.nan
        mean_r = self.sr / self.n
        mean_s = self.ss / self.n
        var_r = max(self.sr2 / self.n - mean_r * mean_r, 0)
        var_s = max(self.ss2 / self.n - mean_s * mean_s, 0)
        covariance = self.srs / self.n - mean_r * mean_s
        corr = covariance / np.sqrt(var_r * var_s) if var_r > 0 and var_s > 0 else np.nan
        return {
            "n": self.n,
            "calibration_slope": finite(slope),
            "mean_residual_logit": finite(mean_r),
            "residual_spot_corr": finite(corr),
            "mean_abs_error_logit": self.sabsr / self.n,
            "rmse_logit": np.sqrt(self.sr2 / self.n),
        }


def finite(value: float) -> float | None:
    return float(value) if np.isfinite(value) else None


def main() -> None:
    source = Path(sys.argv[1] if len(sys.argv) > 1 else "research/data/counterfactual_60m.csv.gz")
    output = Path(sys.argv[2] if len(sys.argv) > 2 else "research/data/surface_residual_validation.json")
    columns = [
        "to_ts", "pinned", "stale_mid", "dS", "spot_from", "spot_to", "tau_min",
        "actual_dlogit", "m0_current_linear_dp", *MODELS.values(),
    ]
    stats: dict[tuple[str, str, str], Moments] = defaultdict(Moments)
    raw_rows = common_rows = 0

    for frame in pd.read_csv(source, usecols=columns, chunksize=CHUNK_ROWS):
        raw_rows += len(frame)
        numeric = ["actual_dlogit", "dS", "spot_from", "spot_to", "tau_min", "m0_current_linear_dp", *MODELS.values()]
        valid = np.isfinite(frame[numeric].to_numpy(float)).all(axis=1)
        frame = frame[
            valid & (frame["pinned"] == 0) & (frame["stale_mid"] == 0) & (frame["dS"] != 0)
            & (np.abs(frame["m0_current_linear_dp"]) >= MIN_BASELINE_MOVE)
        ].copy()
        if frame.empty:
            continue
        common_rows += len(frame)
        timestamp = pd.to_datetime(frame["to_ts"], utc=True)
        frame["month"] = timestamp.dt.strftime("%Y-%m")
        spot_return = np.log(frame["spot_to"].to_numpy(float) / frame["spot_from"].to_numpy(float))
        actual = frame["actual_dlogit"].to_numpy(float)

        group_masks: list[tuple[str, np.ndarray]] = [("overall", np.ones(len(frame), dtype=bool))]
        group_masks.extend((f"month:{month}", (frame["month"] == month).to_numpy()) for month in frame["month"].unique())
        tau = frame["tau_min"].to_numpy(float)
        group_masks.extend((f"tau:{label}", (tau >= low) & (tau < high)) for low, high, label in TAU_BANDS)

        for model_name, column in MODELS.items():
            prediction = frame[column].to_numpy(float)
            for group_type, mask in group_masks:
                if mask.any():
                    family, group = group_type.split(":", 1) if ":" in group_type else ("summary", group_type)
                    stats[(family, group, model_name)].add(prediction[mask], actual[mask], spot_return[mask])

    result: dict[str, object] = {
        "definition": "actual logit move minus previous-fit exact raw frozen-surface logit move",
        "historical_delta_fitted": False,
        "source": str(source),
        "filters": {
            "fresh_quotes_only": True,
            "unpinned_probabilities_only": True,
            "nonzero_spot_move": True,
            "minimum_current_linear_probability_move": MIN_BASELINE_MOVE,
        },
        "counts": {"raw": raw_rows, "common_fresh": common_rows},
        "overall": {}, "by_month": {}, "by_tau": {},
    }
    for (family, group, model), moments in stats.items():
        key = "overall" if family == "summary" else ("by_month" if family == "month" else "by_tau")
        container = result[key]
        if key == "overall":
            container[model] = moments.result()
        else:
            container.setdefault(group, {})[model] = moments.result()

    overall = result["overall"]
    b1 = overall["B1 current-fit linear"]["mean_abs_error_logit"]
    b3 = overall["B3 previous-fit exact frozen surface"]["mean_abs_error_logit"]
    b5 = overall["B5 previous-fit exact spot plus frozen time"]["mean_abs_error_logit"]
    result["comparison"] = {
        "b3_mean_abs_error_improvement_vs_b1": (b1 - b3) / b1,
        "b5_mean_abs_error_improvement_vs_b1": (b1 - b5) / b1,
        "b5_mean_abs_error_improvement_vs_b3": (b3 - b5) / b3,
        "interpretation": (
            "Prediction error is diagnostic only: actual surface updates are intentionally left in the residual. "
            "Chronological stability and cross-strike/noise tests remain required."
        ),
    }
    output.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n")
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
