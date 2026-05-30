# Implied

**Real-time crypto prediction-market intelligence engine.** Implied ingests
prediction markets from Polymarket and transforms raw probabilities into
**implied prices, volatility expectations, sentiment, probability distributions,
narratives and trading signals** — exposed through an API-first, low-latency,
event-driven backend.

This is infrastructure, not a dashboard: think Bloomberg/Kaiko/Amberdata-style
quant tooling for prediction-market data.

---

## Table of contents

- [Architecture](#architecture)
- [Tech stack](#tech-stack)
- [Project layout](#project-layout)
- [Quick start](#quick-start)
- [Data model](#data-model)
- [Analytics engine (the moat)](#analytics-engine-the-moat)
- [Signal generation](#signal-generation)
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
                         │        (Gamma REST  ·  mock generator)        │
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
   SIGNAL GENERATOR      │  divergence / breakout / narrative signals     │
                         │  de-duped + TTL'd, persisted to Postgres       │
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
| Runtime        | Node.js 20+ · TypeScript (ESM, strict)              |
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
│   │   ├── polymarket.client.ts # real (Gamma) + mock source
│   │   ├── normalizer.ts        # raw → NormalizedMarket
│   │   ├── categorizer.ts       # title → {category, type, asset, structure}
│   │   ├── ingestion.service.ts # upsert + change-gated snapshots + events
│   │   └── mock/mockData.ts     # deterministic synthetic markets + spot
│   ├── analytics/               # ANALYTICS ENGINE (pure, testable)
│   │   ├── math.ts              # weighted stats, percentiles, robust rates
│   │   ├── expectedPrice.engine.ts
│   │   ├── volatility.engine.ts
│   │   ├── sentiment.engine.ts  # sentiment + breakout
│   │   ├── divergence.engine.ts
│   │   ├── narrative.engine.ts
│   │   └── analytics.service.ts # loads data, runs engines, persists
│   ├── signals/signal.generator.ts
│   ├── realtime/                # event bus + websocket gateway
│   ├── queue/                   # BullMQ queues, workers, scheduler, worker entry
│   ├── modules/                 # REST modules (repo → service → routes)
│   │   ├── markets/  assets/  signals/  narratives/  volatility/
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
pnpm prisma db push          # or: pnpm prisma migrate dev
pnpm seed                    # provisions a demo API key + warms data
```

`pnpm seed` prints a one-time `imp_…` API key. For local dev you can also use the
bootstrap key from `.env` (`API_KEYS=dev-local-key:institutional`).

### 3. Run

```bash
# Terminal A — API (HTTP + WebSocket)
pnpm dev

# Terminal B — worker (ingestion + analytics + signals on a schedule)
pnpm dev:worker
```

No worker? Run the whole pipeline once on demand:

```bash
pnpm ingest:mock 8           # 8 ingestion cycles, then analytics + signals
```

### 4. Explore

- OpenAPI docs / playground: <http://localhost:4000/docs>
- Health: `curl localhost:4000/health`

```bash
curl -H "x-api-key: dev-local-key" "localhost:4000/v1/assets/btc" | jq
curl -H "x-api-key: dev-local-key" "localhost:4000/v1/signals?min_confidence=0.7" | jq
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
- **Signal** — typed trading signals with confidence, strength, reason,
  evidence, `dedupeKey`, TTL, and a join to triggering markets.
- **Narrative** — macro themes aggregated across many markets (aggregate
  probability, momentum, conviction, history).
- **PriceTick** — reference spot prices (used by the divergence engine).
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
| **Divergence**     | sentiment/vol vs spot series        | bullish/bearish divergence, vol expansion/compression           |
| **Narrative**      | event/macro markets, keyworded      | aggregate prob, momentum, conviction per theme                  |

**Expected price** reconstructs a histogram from range markets (closing
open-ended bounds with a typical-width heuristic) and/or differences a
`HIT_PRICE` survival function, then takes a volume/probability-weighted mean and
interpolated percentiles. **Momentum** uses an OLS slope per hour with a floored
time-span denominator (`ratePerHour`) so collapsed/replayed timestamps can't blow
up the rate.

---

## Signal generation

Each analytics cycle drafts signals, then **de-duplicates** them via a
`dedupeKey = type:asset:timeBucket` so a persistent condition refreshes one row
instead of spamming new ones. Newly-created signals broadcast `signal.created`.

| Signal                    | Fires when…                                                       |
| ------------------------- | ----------------------------------------------------------------- |
| `BULLISH_DIVERGENCE`      | sentiment bullish + rising while spot lags                        |
| `BEARISH_DIVERGENCE`      | sentiment bearish + falling while spot holds up                   |
| `VOLATILITY_EXPANSION`    | implied vol ≫ realized spot vol (vol underpriced)                 |
| `VOLATILITY_COMPRESSION`  | realized spot vol ≫ implied vol (vol overpriced)                  |
| `BREAKOUT_MOMENTUM`       | upside breakout odds elevated **and** rising                      |
| `NARRATIVE_ACCELERATION`  | a narrative's aggregate probability moves fast with conviction    |

Every signal carries `confidence`, `strength`, a human `reason`, and an
`evidence` object with the underlying metric values.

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
| GET    | `/signals`                 | Live signals — filter by asset/type/status/min_confidence |
| GET    | `/signals/:id`             | Signal detail                                            |
| GET    | `/narratives`              | Active narratives with momentum & conviction             |
| GET    | `/volatility`              | Volatility expectations across assets (filter by regime) |
| GET    | `/volatility/:asset`       | Volatility expectation for one asset                     |

Operational (unversioned): `GET /health`, `GET /ready`, `POST /system/ingest`,
`POST /system/recompute`.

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

**Example — `GET /v1/signals`:**

```json
{
  "data": [
    {
      "signal": "bullish_divergence",
      "asset": "ETH",
      "confidence": 0.84,
      "reason": "ETF approval odds increasing while ETH underreacts",
      "created_at": "2026-05-30T12:30:00Z"
    }
  ]
}
```

Errors are a stable envelope: `{ "error": { "code", "message", "details?" } }`.

---

## WebSocket streaming

Connect to `ws://localhost:4000/ws/stream`. On connect you're subscribed to all
channels; refine with a `subscribe` message.

```jsonc
// → client
{ "action": "subscribe", "channels": ["signal.created", "volatility.changed"], "assets": ["BTC", "ETH"] }
// ← server (envelope)
{ "event": "signal.created", "data": { "signal": "breakout_momentum", "asset": "BTC", ... }, "ts": "..." }
```

Events: `market.updated`, `signal.created`, `volatility.changed`,
`narrative.shifted`. Fanout is backed by Redis pub/sub, so events published by
the **worker** process reach clients connected to any **API** process.

---

## Queues & scheduling

BullMQ repeatable jobs replace OS cron and survive restarts (the schedule lives
in Redis):

- `implied-ingestion` → poll markets every `INGESTION_POLL_INTERVAL_MS`
- `implied-analytics` → recompute analytics + narratives + signals every
  `ANALYTICS_INTERVAL_MS`

Both workers are single-flight (`concurrency: 1`) to avoid overlapping writes.
Ingestion writes a snapshot only when probability/volume move beyond a threshold
(dedup), keeping the time-series dense with signal and sparse with noise.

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

---

## Configuration

All env is validated at boot (see [`src/config`](src/config/index.ts)).

| Variable                     | Default                  | Notes                                  |
| ---------------------------- | ------------------------ | -------------------------------------- |
| `PORT`                       | `4000`                   | API port                               |
| `DATABASE_URL`               | —                        | PostgreSQL connection string           |
| `REDIS_URL`                  | `redis://localhost:6379` | cache + pub/sub + BullMQ               |
| `INGESTION_SOURCE`           | `mock`                   | `mock` (no network) or `real` (Gamma)  |
| `INGESTION_POLL_INTERVAL_MS` | `30000`                  | market poll cadence                    |
| `ANALYTICS_INTERVAL_MS`      | `60000`                  | analytics/signals cadence              |
| `API_KEYS`                   | `dev-local-key:…`        | bootstrap keys `key:tier,…`            |
| `AUTH_DISABLED`              | `false`                  | bypass auth for local hacking          |
| `RATE_LIMIT_MAX`             | `300`                    | requests per window                    |

Set `INGESTION_SOURCE=real` to hit the live Polymarket Gamma API instead of the
deterministic mock generator.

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
- **Upstream** — swap the mock source for additional venues by implementing the
  `MarketSource` interface; the normalizer/categorizer are source-agnostic.
```
