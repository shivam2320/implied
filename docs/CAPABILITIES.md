# Implied capability baseline

Updated 25 December 2026 against the local working tree, including pre-existing
staged, modified and untracked files. This is the authoritative implementation
inventory for the [roadmap](ROADMAP.md), not a claim that the inspected tree is
committed or deployed.

## Evidence levels

- **Implemented:** inspected source wiring exists; not proof of live coverage.
- **Locally verified:** a named check passed on a recorded date and environment.
- **Hosted verified:** acceptance on the intended host with recorded release identity.
- **Prototype / planned:** outside the current institutional product contract or
  not yet implemented.

No hosted verification, paying customer, terminal partner, statistical edge or
redistribution-rights determination is established by this baseline.

## Architecture and ownership

Node.js 24+, TypeScript, Fastify, PostgreSQL/Prisma, Redis/BullMQ and a Next.js
dashboard. API and worker are separate processes. Workers collect and persist;
the API serves measurements. Historical observations, input provenance, exact
settlements and model identities are central product assets.

Implied supplies intelligence/data. Shape is the separate trading-terminal brand.
Existing trading prototype work is preserved; moving it is a deferred decision.

## Capability matrix

| Capability | Implementation evidence | Current boundary |
| --- | --- | --- |
| Polymarket collection and analytics | `src/ingestion/`, `src/analytics/`, `src/modules/insights/` | Terminal calculations require eligible contracts; path-dependent fits are withheld |
| Options fitting | `src/options/distribution.ts` | Positive lognormal basis; unit mass and forward constraint; quote/fit gates; risk-neutral measure |
| Options snapshots | `src/options/options.service.ts`, `validation.ts`, `prisma/schema.prisma` | Successful fits persisted; latest API and history share snapshot validation/quality rules |
| Collection diagnostics | `src/options/collection.ts`, `OptionsCollectionAttempt` | Durable source/expiry outcomes, rejection counts and atomic snapshot/acceptance writes |
| Options reference-price provenance | `src/options/referencePrice.ts`, venue adapters | Frozen source/field/ticker identity and timestamp basis; receipt-only and missing history explicitly unverified |
| Options operational telemetry | `src/options/monitoring.ts`, options worker | Shared freshness states, hourly outcomes, collection recency, queue backlog/age and job timing logs |
| Historical BTC intelligence | `src/intelligence/service.ts`, `distributions.ts`, `validation.ts` | Explicit source/model/expiry and observation/recording cutoffs; BTC-only |
| Snapshot integrity | `prisma/migrations/20261209010000_intelligence_integrity/migration.sql` | Recorded-row updates blocked; legacy unknown recording times excluded from point-in-time reads |
| Distribution/repricing research | `dashboard/components/IntelligenceWorkspace.tsx`, `DistributionCurve.tsx`, `ProbabilityChanges.tsx` | Historical comparison requires compatible identity and quality |
| Saved research questions | `src/intelligence/monitors.ts`, `dashboard/components/PilotBoard.tsx` | Up to 20 per owner key; fixed contract/model; in-page checks, not background delivery |
| Research brief | `src/intelligence/brief.ts`, `dashboard/components/OptionsBrief.tsx` | Descriptive options metrics and historical changes |
| Research comparison workspace | `dashboard/components/ResearchDesk.tsx`, `src/intelligence/research.*` | Two UTC cutoffs, shared reporting eligibility, matched spot/IV context, private frozen findings and note/CSV/JSON exports; saved questions deferred |
| Repricing intelligence overview | `src/intelligence/overview.ts`, `dashboard/components/research/MarketIntelligence.tsx` | Selected BTC options venue/settlement; matched density overlay, central 1σ/2σ/3σ-equivalent ranges, four fixed-level movers, explicit historical alternatives, provenance and exact-cutoff handoff |
| Historical & cross-market research | `src/intelligence/exploration.*`, `dashboard/components/research/ResearchExploration.tsx` | Fixed-outcome sampled history, strict same-settlement cross-venue overlays, daily tenor-matched IV/skew percentiles, researcher-timestamped event studies and evidence exports; no automatic event feed or newly certified live settlement equivalence |
| Prediction-market workspace | `dashboard/components/research/PredictionMarkets.tsx`, `src/ingestion/polymarket.client.ts` | Polymarket exact-settlement distribution and price/range probes; explicit daily BTC terminal-ladder discovery complements volume-ranked ingestion; canonical fits exclude touch/dip contracts |
| Prediction-market research | `src/intelligence/predictionResearch.ts`, `dashboard/components/research/PredictionResearch.tsx` | Fixed-contract-set history, exact-cutoff repricing, user-timestamped events, quote/rule inspection and shared frozen Findings with CSV/Markdown/JSON exports; no inferred cross-venue equivalence |
| Same-day options visibility | `src/intelligence/brief.ts`, `dashboard/components/research/MarketIntelligence.tsx` | Defaults to nearest unexpired settlement, labels today in UTC and includes rejected collection identities with reasons; no invented curves for insufficient quotes |
| Access controls | `src/plugins/auth.ts`, `entitlements.ts`, `src/app.ts` | Expiring/revocable keys and rate limits; partner-specific packaging remains future work |
| Operational surfaces | `src/api/system.routes.ts`, `src/intelligence/service.ts`, `monitoring/` | Process/dependency health differs from usable data readiness; hosted operation unverified |
| Candle chart / density overlay | `dashboard/components/TradingViewPriceChart.tsx`, `dashboard/components/ChartDensity.tsx` | Shared dashboard chart with selected BTC/Deribit snapshot density, versioned contract, linear/log scales and interval probabilities |
| Trading prototype | `TradeWorkspace.tsx`, `DeriveTrade.tsx`, `ParadexTrade.tsx`, `dashboard/lib/*Execution.ts` | Existing work; not the institutional product commitment or evidence of verified execution |
| Terminal distribution contract / SDK | `src/intelligence/overlay.ts`, `docs/terminal-reference.md` | Local versioned contract implemented; SDK and external partner acceptance deferred to demand |

## Source and asset coverage

| Source | Adapter scope | Notes |
| --- | --- | --- |
| Polymarket | Categorized configured assets | Prediction-market-implied measure; historical settlement identity currently unverified |
| Deribit | Configured BTC/ETH | Inverse option premiums normalized to USD; exchange forward |
| Delta India / Global | Configured BTC/ETH, one configured venue | Distinct source identities; forward inferred from put-call parity |
| Derive | BTC only | BTC-USD 30-minute TWAP / USDC; excludes final settlement window |
| Paradex | BTC only | Dated options; oracle 30-minute TWAP / USDC; excludes final settlement window |

Coverage here means adapter scope, not current liquidity, accepted fits, venue
availability or redistribution permission. Historical intelligence routes remain
BTC-only even where the latest options endpoint accepts ETH.

## Active API and dashboard inventory

Routes are assembled in `src/app.ts`; generated OpenAPI is the exact route/schema
reference. The principal product families are:

| Surface | Routes (under `/v1` unless specified) |
| --- | --- |
| Prediction-market research | `/markets`, `/assets`, `/assets/:asset/dashboard`, `/assets/:asset/distribution`, `/assets/:asset/market-state`, `/assets/:asset/term-structure`; related insights, holder, narrative and volatility routes |
| Latest options | `/assets/:asset/options-distributions` |
| Collection audit | `/assets/:asset/options-collection`; source/exact-expiry/scope filters and bounded recent results |
| BTC historical intelligence | `/intelligence/BTC/series`, `/status`, `/distributions`, `/distributions/:id`, `/distributions/:id/probability`, `/comparison` (all relative to `/intelligence/BTC`) |
| Research brief | `/intelligence/BTC/brief` |
| Research findings and exploration | `/intelligence/BTC/research/overview`, `/comparisons`, `/history`, `/cross-venue`, `/percentiles`, `/events`, `/findings`, `/findings/:id`, `/findings/:id/export` |
| Saved questions | `GET/POST /pilot/monitors`, `DELETE /pilot/monitors/:id`, `POST /pilot/monitors/:id/reset` |
| Trading prototype | `/intelligence/BTC/candles`, `/intelligence/BTC/trade`; separate Next.js proxy handlers under `dashboard/app/api/` |
| Operations | Unversioned `/health`, `/ready`, `/metrics`, `/docs`, `/system/ingest`, `/system/recompute`; model-health and production-health insights |
| Realtime | Unversioned `/ws/stream`; existing measurement channels, not a partner distribution delivery guarantee |

Landing: `/`. Application: `/dashboard`, default probability-intelligence
workspace, prediction-market research, options exploration, and an existing Trade
prototype. Labs are hidden from navigation, not necessarily inaccessible.

## Priority gaps

1. Options collection now has an independent queue/schedule with global concurrency
   one; it no longer follows `runAllAnalytics()`. The worker process/event loop is
   still shared. Hosted collection/recovery acceptance remains phase 2 work.
2. Latest and historical options reads now share validation/quality rules; latest
   surfaces withhold invalid/unusable fits and explicitly report rejection reasons.
3. The worker persists source, returned-expiry and known omitted-expiry outcomes.
   Unsupported/malformed metadata and individual quotes dropped within returned
   chains are not a complete contract/quote-level audit.
4. New options payloads preserve reference-price provenance; old metadata remains
   unknown and Deribit exposes receipt time rather than an invented observation
   time. The local overlay contract explicitly declares density per USD/BTC.
5. The existing dashboard provides a price-axis-aligned reference overlay; external partner
   integration acceptance remains outstanding. See [terminal reference](terminal-reference.md).
6. Partner integration, measured service commitments and hosted backup/restore
   acceptance remain unverified. Synthetic isolated restoration is tested locally.

## Local release verification

`pnpm test:integration` runs intelligence, pilot, brief, options worker, options
collection and assembled API suites sequentially. The database-writing suites require
`IMPLIED_INTEGRATION_TEST=1`, an explicit localhost database ending in `_test`, and
an explicit localhost test Redis. Use `NODE_ENV=test`, `AUTH_DISABLED=false`,
`API_KEYS=dev-local-key:institutional` and `RELEASE_API_KEY=dev-local-key` for the
aggregate command. Generate Prisma and deploy migrations to the isolated database.

`pnpm verify` includes these suites plus unit tests, typecheck, lint, both builds,
Prisma validation and `git diff --check`. When a dashboard dev server is running,
set `IMPLIED_NEXT_DIST_DIR=.next-verification` to avoid overwriting its build cache.
CI provisions PostgreSQL 16 and Redis 8.

### Phase 1 verification — 19 December 2026

Local working tree, Node.js 24.7.0 and pnpm 10.15.1; isolated disposable
PostgreSQL 16 and Redis 8 containers with loopback-only ports:

| Check | Result |
| --- | --- |
| `pnpm test` | 342 passed, zero failures/skips |
| `pnpm test:integration` | 19 passed: 8 intelligence, 2 pilot, 3 brief, 6 assembled API |
| Fresh test database migration deployment | All 19 migrations applied |
| `pnpm typecheck`, `pnpm lint`, `pnpm build` | Passed |
| `IMPLIED_NEXT_DIST_DIR=.next-verification pnpm --dir dashboard build` | Passed |
| `pnpm exec prisma validate`, `git diff --check` | Passed |

The constituent release checks ran successfully; `pnpm verify` was not redundantly
rerun. Expected immutability rejections appeared in integration-test logs.
Existing Prisma/Fastify deprecation and Next.js workspace/ESLint warnings remain.
No live source ingestion, browser acceptance, container-image build, dependency
audit, backup restoration or hosted deployment was performed in this phase.
These local results do not establish market-data availability or production readiness.

## Release-scope boundary

At the start of phase 1, the working tree contained substantial existing implementation changes.
In particular, the application imported untracked pilot, brief, trading and venue
modules; its Prisma schema depended on the untracked pilot migration. A checkout of
only the baseline/documentation changes is not a complete application release.

Preserve and review those changes separately. CI now exercises the existing pilot
and brief tests, so their files and runtime dependencies must accompany any release
that includes these registered routes. No broad staging, code relocation, database
migration of existing services or deployment is part of phase 1.

The phase 2 scheduling work started from a clean working tree. The earlier
release-scope warning describes the phase 1 starting point, not uncommitted files
remaining at the start of phase 2.

## Phase 2A — Independent options collection

Implemented in `src/queue/workers/options.worker.ts`, `scheduler.ts` and
`worker.entry.ts`: a separate `implied-options` queue with configurable
`OPTIONS_INTERVAL_MS`, global concurrency one across replicas, stable scheduler
identity, disabled-source handling, startup enqueue and graceful worker draining.
Prediction-market analytics no longer invoke options collection.

Local verification on 19 December 2026, using isolated PostgreSQL 16 / Redis 8:

- 342 unit tests and 26 integration tests passed.
- The 7 new worker integration tests exercise schedule deduplication/cadence
  replacement/removal, startup retry defaults, prediction-worker failure
  isolation, global serialization across two workers, unexpected-error retry,
  restart pickup, disabled collection and active-cycle shutdown.
- Backend typecheck, lint, build and whitespace checks passed.
- Venue calls were stubbed for worker tests; live feed/hosted recovery and
  cross-process termination acceptance remain pending.

Rollout requires stopping old workers before starting this version: old analytics
workers do not participate in the new options queue's global concurrency limit.
All three consumers still share a process/event loop. Per-venue errors remain
isolated and retried on subsequent cycles; persisted failure reasons and unified
quality handling are the next phase 2 work items.

## Phase 2B — Collection evidence and shared quality validation

Completed locally on 19 December 2026:

- `OptionsCollectionAttempt` records source and returned-expiry outcomes, timestamps,
  fit/quote rejection reasons and diagnostics without overwriting successful snapshots.
- Snapshot and acceptance writes share a transaction; persistence failures roll back,
  record failure evidence when possible, process remaining venues and fail the job for retry.
- `/v1/assets/:asset/options-collection` exposes a bounded authenticated audit with
  exact-expiry/source/scope filters and retryable storage errors.
- Latest surfaces and historical intelligence share `src/options/validation.ts`;
  latest invalid/unusable fits are withheld per series without fallback to older fits.
- Latest surfaces include snapshot IDs, recording times and quality flags; PDF/CDF
  plotting points and quantiles come from validated stored parameters.
- Fitter admission now excludes quotes newer than the chain observation, matching
  historical validation instead of allowing the former five-second future tolerance.

Verification: 346 unit tests and 33 integration tests passed, including 7 new
collection integration tests for persistence, per-expiry recovery, atomic rollback,
venue storage isolation, matching latest/history rejection, access controls and
audit-storage failure. Typecheck, lint, backend/dashboard builds, Prisma validation
and whitespace checks passed. All 20 migrations applied to isolated PostgreSQL 16;
schema comparison reported no drift. Redis 8 supported the integration suites.

Before deploying API/worker, generate Prisma and apply
`20261219000000_options_collection_attempts` through `pnpm prisma:deploy` on the
intended database; `/ready` now checks `options_collection_schema`. The migration
is additive; rollback may leave the audit table intact. No existing service data,
hosted deployment or live collection was changed by this verification.

At the end of phase 2B, reference-price provenance, adapter-level omitted-expiry diagnostics, storage
retention planning, monitoring/restore exercises and hosted acceptance remain
phase 2 work.

## Phase 2C — Reference-price provenance

Completed locally on 19 December 2026:

- Deribit, Delta, Derive and Paradex adapters retain the origin and timestamps of
  the exact value used as `spot`; later chain assembly or other ticker updates
  cannot refresh that value's timestamp.
- Fits persist `spot_reference` in the existing JSON payload; latest/historical
  distributions and probability responses expose it with OpenAPI schemas.
- Shared validation rejects malformed, inconsistent, future and stale-at-fit
  references. Later historical cutoffs flag aging without changing the saved fit.
- Deribit remains receipt-only because its index response has no observation
  timestamp; other venue timestamps identify provider snapshots, not index ticks.
- Missing historical metadata stays null and explicitly unverified; no backfill,
  schema migration or current-price substitution.

Verification: 353 unit tests and 35 integration tests passed on isolated
PostgreSQL 16 / Redis 8, plus backend typecheck/lint/build, dashboard build and
whitespace checks. New coverage includes independent Deribit receipt timing,
venue provenance, stale/future/mismatched-reference rejection, point-in-time
freshness, JSON persistence/API serialization and unchanged legacy payloads.
Existing 20 migrations applied successfully to the disposable test database.
No live venue collection or hosted release was performed.

At the end of phase 2C, next steps were adapter-level omitted-expiry diagnostics, operational monitoring,
retention/restore planning and hosted acceptance.

## Phase 2D — Adapter omission diagnostics

Completed locally on 19 December 2026:

- Supported expiries omitted by Deribit, Delta, Derive and Paradex now produce
  grouped audit evidence keyed by exact expiry and settlement reference.
- Settlement-window exclusions, missing/filtered books and Derive per-expiry
  request failures are distinguished without inventing observation timestamps.
- Healthy chains continue to fit; omitted-expiry evidence survives a rejected
  Derive request and participates in existing transactional collection writes.
- Source summaries count omissions and distinguish partial collection from
  empty results; the existing authenticated audit endpoint exposes the evidence.
- Whole-feed failures remain source-level; unsupported/unparseable metadata
  does not establish an expiry. No migration or historical backfill is required.

Verification: 357 unit tests and 36 integration tests passed with isolated
PostgreSQL 16 / Redis 8, plus typecheck, lint, backend build and whitespace checks.
Coverage includes cached metadata, settlement identity separation, grouped empty
books, healthy-expiry isolation, all-expiry failure evidence and audit API storage.
All 20 existing migrations applied to the disposable database.

At the end of phase 2D, operational monitoring, retention/restore planning and
hosted acceptance remained.

## Phase 2E — Operational telemetry

Completed locally on 19 December 2026:

- Authenticated `/v1/assets/:asset/options-monitoring` combines shared latest-data
  quality states, source collection recency and one-hour persisted outcome counts.
- Reports disabled/unsupported/unknown/overdue collection explicitly; recent
  failures cannot masquerade as successful collection.
- Shared options queue counts, pause state, waiting age and active elapsed time
  complement structured worker start/finish timing logs.
- Dependency failures return retryable 503 errors; existing Prometheus HTTP
  metrics record these failures. No new high-cardinality metric labels.
- [Operator runbook](options-monitoring.md) documents signal semantics, initial
  detection thresholds, HTTP error queries and recovery checks.

Verification: 357 unit tests and 39 integration tests passed with disposable
PostgreSQL 16 / Redis 8. Typecheck, lint, backend build and whitespace checks passed.
New integration coverage includes fresh/stale/rejected data, overdue and unknown
collection, configuration/asset exclusions, real backlog and pause state, storage
and Redis failures, authentication and HTTP error metrics. Existing worker
restart/retry, outage isolation and graceful-drain tests also passed.

No migration is required. Hosted scrape/export and notification wiring, measured
service targets, retention/restore exercises and hosted acceptance remained at
the end of phase 2E.

## Phase 2F — Isolated backup/restore and retention planning

Completed locally on 19 December 2026:

- `pnpm test:restore` creates its own PostgreSQL 16 container and isolated source/
  restore databases, applies all migrations, dumps synthetic data and restores
  into an empty destination. It never accepts or uses an existing database URL.
- Verifies exact snapshot/audit preservation, migration checksums, fixed-cutoff
  probability reproduction and legacy null recording times.
- Exercises restored immutability/backfill triggers, unique snapshot identity,
  audit-status constraints and new recording-time defaults.
- Writes a gitignored evidence report and removes disposable database resources.
- [Retention/recovery runbook](backup-retention.md) preserves existing history,
  supplies read-only storage inventory and defines hosted restore acceptance.

Verification: the drill passed on PostgreSQL 16.14 with all 20 migrations, two
options snapshots and two audit records. Measured synthetic dump/restore time:
256 ms / 1,310 ms (not production RPO/RTO). Typecheck, targeted script lint,
backend build and whitespace checks passed.

No migration or pruning policy was deployed. Hosted backups/PITR, production
data/roles, customer-facing recovery, approved retention periods, actual RPO/RTO
and hosted alerting remain deployment acceptance work.

## Phase 2G — Read-only API acceptance tooling

Completed locally on 19 December 2026:

- `pnpm acceptance:api` checks an explicitly supplied API origin/key using only
  GET requests, without deploying or changing worker/database state.
- Validates authentication, readiness, fresh snapshot identity, exact-series
  history and fixed-cutoff probability reproduction/complement/reconciliation.
- Checks collection evidence, monitoring and invalid-query handling; records
  HTTP status/timing, pinned identity and quality flags in a sanitized report.
- Rejects redirects, non-loopback plaintext HTTP and malformed origin settings.
- [Acceptance guide](api-acceptance.md) separates automated checks from the
  remaining operator-owned hosted recovery, alerts and service-target gates.

Verification: 361 unit tests and the 14-test collection integration suite passed
using isolated PostgreSQL 16 / Redis 8. The probe passed against the assembled
authenticated API and detected a corrupted probability response. Typecheck,
targeted script lint, backend build and whitespace checks passed.

No hosted endpoint was probed and no deployment was performed. Hosted Phase 2
acceptance remains incomplete until actual deployment evidence is collected.
