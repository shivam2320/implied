# Historical and cross-market research

The Overview research panel provides probability history, cross-venue overlays,
IV/skew percentiles and event repricing. It retains the selected venue, expiry,
settlement definition and model, and lets the researcher apply a fixed dollar
threshold. JSON exports retain the request, data coverage and snapshot provenance.
History points and event windows hand their exact cutoffs into Repricing, where
the existing private Findings workflow freezes comparison evidence.

## API contract

All routes are PRO-only under `/v1/intelligence/BTC/research`, private/no-store,
limited to 20 requests per minute per exploration route. The common input is:

```json
{
  "source": "derive",
  "expires_at": "2027-01-29T08:00:00.000Z",
  "settlement_reference": "<exact recorded reference>",
  "model_version": "<exact recorded model>",
  "threshold": 90000,
  "operator": "lte",
  "as_of": "2026-12-25T08:00:00.000Z"
}
```

Responses include schema and reporting-policy versions. All readings use the established 180-second reporting policy, both observation
and recording time, and collection-attempt exclusions. Each response is computed
within one repeatable-read transaction. Historical readings are evaluated at
their own cutoffs, not against today's age. No backfilled lookahead, stale
fill-forward or substitution for a rejected latest collection is permitted.

### `POST /history`

Add `from` (UTC datetime) and `interval_minutes` (60, 360 or 1440; default 360).
The window must be positive, at most 90 days and at most 241 points. A regular
grid starts at `from`; the exact `as_of` endpoint is always included.

Each point returns its cutoff, probability or null, snapshot ID, observation and
recording timestamps, reasons and flags. The same threshold/operator, model and
settlement apply at every point. The chart connects adjacent eligible sampled
cutoffs only; null points break the line. It does not claim to plot every
intra-interval move. The expiry remains fixed while time to expiry decreases.

### `POST /cross-venue`

Uses the common input. Discovers up to 50 other-venue identities at the exact
expiry, then evaluates the latest observation for each identity at `as_of`.
Returns the anchor, compatible readings and probability differences in percentage
points (candidate minus anchor), or explicit exclusions. A truncation flag is
returned when discovery exceeds 50 identities.

Compatibility reuses the existing strict comparison contract: same nonempty
recorded settlement reference, exact expiry, terminal risk-neutral measure,
model, reporting eligibility and observation times within 60 seconds. It does
not strip venue prefixes or infer economic equivalence from a shared date,
“BTC-USD”, settlement currency or a similar TWAP duration.

**Current adapters have venue-specific settlement identities. No live pair has
been newly certified equivalent by this change.** Derive and Paradex, for example,
use different underlying oracle/index definitions despite both mentioning a
30-minute USDC settlement. Their curves remain excluded. Populated overlay tests
use clearly synthetic contracts with a shared test settlement identity.

### `POST /percentiles`

Add `lookback_days` (30 or 90; default 30).

- Target tenor is the selected expiry minus `as_of`.
- Historical cutoffs are one per preceding day at the same UTC clock time.
  Today is excluded from the reference sample.
- At each cutoff choose the nearest recorded expiry, using the same venue,
  model and settlement reference. Ties choose the earlier expiry.
- Tenor tolerance is 10% of target tenor, floored at 0.25 days and capped at
  3 days. Maturity selection happens **before** quality evaluation; no search
  for a more favorable usable fit.
- This is a **tenor-matched** sample, not constant-maturity interpolation.
  Every selected tenor/expiry, cutoff, snapshot, observation/recording timestamp,
  missing-day reason and metric is returned.
- ATM IV and 25Δ put-minus-call skew have independent sample counts. At least
  20 eligible daily observations are required for each percentile.
- Empirical midrank is `100 × (count below current + 0.5 × ties) / n`.
  It is not min–max IV rank, a confidence level or a trading recommendation.

### `POST /events`

Add `event_name`, `event_at` (UTC) and an optional HTTP(S) `event_url`.
Event time must be at or before `as_of`. This is a researcher-supplied event study,
not an automatic news feed, a verified event calendar or causal attribution.

The baseline cutoff is one millisecond before the event. The four post-event
cutoffs are +15 minutes, +1 hour, +4 hours and +24 hours. All use the same fixed
outcome and baseline. A horizon after `as_of` is `pending`, not evaluated using
future data. A post-event reading must actually have been observed at/after the
event; a still-fresh pre-event quote is insufficient.

Every completed window includes a full research comparison (including unavailable
evidence), exact request, quality and provenance. The deterministic note describes
changes **following** the event and expressly avoids causal attribution. Downloaded
JSON includes event metadata and all comparison evidence. Saving through Repricing
freezes the selected comparison; retain the event JSON for its event annotation.

## Verification

`test/exploration.test.ts` checks grid boundaries, empirical percentile arithmetic,
compatibility gates and post-event timing. `test/research.integration.ts` checks
assembled endpoints against an isolated local test database: missing history,
late records, compatible/incompatible synthetic venues, daily tenor selection,
sample floors, rejected collections, pending event horizons, PRO access and
event-to-Finding arithmetic.
