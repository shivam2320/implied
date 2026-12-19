# Options-derived distributions

The distribution explorer offers prediction markets and options sources including
Deribit, Delta Exchange, Derive and Paradex. Options distributions are risk-neutral USD
terminal-price distributions, not physical forecasts or calibrated equivalents of
prediction-market probabilities. The overview and other Polymarket analytics keep
their existing meaning.

## Setup

Run `pnpm prisma:generate` and deploy the checked-in database migration with
`pnpm prisma:deploy` before restarting the API and worker, including
`20261219000000_options_collection_attempts`. `/ready` checks the collection schema.
A dedicated
`implied-options` queue collects and fits chains independently of prediction-market
analytics, every `OPTIONS_INTERVAL_MS` (default 60 seconds). No trading credentials are
needed. Set these environment variables as appropriate:

```dotenv
OPTIONS_ENABLED=true
OPTIONS_INTERVAL_MS=60000
OPTIONS_ASSETS=BTC,ETH
DELTA_VENUE=india
DERIBIT_API_URL=https://www.deribit.com/api/v2
OPTIONS_USD_ANNUAL_RATE=0
```

`DELTA_VENUE=global` selects the Global API and persists `delta-global` separately
from `delta-india`. Only supported vanilla USD-quoted products are ingested. BTC
and ETH are supported by the Deribit/Delta adapters; Derive and Paradex currently
accept BTC only. Adapter support does not guarantee live usable coverage.
Deribit instrument metadata is cached for an
hour, Delta metadata for ten minutes; premiums are refreshed each options cycle.
New instruments become visible on the next metadata refresh.

The options queue is globally single-flight across worker replicas. Disable
collection with `OPTIONS_ENABLED=false` and restart the worker to remove its
schedule; already queued jobs also check the flag before fetching. Stop older
worker binaries before rollout because they still collect within analytics.

## API

`GET /v1/assets/BTC/options-distributions` returns the latest surface per source,
exact expiry, settlement reference and current model version. Optional filters:
`source=deribit|delta-india|delta-global|derive|paradex` and an ISO `expires_at` timestamp. Normal
API authentication applies. No matching fit returns an empty list with explicit
unavailability. Snapshots older than three minutes, including their oldest input
quote, are labelled stale; expired series and snapshots older than a day are
excluded. The response includes a separate status for each configured venue.

Each result includes PDF/CDF plotting points, the fitted basis, quantiles, spot,
forward, discount factor, input premiums, observation times, repricing errors,
strike coverage and probability outside the quoted strikes. Historical snapshots
are persisted in `OptionsDistributionSnapshot`; existing Polymarket tables and
model versions are unchanged. Individual venue failures are logged and do not
overwrite the last good snapshot or interrupt other venues.

BTC historical reads use `/v1/intelligence/BTC/distributions` with explicit
source, expiry, model and `as_of`; they validate stored payloads and preserve
snapshot IDs and recording times. Both historical reads and latest surfaces now
use `src/options/validation.ts` for snapshot identity, mixture validation,
quality gates and freshness, including the oldest saved input quote.

Latest surfaces retain their existing distribution shape and add `id`,
`recorded_at`, `quality_flags` and `rejected_distributions`. Invalid/unusable latest
fits are withheld per expiry, without silently selecting an older fit; other
expiries remain available. Source status now distinguishes `stale`, `unusable` and
`invalid` from `unavailable`/`available`/`disabled`. Valid but stale fits remain
visible and labelled. Historical probabilities remain queryable at their explicit
cutoff even when stale/expired, with flags.

Plotting points and quantiles are evaluated from validated stored components,
not trusted from arbitrary stored point arrays; no live refit is performed.
The historical API remains BTC-only; latest surfaces retain BTC/ETH support.
Unknown legacy recording times remain flagged, not backfilled.

## Collection diagnostics

`GET /v1/assets/BTC/options-collection` returns recent persisted attempts, newest
first, under normal API authentication and rate limits. Optional `source`, exact
ISO `expires_at`, and `scope=source|expiry` filters; `limit` defaults to 50 and is
capped at 100. This is a bounded audit listing, not a historical pagination API
or a substitute for current freshness checks.

Each row contains a cycle ID, source/asset, scope, model, optional exact expiry
and settlement identity, chain observation time, cycle start, database recording
time, outcome, reason and numerical diagnostics. Source rows summarize the venue
request; expiry rows describe the returned chains. A feed failure has no invented
expiry. An adapter returning no chains is explicitly `empty`/`no_chains`; the
collector cannot infer why an adapter omitted an expiry before returning it.

- Outcomes: `accepted`, `partial`, `rejected`, `empty`, `unavailable`, `error`.
- Reasons include `feed_unavailable`, `unsupported_asset`, `no_usable_quotes`,
  `invalid_chain`, `invalid_forward`, `insufficient_strike_coverage`, `poor_fit`,
  `chain_identity_mismatch`, `fit_error` and `persistence_failed`.
- Quote rejection counts distinguish stale/future, crossed/one-sided, invalid and
  wide-spread inputs; fitter diagnostics include input/OTM/strike counts and
  finite repricing errors where calculable.
- Failed/rejected attempts never overwrite the last good distribution. Its exact
  snapshot identity and observation time remain available through the distribution
  endpoints; accepted attempts identify it by source/asset/expiry/settlement/model
  and observation time.
- Acceptance evidence and successful snapshots commit atomically. A storage
  failure rolls back both, attempts to record failure evidence, and fails the
  cycle for queue retry after other venues have been processed. A total storage
  outage can only be reported through logs/failed jobs until persistence recovers.
- Public diagnostics contain reason codes, not raw upstream or database errors.
  Audit-storage failures return 503 with `Retry-After`; responses are private/no-store.

The audit starts with the first post-migration collection cycle; there is no
invented backfill. Rows are appended and currently retained without automatic
pruning; monitor storage growth and establish retention before expanding coverage.
No customer-facing history is deleted by this migration.

Separate reference-price timestamps and hosted operational acceptance remain
phase 2 work in the [roadmap](ROADMAP.md).

## Method

Breeden–Litzenberger gives `f_Q(K) = C''(K) / D`, where `C` is the USD call price
per unit of underlying and `D` the USD discount factor. The implementation fits
option premiums with a nonnegative mixture of 41 fixed, smooth lognormal density
basis functions. Its corresponding call curve is decreasing and convex. Taking
its curvature analytically yields the returned density, avoiding second finite
differences of noisy order-book quotes. This is a regularized basis estimate,
not a unique model-free recovery of the tails from finite quotes.

The solver uses spread-weighted least squares, caps individual quote weights,
fits OTM puts and calls, and enforces unit mass and the forward mean. A final
exponential tilt enforces the forward exactly; all quality gates and displayed
errors use the resulting final weights. The nonnegative basis ensures positive
density and monotone CDF without clipping/renormalizing a raw numerical derivative.

Deribit inverse premiums are converted from BTC/ETH into USD using current index
spot, not expiry forward. The exchange underlying forward and its zero discount
convention are used. Delta premiums are already quoted per unit of underlying;
contract size is not multiplied into them. Delta forward is inferred from at
least three near-spot put/call pairs using the configured discount factor. A
zero annual rate is an explicit default assumption, not a measured funding rate.

Chains require at least seven distinct usable OTM strikes and two quotes on each
side of forward. Quotes must be two-sided, uncrossed, finite, positive, not newer
than the chain observation, at most three minutes old and have relative spread
at most 60%. Fits exceeding 0.5% of
forward in premium RMSE or three spread units in spread-normalized RMSE are
rejected. Unusable chains produce no fabricated fallback distribution.

Overlays require identical expiry timestamps and show a settlement-definition
warning. Matching expiry does not imply matching index, averaging window or
probability measure. No expiry interpolation or source blending is performed.

Exchange references: [Deribit options collection](https://docs.deribit.com/articles/options-data-collection-best-practices),
[Delta API](https://docs.delta.exchange/#get-option-chain).
