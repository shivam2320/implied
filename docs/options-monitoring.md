# Options operational monitoring

`GET /v1/assets/BTC/options-monitoring` is an authenticated, rate-limited,
private/no-store operational snapshot. It reads PostgreSQL and the shared options
queue without contacting venues or fitting new distributions. ETH is also supported.

```sh
curl --fail-with-body \
  -H "x-api-key: $IMPLIED_API_KEY" \
  "$IMPLIED_API_URL/v1/assets/BTC/options-monitoring"
```

## Signals and interpretation

- `enabled` reflects both `OPTIONS_ENABLED` and the configured asset list.
- `sources[].data_status` uses the latest-distribution validation path. Per-source
  fresh, stale and rejected expiry counts are exact expiry/settlement series counts,
  not a claim that every listed contract is supported. The latest surface looks
  back 24 hours and excludes expired series; older data becomes unavailable.
- `newest_usable_observation_at` includes usable-but-stale fits. Always inspect
  `data_status` and expiry counts. `unverified_reference_expiries` includes legacy
  unknowns and receipt-only reference prices.
- `collection_state` distinguishes disabled, unsupported, never recorded
  (`unknown`), overdue, and recent. The last attempt time is the database recording
  time of a source summary for the current model, not the last successful fit.
  Recent failed collection is still recent; inspect `last_outcome`.
- `collection_overdue_after_ms` is `max(180000, 3 × OPTIONS_INTERVAL_MS)`.
  This is an initial operational detection threshold, not an SLA.
- `outcomes` aggregates the preceding hour by source, scope, status and reason.
  Counts are persisted attempts, including retries, not unique market events.
  Source and expiry counts must not be added together as a single failure rate.
  Adapter exclusions and fitter rejections retain their distinct reason codes.
- `queue` is shared across **all configured assets**, not just the requested
  asset. Counts describe retained waiting/active/delayed/failed jobs; failed-job
  count is not a lifetime counter. Delayed scheduler jobs are normal.
- `oldest_waiting_age_ms` describes the head waiting job's age since original
  enqueue plus its original configured delay. Retries can include earlier work
  and backoff; this is not a pure per-attempt dispatch latency. Null means no
  sampled waiting job. `active_elapsed_ms` uses the sampled active job's
  `processedOn`; null means none. Queue values are sampled independently and can
  change during the read.
- Storage/queue read failures return 503 `OPTIONS_MONITORING_UNAVAILABLE` with
  `Retry-After: 5`, rather than an apparently healthy empty report.

Worker logs record `jobId`, `attempt`, `queueDelayMs` at start and `durationMs`
at finish. Delay has the same original-eligibility semantics as the queue age
above. Finish is emitted on success and failure; use the existing failed/completed
events and collection outcomes to determine the result.

## API errors and latency

The API now samples options telemetry before serializing `/metrics`. Samples
are cached for ten seconds, dependency reads are single-flight, and a five-second
deadline reports `implied_options_monitoring_up 0` and removes old options gauges
instead of serving apparently healthy stale measurements. A hung scrape itself
is covered by Prometheus target availability.

Exported gauges include per-asset configuration and per-supported-source
collection overdue/failure state and fresh-series count, plus shared queue pause,
waiting age and active elapsed time. Labels are bounded asset/source identities;
no snapshot IDs, customer credentials or failure text are labels.

`monitoring/prometheus/options-alerts.yml` contains sustained five-minute alerts
for missing scrapes/telemetry, overdue or failed collection, no fresh series,
queue stalls and API 5xx above 5%. These thresholds were approved for the pilot
on 19 December 2026. The queue stall condition is an age above five minutes
persisting for another five minutes; collection overdue additionally includes
the collection-cadence threshold described above.

The Prometheus deployment mounts this rule file. Discovery accepts both the
configured `api` role and the legacy `web` role on port 4000. Rule changes require
the accessory configuration update described in `KAMAL.md`; deploying the app
alone does not install them. Alert notification routing and actual delivery
remain pending an operator contact destination.

Validate rules locally:

```sh
podman run --rm --entrypoint /bin/promtool \
  --volume "$PWD/monitoring/prometheus:/rules:ro" --workdir /rules \
  docker.io/prom/prometheus:v3.13.0 test rules options-alerts.test.yml
```

The existing `/metrics` endpoint exports Prometheus request-duration histograms
with route templates, methods and status codes. For example:

```promql
sum by (route) (
  rate(http_request_duration_seconds_count{status_code=~"5.."}[5m])
)
```

Inspect the scrape's labels before installing rules. Keep metrics on the
deployment's internal monitoring network; `/metrics` currently bypasses API-key
authentication and rate limits. Query strings, customer keys and snapshot IDs
are not added as metric labels by this change.

## Initial operator response

Poll monitoring at roughly the configured collection cadence, independently of
the worker. Treat a failed poll as a monitoring failure, not zero failures.

| Signal | First checks |
| --- | --- |
| Enabled/supported source is `unknown` or `overdue` | Worker process, scheduler registration, queue pause/backlog, persistence errors |
| Recent `unavailable`, `error` or `partial` outcomes | Source/expiry collection audit, reason counts, venue and storage logs |
| No fresh usable expiry | Exact-series latest API, quote/reference age, rejected fits, settlement-window exclusions |
| Waiting age or active duration grows across polls | Single-flight worker progress, dependency latency, retry logs |
| HTTP 5xx or latency rises | `/ready`, database/Redis availability, process capacity and request logs |

Do not automatically delete queue jobs or old snapshots to clear alerts. Preserve
the evidence needed for diagnosis. Confirm recovery by observing new accepted
audit records, fresh usable exact-series snapshots and clearing queue backlog.

Hosted scrape/export configuration, notification routing, alert tuning and
measured service targets remain deployment acceptance work. This implementation
provides telemetry and a runbook; it does not install a hosted alerting service.
