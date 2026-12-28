# Small-host production deployment

Target: **1 vCPU, 2 GB RAM, 10 GB disk**, BTC-only research, rolling **30-day**
detailed history. `compose.production.yml` is the deployment configuration; the
root `docker-compose.yml` remains local development.

## What runs

- One API, one worker, PostgreSQL 16, Redis 7 and Caddy TLS termination.
- BTC options from the existing adapters and Polymarket BTC terminal ladders.
- Books every 60 seconds; options and prediction fitting every 120 seconds.
  The 180-second reporting freshness rule remains unchanged. Slow/missed cycles
  produce unavailable readings rather than extending that rule.
- One hourly maintenance job on the existing analytics queue. No new service.
- Saved findings indefinitely, limited to 1,000 per account; history beyond 30
  days is unavailable. A 90-day percentile request is explicitly rejected.

The lean profile does **not** run ETH/other assets, macro discovery, holder polls,
Chainlink tick collection, legacy analytics/narratives, calibration captures or
duplicate raw quote archives. Underlying quotes/rules needed for each fit remain
inside the immutable fitted evidence. Disabled legacy endpoints return
`CAPABILITY_DISABLED`; old cached results are not presented as supported data.
Polymarket discovery in this profile covers the BTC “above” terminal ladders.

## Resource and storage controls

| Service | Memory limit |
| --- | --- |
| API | 256 MiB; Node old-space 160 MiB, pressure shedding at 128 MiB heap |
| Worker | 640 MiB; Node old-space 448 MiB |
| Postgres | 512 MiB; shared buffers 64 MiB, work memory 2 MiB |
| Redis | 160 MiB; data maxmemory 64 MiB, **noeviction** |
| TLS edge | 96 MiB |

Steady-state container ceilings total 1,664 MiB, leaving roughly 384 MiB on a
2-GiB host for the OS/container engine. Build images elsewhere; compilation and
migrations are release tasks, not permanent workloads. Disable host swap thrashing
and other co-located applications; this is a small pilot deployment, not a
high-concurrency capacity guarantee.

- API/worker pools each use at most three Postgres connections.
- Two concurrent research calculations per API process; excess gets retryable 503.
- Historical grids select cutoff identities in one SQL query and retrieve each
  evidence payload once. They retain the no-lookahead/no-fallback rules.
- Realized volatility uses the same adjacent log-return arithmetic in Postgres,
  returning a scalar instead of transferring a month of ticks every cycle.
- Expired/model-obsolete warm-state series are removed from Redis.
- New snapshots do not store regenerated plotting samples.
- Logs rotate at 5 MiB × 2 per container; Redis AOF rewrites are enabled.
- At **6,000 MiB allocated database size**, collection and finding creation stop
  with `STORAGE_BUDGET`. Reads, exports and maintenance remain available.
  This is a guardrail, **not a filesystem quota**: WAL, Redis, images, OS and backups
  also use disk. Alert on host disk at 80%, and on database size at 5,000 MiB.

Retention runs in indexed batches of 1,000, at most five batches/table/hour,
with 5-second statement and 1-second lock timeouts. It covers raw observations,
fitted evidence, attempts, price ticks, expired evaluations and legacy series.
Expired market metadata is removed only after its raw child rows are gone.
Late-recorded fitted evidence survives until both observation and recording
times are outside the window. Findings/account records are never pruned.
Autovacuum reuses deleted space; it does not shrink allocated files.

If the database reaches its budget before 30 days, do not silently shorten history
or increase the freshness tolerance. Check backlog/bloat and measured growth,
then increase storage or explicitly reduce supported collection scope. The 30-day
window is a retention policy, not a claim that arbitrary market volume fits 6 GB.

## Release

1. Point the backend DNS name at the host. Allow inbound 80/443 only (plus your
   restricted administration access); do not publish Postgres/Redis ports.
2. Copy `deploy/production.env.example` to `deploy/production.env`, set a real
   domain and long URL-safe passwords, and `chmod 600` the file. Do not commit it.
3. Build/tag the image on CI or a development machine and transfer/push it to
   the host. The supplied Compose build configuration can be used on that builder.
   Pin tested image digests in your release process.
4. Start dependencies, stop existing writers, and apply migrations before startup:

```sh
docker compose --env-file deploy/production.env -f compose.production.yml up -d postgres redis
docker compose --env-file deploy/production.env -f compose.production.yml stop worker api
docker compose --env-file deploy/production.env -f compose.production.yml --profile release run --rm migrate
docker compose --env-file deploy/production.env -f compose.production.yml up -d api worker edge
```

The new retention-index migration requires writers stopped during initial index
creation. Do not run `prisma db push` in production.

5. Provision a dedicated account key (bootstrap keys are deliberately empty):

```sh
docker compose --env-file deploy/production.env -f compose.production.yml exec -e HOME=/tmp api \
  node dist/scripts/pilot-key.js create analyst 90
```

This prints the ID and key-file path, not the secret. Copy that file from the
container via a secure administrative channel, store it securely, then remove
the temporary container copy. Keys expire in 90 days; rotate/revoke with the same
tool. Set the dashboard's `API_ORIGIN` to the HTTPS backend URL.

6. Check `/health`, `/ready`, then authenticated
   `/v1/intelligence/BTC/status` and `/v1/assets/BTC/options-monitoring`.
   Health is not evidence that venues supplied usable prices. Run the existing
   read-only API acceptance command with the selected source/expiry.

Only the edge publishes ports. `/metrics` and `/system/*` are blocked at the edge;
administration/scraping uses the private network. `TRUST_PROXY` trusts only the
edge container's fixed address. The subnet must not conflict with existing host
networks; change both subnet and trusted address together if necessary.

## Backups and recovery

Schedule daily encrypted off-host Postgres backups, including findings, keys,
migrations and triggers. Stream `pg_dump -Fc` from the database container to your
backup destination instead of retaining dumps on the 10-GB host. Keep backup
credentials off the API container. Provider-specific backup scheduling requires
the chosen hosting/storage provider.

Run `pnpm test:restore` on a machine with Podman before release; it restores a
disposable database and checks original evidence/constraints. Also test restoring
your actual encrypted backup format off-host. Redis is not the canonical research
store; after Redis loss, workers restore schedules and rebuild caches, while
Postgres retains evidence. AOF improves queue recovery but does not replace backups.

Rollback by stopping the worker/API and deploying the previous compatible image;
do not reverse-delete retained findings or reset the database. The added indexes
are backward-compatible. A rollback cannot recover data deleted by the chosen
retention policy; that requires the off-host backup.

## Acceptance on the real host

Before opening access, observe at least one full collection cycle under the actual
CPU/memory limits. Require no OOM kills or stalled queue jobs, current observations
within policy, and successful compare/save/export. Track disk growth over multiple
days, queue age, retention failures, database connections and 503 rates. A sustained
backlog means the selected host cannot support the configured collection scope.

No cloud host, DNS, credentials or backup destination has been provisioned by this
change. Local tests cannot certify sustained 1-vCPU throughput or cloud reliability.

### Local verification

- Backend typecheck/lint/build, frontend typecheck, schema validation and production
  Compose configuration validation passed.
- 394 unit tests (full run plus the added backpressure regression) and 58 integration
  tests passed. Retention deletion was exercised only against the test database,
  including frozen-finding survival and late-arrival protection.
- The Linux ARM64 container built successfully with Podman; the isolated
  Postgres backup/restore drill passed.
- Under a **256-MiB / 0.25-vCPU API container limit**, six synthetic history
  requests (two concurrent, 241 cutoffs each), saving and exporting completed in
  1.388 seconds after startup. Peak cgroup memory was 108,830,720 bytes, no OOM.
- Under a **640-MiB / 0.5-vCPU worker limit**, a synthetic cycle across four venues
  and two expiries persisted eight fits in 629 ms. Peak memory was 71,811,072
  bytes, no OOM.

These are small synthetic smoke tests, not representative upstream latency or
30-day populated-database load benchmarks. The Postgres/Redis services used for
the smoke tests were local dependencies outside those container limits; this
does not prove the entire stack's sustained throughput on one CPU.
