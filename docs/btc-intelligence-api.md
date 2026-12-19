# BTC probability intelligence API v1

This is an additive read API over the existing ingestion and persistence pipelines. Existing dashboard endpoints and fitters are unchanged. Authentication and rate limits are inherited from the Fastify app.

## Reused implementation

- `src/analytics/sentimentCore/distribution.ts`: ladder mixture CDF and survival functions. `pipeline.ts` groups by exact expiry; fits can include barrier inputs, so the new API gates terminal probabilities using saved constraint kinds, identification and fit quality.
- `src/modules/insights/impliedDistribution.service.ts`: existing worker persistence of parameters, model version, diagnostics and input provenance into Prisma `ImpliedDistributionSnapshot`.
- `src/options/distribution.ts`: existing positive lognormal basis / Breeden–Litzenberger density and CDF. `exchanges.ts` ingests Deribit, Delta and Derive chains; `options.service.ts` persists auditable quotes and fits into `OptionsDistributionSnapshot`.
- The local Sozu `packages/implied-core` directory contains compiled artifacts only, including `ladder`, `svi` (SSVI), `options-density` and `comparison`. These were inspected but are not imported or copied. Implied's working source fitter remains authoritative.
- Storage is PostgreSQL through Prisma; routes use Fastify/Zod and the existing `{data}` / `{error:{code,message,details}}` conventions.

## Endpoints

All routes are under `/v1/intelligence/BTC`. Timestamps are ISO 8601 with a timezone; `as_of` is required for historical/threshold/comparison reads and cannot be in the future; status uses the current time.

| GET path | Required query | Result |
| --- | --- | --- |
| `/series` | `source`, `as_of`; optional exact `expires_at` and `offset` | Recorded expiry/model pairs, counts and latest observation; 50 per page |
| `/status` | None | Latest source state and snapshot identity |
| `/distributions` | `source`, `expires_at`, `model_version`, `as_of` | Stored observations, newest first |
| `/distributions/:id` | `as_of` | Immutable stored fit identity and parameters |
| `/distributions/:id/probability` | `as_of`, `threshold`, `operator=gt` or `lte` | Terminal probability from the stored CDF |
| `/comparison` | `as_of`, `left`, `right`, `threshold`, `operator` | Compatible-source probability difference or HTTP 422 |

History accepts optional `from`, `limit` (1–100, default 50) and `offset` (0–10000). Follow `next_offset` with the same filters and fixed `as_of`; a null value ends pagination. `limit=1` selects the latest observation available under those filters. Sources are `deribit`, `delta-india`, `delta-global`, `polymarket`. Model versions must be explicit; there is no silent re-fit or upgrade to today's model. Expired distributions remain retrievable.

For example, with timestamps and versions that exist in your database:

```text
GET /v1/intelligence/BTC/distributions?source=deribit&expires_at=2026-12-25T08:00:00Z&model_version=bl-positive-basis-v1&as_of=2026-12-09T06:00:00Z&limit=1
GET /v1/intelligence/BTC/distributions/<returned-id>/probability?as_of=2026-12-09T06:00:00Z&threshold=100000&operator=gt
```

## Point-in-time and deployment semantics

Apply the checked-in `20261209000000_distribution_recorded_at` migration with the normal deployment migration process, then regenerate Prisma and deploy the app/worker. The migration adds nullable `recordedAt` columns with defaults for future inserts. It deliberately leaves existing rows NULL: historical ingestion/availability times cannot be recovered honestly from observation times. The new API excludes those rows; existing APIs still serve them.

Both `observedAt <= as_of` and `recordedAt <= as_of` are enforced. Late backfills therefore cannot enter an earlier as-of query. `recordedAt` is the database insertion clock timestamp, not an exchange timestamp or independently measured publication/commit timestamp. Existing workers use createMany/skipDuplicates; this API does not update stored rows or run live ingestion. A fresh post-migration worker cycle is needed before the new API returns data. Migrations were applied and checked against isolated PostgreSQL 16; no production migration or backfill was run.

## Interpretation and conservative limits

Options outputs explicitly identify the risk-neutral measure; Polymarket outputs identify a fitted prediction-market-implied measure. Neither is presented as a physical-probability forecast. Stored input quotes, model version, source, observation time, recording time and exact expiry accompany the fitted parameters. Options retain their settlement reference, forward, discount factor and assumptions. Existing Polymarket snapshots lack a complete settlement definition, so it is returned as null and flagged; current market metadata is never substituted into historical records.

Threshold queries reject mixed/barrier, unidentified and failed/unknown-quality ladder fits with HTTP 422. They accept only `gt` and `lte` terminal events, not touch events. Stale/expired snapshots can still be queried for research, with explicit flags evaluated relative to `as_of`. Options extrapolation is flagged when thresholds leave quoted-strike coverage. Polymarket quote freshness is verified from matching saved input timestamps where available, otherwise marked unverified. No calibrated threshold-probability uncertainty interval is currently stored: intervals are null, with a reason; available fit/estimator diagnostics are exposed separately.

Comparisons require different sources, terminal events, identical non-null expiry and settlement-reference identities, observations within 60 seconds and usable/fresh fits. There is no expiry tolerance, venue-name aliasing or settlement mismatch override. Consequently current Polymarket snapshots and differently named venue settlement references cannot be compared. A returned difference is descriptive and is not an arbitrage claim. No new source feed, settlement mapping or calibration model is introduced.

## Validation

`pnpm exec tsx --test test/intelligence.test.ts test/optionsDistribution.test.ts test/optionsRoutes.test.ts` covers API validation, analytic probability values/complements, provenance and measure labels, quality flags, incompatible-contract rejection, historical query filters and existing options ingestion/fitting behavior. Unit API tests mock database calls; `pnpm test:intelligence` additionally exercises real PostgreSQL 16 and Redis 8 with the assembled app and applied migrations.

## Production hardening

The service now validates persisted distributions before serving them, including positive component widths, normalized weights, finite moments, source/model/expiry consistency, timestamps and stored quality gates. Corrupt records fail closed with `INVALID_DISTRIBUTION` (422). Future quotes and unusable fits cannot produce probabilities. Options upper-tail evaluation uses a direct survival calculation; legacy fitter numerics remain unchanged.

History now returns `next_cursor`, a bounded keyset cursor scoped to source, model, expiry, `as_of` and `from`. Use it instead of offsets for repeated research reads. The cursor remains bound to the same filters; invalid or mismatched cursors return 400. The API has explicit success/error response schemas in OpenAPI, private/no-store caching and authenticated per-key route limits. Rate limiting returns 429 with Retry-After; storage outages return `DISTRIBUTIONS_UNAVAILABLE` (503) with Retry-After. Production refuses to start with `AUTH_DISABLED=true`.

`GET /v1/intelligence/BTC/status` reports source-level available/stale/unusable/unverified/invalid/unavailable/disabled states, plus the latest snapshot ID, model version and expiry for discovery. Treat this as data readiness, separate from `/health` process liveness. `/ready` now also checks the distribution columns, in addition to PostgreSQL and Redis connectivity. Monitor source status, 422 validation errors, 429/503 rates and existing request latency metrics; a worker completing successfully does not guarantee usable market data. Do not alert on an intentionally disabled source.

The integrity migration adds history indexes and prevents updates to recorded snapshots. Corrections require a new model version; multiple Polymarket model versions can coexist at one observation. Legacy rows cannot acquire invented availability times. Existing retention/admin deletion privileges are unchanged. New ladder provenance freezes rule text, title and expiry from the fit inputs; it does not infer that two differently worded settlement rules are equivalent.

For new rows `recorded_at` is now database insertion wall time (`clock_timestamp()`), not transaction-start time. It is still not an exchange publication timestamp or PostgreSQL commit timestamp. API history means observations ingested by this timestamp, not a certified reconstruction of precisely when another API client could first read a committing transaction.

## Release procedure

1. Back up the target database using the deployment's existing backup process. Apply both `20261209000000_distribution_recorded_at` and `20261209010000_intelligence_integrity` through `pnpm prisma:deploy` before starting new binaries. Review the index-build window on a large history table; these migrations build indexes with ordinary PostgreSQL DDL locks.
2. Generate Prisma, build, and release API and worker together. Keep authentication enabled, provision hashed database API keys, and use least-privilege runtime database credentials. Run the existing worker schedule; no new independent ingestion job is needed.
3. Check `/ready`, then authenticated `/v1/intelligence/BTC/status`. After a worker cycle, use a returned source/model/exact expiry to retrieve history with `as_of` set after insertion; query a returned snapshot ID for a threshold probability. Confirm stale/missing sources are exposed honestly.
4. Application rollback may leave these additive schema changes in place. Do not drop availability columns or rewrite stored snapshots to make a rollback succeed. Do not backfill legacy `recorded_at` from `observed_at`.

CI is in `.github/workflows/intelligence.yml`, using PostgreSQL 16, Redis 8 and Node 24. `pnpm test:intelligence` requires explicit localhost test services, `IMPLIED_INTEGRATION_TEST=1`, a `DATABASE_URL` whose database name ends in `_test`, and `REDIS_URL`. It refuses the normal developer/production database. The suite verifies real storage and HTTP behavior, migrations on pre-existing rows, immutability, idempotence, model-version coexistence, keyset paging, late-backfill exclusion, authentication/revocation, per-key Redis limits, source status and OpenAPI contracts.

A local live-feed smoke check ingested and validated 17 BTC distributions from Deribit and Delta India and evaluated threshold probabilities against stored fits. This is a point-in-time integration check, not a feed availability SLA or statistical calibration certification. Deployment to the production environment is separate from local verification.

## Verification evidence (9 December 2026)

- 277 unit/regression tests pass, including invalid payloads, future quotes, probability measures, terminal-event gating, cursor scope, production authentication guard and preserved contract rules.
- 7 new integration tests pass against isolated PostgreSQL 16 and Redis 8; 6 existing assembled-API integration tests pass, including empty-database behavior.
- Backend typecheck/lint/build, dashboard build and Prisma schema validation pass. Applied migrations match the Prisma schema with no drift.
- Existing UI contract tests were updated for already-present labels, hidden Labs navigation and the metric help drawer. No dashboard UI code was changed in this hardening pass.
- The final Linux AMD64 production image builds and runs as the non-root `node` user with authentication and OpenTelemetry instrumentation enabled. HTTP smoke checks pass for health, schema/database/Redis readiness, missing-key rejection, source status, historical retrieval and threshold probabilities. The earlier live-feed snapshots correctly report stale; this smoke check does not assert current feed readiness.
- The upgraded dashboard renders in a browser without captured console errors; this was a shell/error-state smoke check against isolated test services, not a comprehensive visual regression suite.
- Production data, credentials and deployments were not changed. Before release, apply the reviewed migrations, confirm source readiness and complete the rollout checks above.

## Dependency security maintenance

Production dependency audits for backend and dashboard report zero known advisories on the verification date. CI repeats both audits; this is a registry advisory check, not a security certification. The release upgrades Fastify, Prisma, OpenTelemetry and related runtime dependencies, migrates route validation to Zod 4, and updates the dashboard to Next 15/React 19. Infrastructure JSON-schema validators remain separate from application Zod validators.

Scoped overrides pin patched Prisma configuration dependencies (`deepmerge-ts`, `effect`), the OpenTelemetry cleanup dependency (`rimraf` → `glob`), and Next's CSS dependencies (`postcss`, `source-map-js`). Keep these overrides until their parent dependency ranges/locks resolve patched versions without them. Prisma generation/schema comparison, application integration tests and dashboard production builds validate their exercised paths. See the [official Next 15 migration guide](https://nextjs.org/docs/app/guides/upgrading/version-15) when extending dashboard code.

## Dashboard workspace

Open `/dashboard?view=intelligence&market=prediction`, or choose **Probability intelligence** at the top of the sidebar. New sessions default to this workspace; existing saved views remain accessible. The existing prediction-market and options analytics remain available.

The workspace provides current source health, source selection, exact expiry/model discovery, a fixed historical availability cutoff, cursor-paged observation history, inspectable snapshot IDs and metadata, density previews, API-calculated terminal threshold probabilities, saved quality/uncertainty flags, and JSON exports. The density preview reuses the dashboard's lognormal density implementation; it does not refit or provide an independent probability estimate. Very small probabilities retain scientific notation; near-one probabilities are not rounded to certainty.

The cutoff input uses browser-local time; displayed observation, expiry and recording times are UTC. **Use latest available** obtains a new server cutoff. Health refreshes never advance the selected historical cutoff. Changing source, expiry, model or observation clears dependent results, and pending requests are cancelled. Edited threshold/comparison inputs hide prior results until recalculated.

Comparison discovery searches another source for the identical expiry and lets the user choose its model and observation, or paste a snapshot ID. The backend remains the authority on settlement compatibility, freshness, event type and time alignment. Unusable/barrier fits have no terminal calculator, and unverified settlement definitions block comparison. No physical-probability or arbitrage claims are added.

The browser's existing API-key mechanism is available under **API connection**. Exports include the cutoff and source/model/settlement identity. An unavailable source, empty historical selection, rejected key, rate limit or storage failure has an explicit recovery state.

Dashboard follow-up verification: 280 unit/regression tests, 8 intelligence database integration tests and 6 assembled-API tests pass. Backend typecheck/lint/build and the dashboard production build pass. Browser checks exercised a live threshold calculation, expiry/source selection, unusable barrier-fit gating, and desktop/narrow-screen rendering. Integration tests used a temporary local database that was removed afterward; existing market data was not modified. A small local database/application clock offset is handled by waiting for fixture insertion time in tests, without changing production availability semantics.

For verification while a dev server is running, use `IMPLIED_NEXT_DIST_DIR=.next-verification pnpm --dir dashboard build`; this avoids overwriting the running server's build cache.

### Simplified dashboard flow

The first screen now starts with a settlement date and a plain-language BTC price question. It calculates the initial spot-price threshold automatically; spot and ±10% shortcuts submit alternative prices. The answer sits beside a linear-price density chart with the queried region shaded. Editing a price hides the previous answer until updated. Comparison, earlier observations, source health, model choice, historical cutoff and full provenance remain available through expandable sections. Stale/expired warnings and the distinction between market-implied probability and a real-world forecast remain visible with the answer. Choosing an earlier cutoff displays a historical-view notice.

### Distribution replay

The intelligence workspace now reuses `DistributionCurve`, the existing prediction-market/options explorer, instead of the reduced density preview. It retains hover inspection, draggable price/range controls, median and percentile markers, 50%/90% bands, range/percentile questions and spot-relative presets.

The selected observation can be overlaid with a previous saved observation, a snapshot available one hour or 24 hours earlier, or a specific loaded observation. Longer lookbacks query the historical API; they are not limited to the loaded table page. Missing history remains unavailable rather than silently substituting today's distribution. The overlay requires the same source, asset, exact expiry, model version, measure and non-null settlement reference, with usable terminal fits and a strictly earlier observation. Prediction-market snapshots with unverified settlement identity can still be explored individually but cannot establish a verified historical comparison.

“How the probability changed” uses the same fixed threshold/range for both snapshots, queried through the probability API with each snapshot's displayed availability cutoff. Percentile mode compares the probability of finishing below the selected distribution's percentile price in both observations. Upper-tail intervals use survival probabilities to avoid cancellation. Requests are debounced and cancelled as chart controls change; results from superseded questions are hidden.

Replay shows median, central 90% range and spot changes; matched instrument quote midpoint/spread changes; added/removed quote counts; fit diagnostics; and quality-flag changes. These are descriptive changes, not causal attribution or forecasting performance. Quote changes show the largest 30 movements with full snapshots in the JSON export. Stale and extrapolated estimates remain flagged. A reference's freshness is evaluated at its own cutoff, not at today's time.

Follow-up validation: 285 unit/regression tests, including replay identity gates, numerical summaries, fixed-price historical requests, range tails and quote-set changes, have passed; the dashboard production build passes. Existing backend integration behavior is unchanged by this frontend replay addition.

Live browser verification confirmed the shared range controls updated the replay (49.64% to 50.00%, +0.36 pp for one observed fixed-price range), input/diagnostic tables rendered, an unavailable one-hour reference was not substituted, and the narrow layout had no document overflow. These are observations from the local verification session, not performance claims.

## Derive BTC source

`source=derive` is enabled with the existing options worker (`OPTIONS_ENABLED`). `DERIVE_API_URL` defaults to `https://api.derive.xyz/v3`; no private exchange key is required. Restart a non-watching backend/worker after updating; history begins with the first successful worker cycle. Select **Derive options** in distribution replay or **Derive** in the existing options exchange selector. No database migration is needed for this source.

The adapter paginates active BTC option metadata and retrieves tickers by expiry, retaining exchange timestamps, bid/ask premiums per BTC, forward and discount factor. It accepts only BTC-USD / USDC contracts in risk universe 1. Empty, crossed, stale and future-dated books are excluded. The existing fitter still requires enough strikes and passing repricing diagnostics. Individual expiry failures do not erase successful expiries.

[Derive settlement](https://docs.derive.xyz/settlement.md) uses the 30-minute BTC-USD spot-index TWAP, cash-settled in USDC. The snapshot records `derive:BTC-USD:twap-30m:USDC:universe-1` and explicitly states the USD/USDC parity assumption. No new snapshots are fitted inside the final 30-minute settlement window. Derive's distinct settlement reference blocks cross-venue comparisons even when expiry timestamps match. [Ticker fields](https://docs.derive.xyz/api-reference/channels/tickerslim.md) supply the exchange forward and discount factor; neither mark prices nor implied volatilities are substituted for executable bid/ask quotes.

## What changed and saved questions

The replay view now ranks the five largest absolute changes among up to 21 fixed price thresholds sampled from the reference distribution's central 90% range. Both probabilities use the same threshold and saved model parameters, with the API's shared normal-CDF/survival primitives. Existing same-source, exact-expiry, model, measure and verified-settlement gates apply. The summary shows median, downside 5th percentile and central-90%-range-width shifts, with links to the existing quote and fit evidence. Select the existing 1h or 24h reference to change the lookback; missing history is not substituted.

Up to 20 above/below questions can be saved per contract/model in this browser's local storage. Their history shows up to 20 compatible loaded observations no later than the selected snapshot; use the existing history pagination for more coverage. Questions do not sync between browsers and do not send alerts. Changes describe market-implied pricing rather than causal attribution, physical forecasts or arbitrage.
