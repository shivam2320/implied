from __future__ import annotations

from collections import defaultdict
import json
from pathlib import Path
import sys

import numpy as np
import pandas as pd


TRAIN_END = pd.Timestamp("2026-05-01", tz="UTC")
CHUNK = 400_000
N_BOOT = 2_000
RNG = np.random.default_rng(20260904)
TAU_EDGES = ((0, 360, "<6h"), (360, 1440, "6-24h"),
             (1440, 4320, "1-3d"), (4320, np.inf, "3d+"))
Z_EDGES = ((-np.inf, -1.5, "z<-1.5"), (-1.5, -0.5, "-1.5<=z<-0.5"),
           (-0.5, 0.5, "|z|<0.5"), (0.5, 1.5, "0.5<=z<1.5"),
           (1.5, np.inf, "z>=1.5"))
MODELS = ("spot_only", "structural_time", "calibrated_fresh", "calibrated_all", "flipped_placebo")
COLS = ["event", "to_ts", "horizon_min", "pinned", "stale_mid", "spot_from", "spot_to",
        "tau_min", "actual_dp", "m3_previous_exact_dp", "m5_previous_exact_spot_time_dp",
        "sigma_ref_from", "sigma_ref_to", "standardized_moneyness"]


def tau_label(values):
    out = np.full(len(values), "", dtype=object)
    for lo, hi, label in TAU_EDGES:
        out[(values >= lo) & (values < hi)] = label
    return out


def z_label(values):
    out = np.full(len(values), "", dtype=object)
    for lo, hi, label in Z_EDGES:
        out[(values >= lo) & (values < hi)] = label
    return out


def calibration_pass(source: Path):
    sums_fresh = defaultdict(lambda: np.zeros(3))
    sums_all = defaultdict(lambda: np.zeros(3))
    counts = {"raw": 0, "train": 0, "train_fresh": 0}
    for ci, df in enumerate(pd.read_csv(source, usecols=COLS, chunksize=CHUNK), 1):
        counts["raw"] += len(df)
        ts = pd.to_datetime(df.to_ts, utc=True)
        numeric = [c for c in COLS if c not in ("event", "to_ts")]
        valid = (ts < TRAIN_END) & (df.pinned == 0) & np.isfinite(df[numeric].to_numpy(float)).all(axis=1)
        d = df[valid].copy()
        counts["train"] += len(d)
        counts["train_fresh"] += int((d.stale_mid == 0).sum())
        if d.empty:
            continue
        x = d.m5_previous_exact_spot_time_dp.to_numpy(float) - d.m3_previous_exact_dp.to_numpy(float)
        y = d.actual_dp.to_numpy(float) - d.m3_previous_exact_dp.to_numpy(float)
        tb = tau_label(d.tau_min.to_numpy(float))
        h = d.horizon_min.to_numpy(int)
        fresh = d.stale_mid.to_numpy(int) == 0
        for hh in np.unique(h):
            for band in np.unique(tb[h == hh]):
                m = (h == hh) & (tb == band)
                for target, mm in ((sums_all, m), (sums_fresh, m & fresh)):
                    xx, yy = x[mm], y[mm]
                    if len(xx):
                        target[(int(hh), str(band))] += [len(xx), np.dot(xx, yy), np.dot(xx, xx)]
        if ci % 10 == 0:
            print(f"calibration chunks={ci} raw={counts['raw']:,}", flush=True)

    def finish(sums):
        result = {}
        for key, (n, xy, xx) in sums.items():
            raw = xy / xx if xx > 0 else 1.0
            result[f"{key[0]}m:{key[1]}"] = {"n": int(n), "raw_slope": float(raw),
                                                    "used_slope": float(np.clip(raw, 0, 4))}
        return result
    return counts, finish(sums_fresh), finish(sums_all)


def score_pass(source: Path, cal_fresh: dict, cal_all: dict):
    totals = defaultdict(lambda: np.zeros(5))  # n, abs, sq, inside, abs-predicted-move
    event_diffs = defaultdict(lambda: defaultdict(lambda: np.zeros(3)))  # n, time-spot abs, cal-spot abs
    counts = {"holdout": 0, "holdout_fresh": 0, "holdout_unchanged": 0}
    band_sensitivity = defaultdict(lambda: np.zeros(2))

    def slope(table, h, tau):
        return table.get(f"{int(h)}m:{tau}", {}).get("used_slope", 1.0)

    for ci, df in enumerate(pd.read_csv(source, usecols=COLS, chunksize=CHUNK), 1):
        ts = pd.to_datetime(df.to_ts, utc=True)
        numeric = [c for c in COLS if c not in ("event", "to_ts")]
        valid = (ts >= TRAIN_END) & (df.pinned == 0) & np.isfinite(df[numeric].to_numpy(float)).all(axis=1)
        d = df[valid].copy()
        counts["holdout"] += len(d)
        counts["holdout_fresh"] += int((d.stale_mid == 0).sum())
        counts["holdout_unchanged"] += int((d.stale_mid == 1).sum())
        if d.empty:
            continue
        actual = d.actual_dp.to_numpy(float)
        b3 = d.m3_previous_exact_dp.to_numpy(float)
        clock = d.m5_previous_exact_spot_time_dp.to_numpy(float) - b3
        h = d.horizon_min.to_numpy(int)
        tau = d.tau_min.to_numpy(float)
        tb = tau_label(tau)
        zb = z_label(d.standardized_moneyness.to_numpy(float))
        spot_ret = np.log(d.spot_to.to_numpy(float) / d.spot_from.to_numpy(float))
        vol_change = np.abs(np.log(d.sigma_ref_to.to_numpy(float) / d.sigma_ref_from.to_numpy(float)))
        stale = d.stale_mid.to_numpy(int) == 1
        lam_f = np.array([slope(cal_fresh, hh, tt) for hh, tt in zip(h, tb)])
        lam_a = np.array([slope(cal_all, hh, tt) for hh, tt in zip(h, tb)])
        preds = {
            "spot_only": b3,
            "structural_time": b3 + clock,
            "calibrated_fresh": b3 + lam_f * clock,
            "calibrated_all": b3 + lam_a * clock,
            "flipped_placebo": b3 - clock,
        }
        event = d.event.to_numpy(str)
        for hh in np.unique(h):
            hm = h == hh
            scopes = {"all": hm, "flat_5bp": hm & (np.abs(spot_ret) <= .0005),
                      "stable_realized_vol": hm & (vol_change <= .10)}
            scopes.update({f"tau:{label}": hm & (tb == label) for _, _, label in TAU_EDGES})
            scopes.update({f"moneyness:{label}": hm & (zb == label) for _, _, label in Z_EDGES})
            for scope, mask in scopes.items():
                if not mask.any():
                    continue
                scope_key = f"{int(hh)}m:{scope}"
                for model, pred in preds.items():
                    err = actual[mask] - pred[mask]
                    is_stale = stale[mask]
                    # Historical bids/asks are absent. For an unchanged midpoint,
                    # score distance outside a conservative +/-0.5c latent band.
                    interval_abs = np.where(is_stale, np.maximum(np.abs(err) - .005, 0), np.abs(err))
                    key = (scope_key, model, "all_interval_0.5c")
                    totals[key] += [len(err), interval_abs.sum(), np.dot(interval_abs, interval_abs),
                                    (interval_abs == 0).sum(), np.abs(pred[mask]).sum()]
                    fresh_mask = ~is_stale
                    if fresh_mask.any():
                        ef = err[fresh_mask]
                        key = (scope_key, model, "changed_only")
                        totals[key] += [len(ef), np.abs(ef).sum(), np.dot(ef, ef),
                                        (np.abs(ef) <= .005).sum(), np.abs(pred[mask][fresh_mask]).sum()]
                    if model in ("spot_only", "structural_time", "calibrated_fresh"):
                        for ev in np.unique(event[mask]):
                            em = mask & (event == ev)
                            ee = actual[em] - pred[em]
                            il = np.where(stale[em], np.maximum(np.abs(ee) - .005, 0), np.abs(ee))
                            slot = event_diffs[scope_key][ev]
                            if model == "spot_only": slot[0] += len(ee); slot[1] -= il.sum(); slot[2] -= il.sum()
                            elif model == "structural_time": slot[1] += il.sum()
                            else: slot[2] += il.sum()
                # Sensitivity of structural-vs-spot comparison to assumed no-tick band.
                for tick_band in (.001, .005, .01):
                    for model in ("spot_only", "structural_time"):
                        err = actual[mask] - preds[model][mask]
                        loss = np.where(stale[mask], np.maximum(np.abs(err) - tick_band, 0), np.abs(err)).sum()
                        band_sensitivity[(scope_key, tick_band)][0 if model == "spot_only" else 1] += loss
        if ci % 10 == 0:
            print(f"holdout chunks={ci} rows={counts['holdout']:,}", flush=True)

    results = {}
    for (scope, model, sample), t in totals.items():
        n, ab, sq, inside, ap = t
        results.setdefault(scope, {}).setdefault(sample, {})[model] = {
            "n": int(n), "mae_probability": float(ab / n), "rmse_probability": float(np.sqrt(sq / n)),
            "inside_0.5c_band_rate": float(inside / n), "mean_abs_predicted_move_cents": float(100 * ap / n),
        }
    cis = {}
    for scope, by_event in event_diffs.items():
        matrix = np.stack(list(by_event.values()))
        boot = np.empty((N_BOOT, 2))
        for i in range(N_BOOT):
            b = matrix[RNG.integers(0, len(matrix), len(matrix))].sum(axis=0)
            boot[i] = b[1:] / b[0]
        total = matrix.sum(axis=0)
        cis[scope] = {
            "events": len(matrix),
            "structural_minus_spot_mae": float(total[1] / total[0]),
            "structural_minus_spot_95ci": [float(x) for x in np.quantile(boot[:, 0], [.025, .975])],
            "calibrated_fresh_minus_spot_mae": float(total[2] / total[0]),
            "calibrated_fresh_minus_spot_95ci": [float(x) for x in np.quantile(boot[:, 1], [.025, .975])],
        }
    sensitivity = {}
    for (scope, band), (spot, timed) in band_sensitivity.items():
        sensitivity.setdefault(scope, {})[f"{100*band:.1f}c"] = {
            "structural_loss_improvement": float((spot - timed) / spot) if spot else None}
    return counts, results, cis, sensitivity


def main():
    source = Path(sys.argv[1] if len(sys.argv) > 1 else "/tmp/time_multihorizon_full.csv.gz")
    output = Path(sys.argv[2] if len(sys.argv) > 2 else "/tmp/time_multihorizon_validation.json")
    counts_train, cal_fresh, cal_all = calibration_pass(source)
    counts_test, results, cis, sensitivity = score_pass(source, cal_fresh, cal_all)
    payload = {
        "source": str(source), "train_end": str(TRAIN_END),
        "calibration_counts": counts_train,
        "calibration_fresh_changed_quotes": cal_fresh,
        "calibration_all_quotes": cal_all,
        "holdout_counts": counts_test,
        "results": results,
        "event_clustered_mae_differences": cis,
        "unchanged_quote_band_sensitivity": sensitivity,
        "notes": [
            "All emitted pairs passed the production isFitUsable quality gate at both endpoints.",
            "Historical bid/ask fields are empty; unchanged quotes are interval-scored with sensitivity bands, not treated as executable books.",
            "sigma_ref is trailing realized BTC volatility, not contemporaneous options implied volatility.",
        ],
    }
    output.write_text(json.dumps(payload, indent=2, allow_nan=False) + "\n")
    print(json.dumps({"output": str(output), "train": counts_train, "holdout": counts_test}, indent=2))


if __name__ == "__main__":
    main()
