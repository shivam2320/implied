# Implied

**Institutional market-implied probability data and intelligence.** Implied
transforms prediction-market and options-market prices into inspectable
**distributions, ranges, tails, repricing and market-structure measurements**,
delivered through an API and research dashboard.

The public product is descriptive: it does not publish entries, position
directions or trading recommendations.

Licensed distribution overlays for trading terminals are the next integration
direction. Implied supplies calculations, data, provenance and quality states;
Shape is the separate trading-terminal brand.

Start with the [capability baseline](docs/CAPABILITIES.md) for implementation and
verification boundaries, [product positioning](PRODUCT.md), and the
[development roadmap](docs/ROADMAP.md). The existing Trade workspace is prototype
work pending a product-boundary decision, not a shipped institutional offering.

---

## Table of contents

- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Project layout](#project-layout)
- [Quick start](#quick-start)
- [Data model](#data-model)
- [Analytics engine (the moat)](#analytics-engine-the-moat)
- [Public product contract](#public-product-contract)
- [REST API](#rest-api)
- [WebSocket streaming](#websocket-streaming)
- [Queues & scheduling](#queues--scheduling)
- [Security & reliability](#security--reliability)
- [Configuration](#configuration)
- [Scaling notes](#scaling-notes)

---

## Architecture

```
                         ┌──────────────────────────────────────────────┐
                         │                Polymarket                     │
                         │              (Gamma REST API)                 │
                         └───────────────────────┬──────────────────────┘
                                                 │  poll (cron via BullMQ)
                         ┌───────────────────────▼──────────────────────┐
   INGESTION LAYER       │  client → normalizer → categorizer → upsert    │
                         │  • parse titles into typed market structures   │
                         │  • write change-gated time-series snapshots    │
                         └───────────────────────┬──────────────────────┘
                                                 │ snapshots + spot ticks
                         ┌───────────────────────▼──────────────────────┐
   ANALYTICS ENGINE      │  expected price · volatility · sentiment ·     │
   (pure functions)      │  breakout · divergence · narratives            │
                         └───────────────────────┬──────────────────────┘
                                                 │ analytics bundles
                         ┌───────────────────────▼──────────────────────┐
   METRIC SURFACES       │  exact-settlement distributions · flow · skew  │
                         │  quality diagnostics · calibration history     │
                         └───────────────────────┬──────────────────────┘
                                                 │ events
   REALTIME BUS  ────────────────► Redis pub/sub ────────────────► WebSocket fanout
                                                 │
                         ┌───────────────────────▼──────────────────────┐
   API (Fastify)         │ REST /v1/* · OpenAPI /docs · WS /ws/stream     │
                         │ API-key auth · Redis rate-limit · backpressure │
                         └────────────────────────────────────────────────┘
```

The **API process** and the **worker process** are separate and scale
independently. They communicate only through Postgres (state) and Redis
(cache + pub/sub + BullMQ).

---

## Tech stack

| Concern        | Choice                                              |
| -------------- | --------------------------------------------------- |
| Runtime        | Node.js 24+ · TypeScript (ESM, strict)              |
| HTTP framework | Fastify 5 (low-latency, schema-first)               |
| Validation     | Zod + `fastify-type-provider-zod` (DTOs + OpenAPI)  |
| Database       | PostgreSQL + Prisma ORM                             |
| Cache / PubSub | Redis (ioredis)                                     |
| Queues / cron  | BullMQ (repeatable jobs)                            |
| Realtime       | `@fastify/websocket` + Redis pub/sub fanout         |
| Docs           | OpenAPI (`@fastify/swagger`) + Scalar UI at `/docs` |
| Logging        | pino (structured)                                   |

---

## Project layout

```
implied/
├── prisma/
│   ├── schema.prisma            # full data model
│   └── seed.ts                  # demo API key + warm data
├── scripts/
│   └── ingest-once.ts           # run the pipeline N times without a worker
├── src/
│   ├── config/                  # env validation (fail-fast)
│   ├── lib/                     # prisma, redis, cache, logger, errors, crypto
│   ├── types/domain.ts          # shared domain contracts
│   ├── ingestion/               # MARKET INGESTION LAYER
│   │   ├── polymarket.client.ts # Polymarket Gamma source (crypto tag, paginated)
│   │   ├── normalizer.ts        # raw → NormalizedMarket
│   │   ├── categorizer.ts       # title → {category, type, asset, structure}
│   │   └── ingestion.service.ts # upsert + change-gated snapshots + events
│   ├── analytics/               # ANALYTICS ENGINE (pure, testable)
│   │   ├── math.ts              # weighted stats, percentiles, robust rates
│   │   ├── expectedPrice.engine.ts
│   │   ├── volatility.engine.ts
│   │   ├── sentiment.engine.ts  # sentiment + breakout
│   │   ├── narrative.engine.ts
│   │   └── analytics.service.ts # loads data, runs engines, persists
│   ├── realtime/                # event bus + websocket gateway
│   ├── queue/                   # BullMQ queues, workers, scheduler, worker entry
│   ├── modules/                 # REST modules (repo → service → routes)
│   │   ├── markets/  assets/  narratives/  volatility/  insights/
│   ├── api/                     # shared schemas + system/health routes
│   ├── plugins/                 # auth, error handler
│   ├── app.ts                   # Fastify assembly
│   └── server.ts                # API entrypoint
├── docker-compose.yml           # postgres + redis + api + worker
└── Dockerfile
```

---

## Quick start

### 1. Dependencies (Postgres + Redis)

```bash
docker compose up -d postgres redis      # or: podman run ... postgres / redis
cp .env.example .env                      # defaults work for local
```

### 2. Install + schema + seed

```bash
pnpm install
pnpm prisma generate
pnpm prisma:deploy           # migration-managed schema
pnpm seed                    # provisions a demo API key + warms data
```

`pnpm seed` prints a one-time `imp_…` API key. For local dev you can also use the
bootstrap key from `.env` (`API_KEYS=dev-local-key:institutional`).

If an older database was created with `prisma db push`, `migrate deploy` reports
P3005 because it has no migration ledger. Do not erase it. First compare that
database to `prisma/schema.prisma`, then mark only the migrations whose schema is
already present with `pnpm exec prisma migrate resolve --applied <migration>`.
After the baseline is recorded, run `pnpm prisma:deploy`. New installations must
use migrations, not `db push`.

### 3. Run

```bash
# Terminal A — API (HTTP + WebSocket)
pnpm dev

# Terminal B — worker (ingestion + analytics on a schedule)
pnpm dev:worker
```

No worker? Run the whole pipeline once on demand:

```bash
pnpm ingest:once 8           # 8 ingestion cycles, then analytics
```

### 4. Explore

- OpenAPI docs / playground: <http://localhost:4000/docs>
- Health: `curl localhost:4000/health`

```bash
curl -H "x-api-key: dev-local-key" "localhost:4000/v1/assets/btc" | jq
curl -H "x-api-key: dev-local-key" "localhost:4000/v1/assets/btc/market-state" | jq
```

### Full stack in containers

```bash
docker compose up --build           # postgres + redis + api + worker
```

---

## Data model

Defined in [`prisma/schema.prisma`](prisma/schema.prisma):

- **Market** — normalized market + denormalized hot probability, typed
  `structure` JSON (range bounds / strike / direction), category & type enums.
- **MarketSnapshot** — change-gated time-series of probability/volume/liquidity
  (+ best bid/ask). The substrate for momentum, volatility and divergence.
- **AssetAnalytics** — one rolled-up row per `(asset, horizon)`: expected price,
  CI, volatility score/regime, sentiment, breakout, full distribution JSON.
- **ImpliedDistributionSnapshot** — reconstructible exact-settlement mixture,
  quantiles, quality diagnostics and methodology version.
- **Signal / SignalOutcome** — archived schema mappings retained only so existing
  database rows are not destructively dropped; no runtime producer, route,
  evaluator or realtime event uses them.
- **Narrative** — macro themes aggregated across many markets (aggregate
  probability, momentum, conviction, history).
- **PriceTick** — timestamped reference spot prices used for distribution anchors,
  realized evaluation, volatility context and spot co-movement.
- **ApiKey** — hashed keys, tiers, per-key rate limits.

---

## Analytics engine (the moat)

All engines are **pure functions** over an assembled `AssetMarketSet`, so they
are deterministic and unit-testable.

| Engine             | Input                              | Output                                                          |
| ------------------ | ---------------------------------- | --------------------------------------------------------------- |
| **Expected Price** | `PRICE_RANGE` + `HIT_PRICE` markets | implied distribution → weighted expected price, 10/90 CI, move % |
| **Volatility**     | distribution shape + up/down odds   | volatility score (0–1), regime (LOW…EXTREME), expected move %   |
| **Sentiment**      | directional/upside markets + series | score (−1…1), label, momentum, acceleration, conviction         |
| **Breakout**       | upside `HIT_PRICE` markets          | breakout probability (0–1), momentum-boosted                    |
| **Narrative**      | event/macro markets, keyworded      | aggregate prob, momentum, conviction per theme                  |

**Expected price** reconstructs a histogram from range markets (closing
open-ended bounds with a typical-width heuristic) and/or differences a
`HIT_PRICE` survival function, then takes a volume/probability-weighted mean and
interpolated percentiles. **Momentum** uses an OLS slope per hour with a floored
time-span denominator (`ratePerHour`) so collapsed/replayed timestamps can't blow
up the rate.

---

## Public product contract

The public API and dashboard expose observed, derived, fitted and experimental
measurements—not trade entries, position directions or recommendations. Users
can combine the raw and featured metrics according to their own methodology.
Archived signal tables may remain in an existing database to preserve historical
rows, but the application contains no signal route, producer, evaluator or
realtime event.

---

## REST API

Base path `/v1`. All routes require `x-api-key` (or `Authorization: Bearer`).

| Method | Path                       | Description                                              |
| ------ | -------------------------- | -------------------------------------------------------- |
| GET    | `/markets`                 | List markets — filter by asset/category/type/status/search |
| GET    | `/markets/categories`      | Market counts by category                                |
| GET    | `/markets/:id`             | Market detail + snapshots + momentum                     |
| GET    | `/assets`                  | All assets with current analytics                        |
| GET    | `/assets/:asset`           | Expected price, volatility, sentiment, breakout, curve   |
| GET    | `/assets/:asset/market-state` | Canonical exact-settlement market-state measurements  |
| GET    | `/assets/:asset/distribution` | Reconstructible fitted terminal-price distribution    |
| GET    | `/assets/:asset/dashboard` | Atomic exact-settlement dashboard contract, including immutable fit-input provenance and timestamped current raw-chain quotes |
| GET    | `/assets/:asset/options-distributions` | Latest options distributions by source and exact expiry |
| GET    | `/assets/:asset/options-collection` | Persisted source/expiry collection outcomes and fit rejection reasons |
| GET    | `/assets/:asset/options-monitoring` | Freshness, collection outcome counts and shared queue telemetry |
| GET    | `/intelligence/BTC/series`, `/status` | Historical-series discovery and current source readiness |
| GET    | `/intelligence/BTC/distributions`, `/intelligence/BTC/distributions/:id` | Point-in-time history and immutable snapshot retrieval |
| GET    | `/intelligence/BTC/distributions/:id/probability`, `/intelligence/BTC/comparison` | Terminal probabilities and compatibility-gated cross-source comparison |
| GET    | `/intelligence/BTC/brief` | Options research brief with historical changes |
| GET/POST/DELETE | `/pilot/monitors`, `/pilot/monitors/:id`, `/pilot/monitors/:id/reset` | Private saved BTC questions: list/create, delete, and reset |
| GET    | `/cross-asset/market-states` | Market states aligned by exact settlement, analytics cycle and model version; missing assets remain unavailable |
| GET    | `/assets/:asset/term-structure` | Exact-settlement term structure                       |
| GET    | `/assets/:asset/featured-metrics` | Featured measurements; recommendation is always null |
| GET    | `/assets/:asset/model-health` | Statistical calibration gates for PIT, coverage, centering and tails |
| GET    | `/assets/:asset/level-health` | Exact Poisson-binomial gates for declared level probabilities |
| GET    | `/model/debias-health`         | Leakage-safe debias calibration + rolling OOS check    |
| GET    | `/model/classification-audit`  | Classification, extraction and rejection audit         |
| GET    | `/model/production-health`     | Freshness, availability and realized-price lag          |
| GET    | `/narratives`              | Active narratives with momentum & conviction             |
| GET    | `/volatility`              | Volatility expectations across assets (filter by regime) |
| GET    | `/volatility/:asset`       | Volatility expectation for one asset                     |

Operational (unversioned): `GET /health`, `GET /ready`, `POST /system/ingest`,
`POST /system/recompute`.

Canonical distribution routes accept `series_id=BTC:<expiry_epoch_ms>` or an
ISO-8601 `expires_at`. Distribution, market state, tail surface, history and the
fitted feature surface then refer to that same settlement. `term-structure` is
the explicit cross-expiry exception.

Dashboard contract `exact-settlement-dashboard@3` keeps two quote states explicit:
`raw_markets[].executable_quote` is the latest persisted CLOB book and carries its
own observation time, while `raw_markets[].selected_fit_input` is the immutable
native quote, fitter transformation, debiased probability and weight used by the
selected distribution snapshot. The distribution provenance also records its
spot source/time, model family/version and complete input-constraint set. Current
quotes are never silently relabelled as historical fit inputs.

Holder snapshots likewise distinguish the upstream `captured_at` from the local
`synced_at`. Derived holder-cohort measurements require source age within
`HOLDERS_MAX_DATA_AGE_MS`; stale observations remain visible with a reason code
for audit. Failed refreshes retain the last good snapshot and use
`HOLDERS_ERROR_RETRY_MS` backoff instead of monopolizing every refresh batch.

Cross-asset distribution comparisons use contract
`cross-asset-exact-alignment@1`. The selected asset and exact series define the
anchor. A peer is included only when its quality-gated fit has the identical
settlement timestamp, worker-cycle timestamp and model version. The API reports
coverage and per-asset reason codes; it never substitutes a nearby maturity or
an earlier fit. Spot co-movement remains a separate observed-price domain.

The dashboard navigation is organized by measurement ownership: market
structure, market activity, market context, and quality. Asset, exact
settlement, fit observation time, model version and fit availability remain in
the persistent context bar. Nearby maturities are not substituted when moving
between pages. Holder views and cross-asset views each have one canonical page.
Asset, page and explicit series are encoded in the URL so a dashboard context can be
reloaded or shared without putting API credentials in the URL.

The existing `/dashboard` includes BTC/Deribit aligned density, interval
probabilities, quantile levels and explicit freshness states on its shared candle
chart. Probability explorer reuses the selected settlement/model/observation;
the Trade chart reuses its selected snapshot and target controls.
See [setup and versioned overlay contract](docs/terminal-reference.md).

Model-health contract decisions use independent exact settlements, not every
minute-by-minute refit. Distribution gates report 99% Wilson intervals and
exact binomial tests; the ten-bin PIT diagnostic uses Pearson's uniformity test
only after 50 independent outcomes. Tail symmetry is tested conditional on
observed tail events. Level calibration keeps one frozen declaration per exact
settlement/event/tier and compares heterogeneous declared probabilities with an
exact Poisson-binomial test. A gate fails only when the deviation clears both a
published practical-effect threshold and `p <= 0.01`; material but unresolved
estimates are warnings, and smaller samples remain explicitly insufficient.
Passing means no material miscalibration was detected under the stated gate—it
is not proof of calibration. Serial dependence is disclosed as unadjusted, and
direction-label match is diagnostic only and excluded from the overall gate.

**Example — `GET /v1/assets/btc`:**

```json
{
  "data": {
    "asset": "BTC",
    "expected_price_30d": 123212,
    "confidence_interval": { "low": 95000, "high": 138651 },
    "expected_move_pct": 13.95,
    "volatility": { "score": 0.599, "regime": "elevated", "expected_move_pct": 13.95 },
    "sentiment": { "label": "strongly bullish", "score": 0.759, "momentum": 0.092, "conviction": 0.859 },
    "breakout_probability": 0.343,
    "probability_distribution": { "method": "mixture", "points": [ { "price": 105000, "probability": 0.246, "cumulative": 0.38 } ] }
  }
}
```

Errors are a stable envelope: `{ "error": { "code", "message", "details?" } }`.

---

## WebSocket streaming

Connect to `ws://localhost:4000/ws/stream`. Connections start with no event
subscription; send an explicit replacement subscription scoped to the assets
and descriptive channels you need. The stream is an invalidation/event-tape
surface—not a second metric API. Refetch the authenticated canonical HTTP
endpoint after `measurements.updated`.

```jsonc
// → client
{ "action": "subscribe", "channels": ["measurements.updated", "market.updated", "volatility.changed"], "assets": ["BTC", "ETH"] }
// ← server (envelope)
{ "version": 1, "id": "...", "event": "volatility.changed", "data": { "asset": "BTC", "from": "LOW", "to": "NORMAL" }, "ts": "..." }
```

Public descriptive events: `measurements.updated`, `market.updated`,
`volatility.changed`, `distribution.shifted`, `surprise.detected`,
`narrative.shifted` and `regime.changed`. The protocol has no recommendation or
trade-candidate channel. Event ids support client-side duplicate suppression; fanout
is backed by Redis pub/sub, so events published by the **worker** process reach
clients connected to any **API** process. The gateway sends a ping every 30
seconds and terminates peers that miss a complete heartbeat interval.

---

## Queues & scheduling

BullMQ repeatable jobs replace OS cron and survive restarts (the schedule lives
in Redis):

- `implied-ingestion` → poll markets every `INGESTION_POLL_INTERVAL_MS`
- `implied-analytics` → recompute analytics + descriptive metric surfaces every
  `ANALYTICS_INTERVAL_MS`
- `implied-options` → collect and fit options independently every `OPTIONS_INTERVAL_MS`
  (default 60 seconds), with a separate startup enqueue

Workers use `concurrency: 1`; the options queue also enforces global concurrency
of one across replicas. Its stable scheduler identity updates cadence without
adding duplicate schedules. `OPTIONS_ENABLED=false` removes that schedule on
restart, skips startup enqueue, and makes previously queued cycles no-ops.
Unexpected cycle errors use three attempts with exponential backoff; isolated
venue failures retain the last good data and are retried on the next cycle.
Collection outcomes are persisted alongside successful fits. Persistence failures
process the remaining venues before failing the job for retry; an accepted audit
entry and its snapshot commit in the same transaction.
All workers still share the worker process and event loop; this separates job
dependencies, not process or CPU resources.

On rollout, stop all older worker processes before starting the new worker:
older binaries still collect options inside analytics and do not obey the new
queue's concurrency limit. Drain active jobs during shutdown; do not run mixed
old/new worker versions when single-flight collection is required.

Ingestion writes a snapshot only when probability/volume move beyond a threshold
(dedup), keeping the time-series dense with information and sparse with noise.

---

## Security & reliability

- **Auth** — API keys via `x-api-key`/Bearer; bootstrap keys from env or hashed
  `ApiKey` rows (SHA-256, constant-time compare). Per-key tiers & limits.
- **Rate limiting** — `@fastify/rate-limit` backed by Redis, keyed per API key.
- **Backpressure** — `@fastify/under-pressure` sheds load with 503 when the event
  loop / heap saturate.
- **Validation** — every request validated by Zod; failures return typed 400s.
- **Hardening** — Helmet, CORS, payload caps, request IDs, structured logs.
- **Graceful shutdown** — `close-with-grace` drains HTTP, queues, DB and Redis.
- **Resilience** — cache reads/writes degrade gracefully; upstream failures are
  typed `UpstreamError`s.

### Release verification

```bash
pnpm test              # analytics, source contracts and dashboard unit tests
pnpm test:integration  # intelligence, pilot, brief, options worker/collection and API suites
pnpm test:restore      # isolated synthetic PostgreSQL backup/restore drill (requires Podman)
pnpm acceptance:api    # read-only probe; requires explicit IMPLIED_ACCEPTANCE_URL and IMPLIED_ACCEPTANCE_KEY
pnpm verify            # unit/integration tests, types, lint, builds, Prisma and diff checks
```

`pnpm test:integration` and `pnpm verify` require an explicitly provisioned,
migration-managed **isolated test database and Redis**, not the normal `.env`
services. Set `IMPLIED_INTEGRATION_TEST=1`, a localhost `DATABASE_URL` whose database
name ends in `_test`, a localhost test `REDIS_URL`, `NODE_ENV=test`,
`AUTH_DISABLED=false`, `API_KEYS=dev-local-key:institutional` and
`RELEASE_API_KEY=dev-local-key`. Generate Prisma and apply migrations to that test
database before running. The suites run sequentially to avoid shared-database
fixture interference. CI provisions PostgreSQL 16 and Redis 8 and runs this same
integration command.

`pnpm test:api` remains available separately for the atomic dashboard contract.
Hosted acceptance is a separate release gate: schema readiness, authenticated
access, fresh source data, recovery and the pilot workflow must be checked on the
intended deployment. Local test results do not establish hosted readiness.

---

## Configuration

All env is validated at boot (see [`src/config`](src/config/index.ts)).

| Variable                     | Default                  | Notes                                  |
| ---------------------------- | ------------------------ | -------------------------------------- |
| `PORT`                       | `4000`                   | API port                               |
| `DATABASE_URL`               | —                        | PostgreSQL connection string           |
| `REDIS_URL`                  | `redis://localhost:6379` | cache + pub/sub + BullMQ               |
| `INGESTION_POLL_INTERVAL_MS` | `30000`                  | market poll cadence                    |
| `ANALYTICS_INTERVAL_MS`      | `60000`                  | analytics cadence                      |
| `OPTIONS_INTERVAL_MS`        | `60000`                  | independent options collection cadence |
| `API_KEYS`                   | `dev-local-key:…`        | bootstrap keys `key:tier,…`            |
| `AUTH_DISABLED`              | `false`                  | bypass auth for local hacking          |
| `RATE_LIMIT_MAX`             | `300`                    | requests per window                    |

Ingestion always pulls from the live Polymarket Gamma API (crypto markets only,
paginated by volume + near-dated/imminent passes).

---

## Scaling notes

- **Stateless API** — run N API replicas behind a load balancer; Redis-backed
  rate limiting and pub/sub fanout are shared.
- **Independent workers** — run N worker replicas; BullMQ distributes jobs and
  dedupes the repeatable schedule.
- **Hot reads** — list/detail/analytics endpoints are Redis read-through cached
  (short TTL) and invalidated on ingestion/analytics writes.
- **Time-series** — snapshots are indexed by `(marketId, capturedAt)`; partition
  or roll up to a TSDB (Timescale) as volume grows.
- **Upstream** — add more venues by implementing the `MarketSource` interface
  alongside the Polymarket source; the normalizer/categorizer are source-agnostic.
```
