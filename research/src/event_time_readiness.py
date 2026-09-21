"""Fail-closed readiness audit for distributed-lag residual research."""
from __future__ import annotations

import json
import sys
from pathlib import Path

import numpy as np
import pandas as pd


def main() -> None:
    prefix = Path(sys.argv[1] if len(sys.argv) > 1 else "research/data/event_time")
    output = Path(sys.argv[2] if len(sys.argv) > 2 else f"{prefix}.readiness.json")
    quotes = pd.read_csv(f"{prefix}.quotes.csv.gz", parse_dates=["observed_at", "received_at", "persisted_at", "expires_at"])
    spots = pd.read_csv(f"{prefix}.spots.csv.gz", parse_dates=["received_at"])
    if quotes.empty:
        result = {"ready": False, "reason": "no_quote_observations", "gates": {}}
        output.write_text(json.dumps(result, indent=2) + "\n")
        print(json.dumps(result, indent=2))
        return

    quotes = quotes.sort_values("received_at")
    spots = spots.sort_values("received_at")
    latency = (quotes["received_at"] - quotes["observed_at"]).dt.total_seconds()
    valid = (
        quotes["best_bid"].between(0, 1, inclusive="neither") &
        quotes["best_ask"].between(0, 1, inclusive="neither") &
        (quotes["best_bid"] < quotes["best_ask"]) &
        np.isclose(quotes["midpoint"], (quotes["best_bid"] + quotes["best_ask"]) / 2) &
        np.isclose(quotes["spread"], quotes["best_ask"] - quotes["best_bid"])
    )
    if not spots.empty:
        aligned_spots = spots[["received_at", "price"]].rename(columns={"received_at": "spot_received_at"})
        matched = pd.merge_asof(
            quotes[["received_at"]], aligned_spots,
            left_on="received_at", right_on="spot_received_at",
            direction="nearest", tolerance=pd.Timedelta(seconds=90),
        )
        spot_offset = (matched["spot_received_at"] - matched["received_at"]).dt.total_seconds().abs()
    else:
        matched = pd.DataFrame({"price": np.full(len(quotes), np.nan)})
        spot_offset = pd.Series(np.full(len(quotes), np.nan))
    duration_days = (quotes["observed_at"].max() - quotes["observed_at"].min()).total_seconds() / 86_400
    duplicate_rate = quotes.duplicated(["market_id", "observed_at", "observed_at_source"]).mean()
    metrics = {
        "quote_rows": int(len(quotes)),
        "markets": int(quotes["market_id"].nunique()),
        "duration_days": duration_days,
        "exchange_timestamp_share": float((quotes["observed_at_source"] == "exchange").mean()),
        "valid_book_share": float(valid.mean()),
        "duplicate_rate": float(duplicate_rate),
        "spot_match_share_90s": float(matched["price"].notna().mean()),
        "latency_seconds_median": float(latency.median()),
        "latency_seconds_p99": float(latency.quantile(.99)),
        "fresh_source_timestamp_share_60s": float(((latency >= -5) & (latency <= 60)).mean()),
        "spot_offset_seconds_p99": float(spot_offset.quantile(.99)),
    }
    gates = {
        "at_least_100k_quotes": metrics["quote_rows"] >= 100_000,
        "at_least_20_markets": metrics["markets"] >= 20,
        "at_least_28_days": metrics["duration_days"] >= 28,
        "exchange_timestamp_share_at_least_95pct": metrics["exchange_timestamp_share"] >= .95,
        "valid_books_at_least_99_9pct": metrics["valid_book_share"] >= .999,
        "no_duplicate_event_keys": metrics["duplicate_rate"] == 0,
        "spot_match_at_least_99pct": metrics["spot_match_share_90s"] >= .99,
        "median_latency_at_most_5s": metrics["latency_seconds_median"] <= 5,
        "fresh_source_timestamps_at_least_95pct": metrics["fresh_source_timestamp_share_60s"] >= .95,
        "spot_offset_p99_at_most_30s": metrics["spot_offset_seconds_p99"] <= 30,
    }
    result = {"ready": all(gates.values()), "metrics": metrics, "gates": gates}
    output.write_text(json.dumps(result, indent=2, allow_nan=False) + "\n")
    print(json.dumps(result, indent=2, allow_nan=False))


if __name__ == "__main__":
    main()
