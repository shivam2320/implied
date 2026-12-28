# Backend production and cost audit

**Follow-up:** the agreed 1-vCPU/2-GB/10-GB, BTC-only, 30-day profile is now
implemented. See [lean deployment](lean-production.md) for automatic retention,
query batching, disabled legacy jobs and resource limits. The initial audit
below records the earlier state; its open implementation items are superseded
where addressed by that guide.

## Verdict

Suitable for a controlled single-worker deployment after the deployment checks
below, **not yet certified for production traffic or arbitrary worker scaling**.
This is a code/local-database audit, not a cloud load test. No production data was
deleted and no measured cloud-cost reduction is claimed.

## Fixes made

| Finding | Change |
| --- | --- |
| Changing ingestion/analytics cadence left old repeat jobs behind | Stable BullMQ scheduler identities with legacy-schedule removal |
| Per-process concurrency allowed replicas to overlap ingestion/analytics | Redis-backed global concurrency of one, established before consumers start |
| Each worker restart added extra full collection/analytics cycles | Startup uses schedules rather than extra timed jobs |
| Repeated manual requests accumulated full jobs | Deduplication while manual work is pending/active |
| Any customer key could trigger expensive pipeline runs | Operational routes disabled by default; opt-in private deployment only, institutional entitlement |
| Every successful authenticated request wrote `lastUsedAt` | Conditional updates at approximately minute resolution; revocation still checked on every request |
| Persisted per-key rate limits were ignored | Enforce the smaller of the key limit and server cap |
| All forwarded IP headers were trusted | Explicit trusted proxy addresses/CIDRs; default is no proxy trust |
| Cache invalidation accumulated one unbounded command pipeline | Per-scan-batch `UNLINK` |
| Limited ascending time-series reads retained oldest rather than newest observations | Fetch latest bounded samples and restore chronological order |
| Options snapshots duplicated 241 reproducible chart samples | New writes omit samples; API regenerates them from preserved model components |
| Latest options used application-side DISTINCT over large JSON payloads | Postgres selects latest IDs before fetching payloads |
| Raw quote/snapshot storage had no maintenance command | Bounded, opt-in retention tool; dry-run by default |
| Every worker subscribed to events it did not consume | Removed worker event subscriber |
| RTDS collector could not be disabled independently | `CHAINLINK_TWAP_ENABLED` switch |

Existing research findings, fit inputs, resolution rules, model parameters and
exact-cutoff freshness policies are preserved. Slowing collection beyond the
180-second reporting freshness window is not a valid cost optimization.

Validation: backend typecheck, lint and build passed. All 393 unit tests passed
across the full run and the corrected activity-test rerun. All seven integration
suites passed (53 tests), including scheduler migration, deduplication, regenerated
plot samples, access control and frozen research evidence. Raw-history maintenance
was exercised in dry-run mode against the isolated test database. Container build,
cloud load testing and destructive retention execution were not performed.

## Local storage evidence

Catalog statistics at audit time showed approximately 1.09 GB allocated to options
snapshots, 530 MB to CLOB observations, 432 MB to markets, 428 MB to market
snapshots and 219 MB to legacy distribution snapshots. These include indexes,
TOAST and reusable space; row estimates are approximate and this is **not** a
production growth forecast. For example, the reference-tick table had allocated
space despite an estimated zero live rows. Deleting rows does not automatically
shrink files. Keep autovacuum enabled; do not routinely run blocking `VACUUM FULL`.

## Small-cloud launch topology

- One API process and **one worker process**, managed Postgres and Redis. Start
  with this topology rather than adding microservices, Kubernetes or extra queues.
- Keep the worker continuously running; scheduled market observations are not
  appropriate for request-driven/serverless suspension.
- Set `OPTIONS_ASSETS=BTC` for the BTC-only product instead of collecting ETH too.
  Keep the existing 30-second ingestion / 60-second fitting cadences initially.
- Set a modest explicit Prisma `connection_limit` in each database URL and a
  `pool_timeout`; budget the total across API, worker, migrations and maintenance.
  Size from observed connection wait time, not machine CPU count.
- Use Redis `maxmemory-policy noeviction` for BullMQ. Evicting queue keys corrupts
  scheduling state. Cache values already expire; monitor Redis memory and queue
  depth before splitting cache and queues into separate services.
- `OPERATIONS_ENABLED=false` on the public API. Run operational commands privately.
  `TRUST_PROXY` accepts comma-separated trusted proxy addresses/CIDRs, not `true`.
  Restrict direct access to the application behind that proxy.
- Keep Postgres/Redis ports private. The root compose file exposes local development
  ports and credentials; it is not a cloud production network configuration.
- Restrict `/metrics` at the ingress. Use `/health` for liveness and `/ready` for
  dependency/schema readiness. Readiness does not certify fresh market data.
- Retain RTDS on one worker only; `CHAINLINK_TWAP_ENABLED=false` on extra workers.
  Global queue concurrency does not make this WebSocket collector a singleton.

## Storage maintenance

Use `pnpm maintenance:history` (dry run) or `pnpm maintenance:history --apply`.
The production profile schedules bounded 30-day cleanup hourly. The original
raw-only command was removed rather than maintaining two retention paths.
See the [current guide](lean-production.md) for tables, limits and backup policy.
Deletion was tested only in the isolated test database; existing local research
data has not been pruned.

## Remaining decisions and deployment gates

1. **Policy implemented:** the selected profile retains 30-day detailed evidence
   and indefinite saved findings, disables legacy workloads explicitly, batches
   probability history and caps write activity at the database budget.
2. **Capacity evidence:** measure worker cycle p95, queue age, event-loop lag, heap,
   database connections, query p95 and daily storage growth over a representative
   collection window. Local catalog sizes cannot size cloud machines reliably.
   CPU-heavy fitting shares the worker event loop; confirm no stalled jobs under
   the actual CPU quota before adding replicas.
3. **Release evidence:** build the container on the target architecture, apply
   migrations as a release step, run authenticated API acceptance, test TLS/proxy
   configuration, and restore a backup into an isolated database. Validate shutdown
   grace periods against the longest observed collection job.

Do not add partitioning, compression services or a data warehouse until the
measured volume/query plan justifies them. Existing composite history indexes
already match the core identity/time lookups.
