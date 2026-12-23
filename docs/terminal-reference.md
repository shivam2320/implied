# Local terminal reference

Open `/terminal` on the dashboard to select a BTC/Deribit exact expiry/model.
The page overlays a horizontal density profile on the existing Lightweight
Charts candle price axis. This is a local reference integration, not partner
acceptance or a trading execution interface.

## Run with a local backend

Start the existing API/collector against your local PostgreSQL/Redis, then start
the dashboard with a server-only key:

```sh
IMPLIED_TERMINAL_API_URL=http://127.0.0.1:4000 \
IMPLIED_TERMINAL_API_KEY=your-local-api-key \
pnpm --dir dashboard dev
```

The browser calls the same-origin `/api/terminal` reference proxy. It forwards
only fixed read-only routes and never sends the service key to the browser.
The proxy is intended for a private local reference environment; a customer
terminal needs its own authenticated backend/session and entitlements before
exposing this proxy publicly.

No snapshot is invented when a venue or database is unavailable. Series discovery
shows the API's first bounded page of 50 exact expiry/model pairs. Refresh reloads
the selected series; it does not silently change expiry/model.

### Synthetic visual fixture

For a reproducible local demonstration without collecting live data:

```sh
# Terminal 1: loopback-only test fixture
pnpm exec tsx test/helpers/terminalServer.ts

# Terminal 2: reference dashboard
IMPLIED_TERMINAL_API_URL=http://127.0.0.1:4109 \
IMPLIED_TERMINAL_API_KEY=terminal-fixture-key \
pnpm --dir dashboard dev
```

Choose `synthetic-fresh`, `synthetic-stale` or `synthetic-expired`. The fixture
uses synthetic option quotes and synthetic candles; the page labels them
explicitly. The fixture key is test-only and has no production privileges.

## Contract

Authenticated endpoint:

`GET /v1/intelligence/BTC/distributions/:id/overlay?as_of=<ISO timestamp>`

`contract_version: "1"` pins:

- BTC, Deribit, risk-neutral measure and terminal snapshot identity.
- Exact expiry, settlement reference, model, observation/recording times.
- Reference-price provenance, quality diagnostics, flags and uncertainty.
- Price units `USD/BTC`; PDF units `1/(USD/BTC)`.
- Validated saved components, PDF/CDF points and 5/25/50/75/95% quantiles.
- Display domain spanning approximately the 0.1–99.9% quantiles, its mass and
  both omitted tails.
- Availability at the explicit cutoff and a conservative `valid_until` based on
  expiry, oldest input/quote observation and available reference-price evidence.

The endpoint reuses persisted parameters and the shared probability evaluator;
it does not refit. Unusable or unknown-recording-time records withhold plot data.
Unsupported sources/families and corrupt records return 422; missing or
not-yet-recorded snapshots return 404.

## Rendering and interactions

- A Lightweight Charts series primitive projects prices through the candle
  series' own coordinate functions on each render, including pan, zoom and resize.
- Log mode changes vertical price projection only. Horizontal width remains
  density per USD/BTC, not probability per pixel or per log-price increment.
- Width is visually scaled against the full supplied domain's PDF peak.
  Neither viewport cropping nor log mode renormalizes probability.
- The displayed-mass readout is the probability within the intersection of
  the visible price range and supplied domain. Off-screen tails remain omitted.
- Inputs or alternating chart clicks select a lower/upper interval. The band
  shares candle coordinates; probability is evaluated from the saved components,
  with upper-tail subtraction chosen to avoid cancellation near CDF = 1.
- Dashed 5%, median and 95% levels share the price axis.
- Expiry/model changes and fetch failures clear superseded overlays. Stale,
  expired or unusable fits are withheld from the live reference chart; metadata
  remains visible. `valid_until` also expires a displayed fit without a new fetch.

Candles are Deribit perpetual context, not a forecast trajectory or the selected
option's settlement path. Probabilities outside supported quoted strikes are
model extrapolations; quality flags and model-dependent tails stay visible.

## Verification scope

Tests cover contract identity/units, quantiles, interval reconciliation,
small upper-tail probabilities, cropped mass, stale/expired/unusable states,
linear/log coordinate projection, resize geometry, server-only credential
forwarding and upstream failure behavior. The real-storage integration suite
checks authentication, pinned snapshot identity and agreement with the existing
probability endpoint.

External terminal packaging, partner acceptance, upstream display/redistribution
rights and commercial validation remain separate milestones.
