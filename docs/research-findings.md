# Research comparison backend

Scope: BTC options on Deribit, Derive, Paradex, Delta India and Delta Global,
fixed threshold and settlement within the selected venue, two explicit UTC
reporting cutoffs. Overview, Repricing and Findings integrate this workflow;
saved questions remain deferred.

Polymarket also supports comparisons, history, event studies and frozen Findings.
Its historical identity fixes the exact recorded contract set and resolution rules;
see [Polymarket methodology](research-exploration.md#polymarket-research). It does
not participate in options IV/skew, cross-venue overlays or the options overview.

The venue selector preserves source identity through comparison and frozen
evidence. Venues without recorded eligible observations show unavailable states.
The distribution chart supports price inspection, above/below and between/outside
probabilities, percentile lookup and central-range presets. Readouts integrate
the full fitted distribution rather than the cropped plot; chart exploration does
not change a saved comparison.

## API

All paths start with `/v1/intelligence/BTC/research`; PRO access is required.

| Method/path | Result |
| --- | --- |
| `POST /comparisons` | Evaluate both cutoffs without saving |
| `POST /overview` | Matched distributions, implied ranges, probability movers and a descriptive brief |
| `POST /history` | Fixed-outcome probability history on explicit reporting cutoffs |
| `POST /cross-venue` | Eligible same-settlement overlays and an exclusion report |
| `POST /percentiles` | Daily tenor-matched ATM IV / skew empirical percentiles |
| `POST /events` | Timestamped pre/post event comparisons with full evidence |
| `POST /findings` | Evaluate and freeze evidence; returns 201 |
| `GET /findings?limit=20&offset=0` | List your finding IDs |
| `GET /findings/:id` | Retrieve original evidence |
| `GET /findings/:id/export?format=json` | JSON, CSV or `markdown` export |

Comparison/finding POST body:

```json
{
  "source": "deribit",
  "expires_at": "2027-01-29T08:00:00.000Z",
  "settlement_reference": "<exact stored settlement reference>",
  "model_version": "<exact stored model version>",
  "threshold": 90000,
  "operator": "lte",
  "reference_cutoff": "2026-12-23T08:00:00.000Z",
  "current_cutoff": "2026-12-24T08:00:00.000Z"
}
```

Use `gt` for above or `lte` for at-or-below. Discover exact model/settlement
identities using existing distribution APIs. Examples do not assert data coverage.

## Guarantees

### Overview intelligence

`POST /overview` accepts an options-source identity and cutoffs as in `/comparisons`, omitting
`threshold` and `operator`. It reads one snapshot pair under the existing reporting
policy, then derives every probability and range from that pair.

- Four monitored levels: 20% and 10% below reference spot (`lte`), 10% and 20%
  above reference spot (`gt`), rounded to cents. Dollar thresholds are identical
  at both cutoffs. Ranking is by absolute percentage-point change within this
  grid, not a scan of all possible outcomes.
- Without an eligible reference, levels can use current spot, but changes remain
  null. Each eligible reading can independently supply its distribution and ranges.
- When current evidence is eligible but the requested reference is unavailable,
  Overview can offer an explicit alternative cutoff. It checks up to 100 latest
  same-venue/settlement/model snapshots observed in the 24 hours preceding the
  requested reference, and available before it. Candidate cutoffs are the later
  of observation and recording time, tried newest first. Each is evaluated with
  the unchanged freshness and collection-attempt rules in the same repeatable-read
  transaction. No eligible candidate means no offer, not an invented comparison.
- The offer never replaces the requested result. Selecting it re-evaluates at
  the displayed cutoff, labels the actual elapsed hours throughout the brief,
  chart and movers, and passes that exact request into Repricing. The user can
  return to the exact 24-hour comparison. Supporting volatility tables retain
  their explicitly labelled 24-hour context.
- Central 1σ/2σ/3σ-equivalent ranges (68.27%, 95.45%, 99.73%) are equal-tailed quantiles of the fitted risk-neutral
  distribution, not calibrated forecast confidence intervals. Extrapolated
   bounds/outcomes are flagged. Coverage follows the
   [normal-distribution convention](https://www.itl.nist.gov/div898/handbook/pmc/section5/pmc51.htm);
   these are not mean ± n standard deviations of the fitted, potentially skewed price law.
- The brief deterministically describes the two largest tracked changes. It does
  not infer causes, events, real-world probabilities or statistical significance.
- Overview defaults to the nearest listed settlement at least seven days out
  (otherwise nearest listed), with an explicit selector. Cutoffs are current
  reporting time and exactly 24 hours earlier. Inspect passes the complete outcome
  identity and millisecond-precision cutoffs to Repricing.

### Shared reporting and saved evidence

- Both observation and recording times must precede each cutoff. Selection uses
  one repeatable-read database transaction and never switches model or settlement.
- Both readings pass the same versioned reporting policy at their original
  cutoffs. Stale, missing, invalid or rejected evidence produces `unavailable`,
  with null change and explicit reasons. No fallback to an older usable fit.
- Receipt-only reference-price provenance is allowed with an explicit warning;
  missing provenance is not. This does not verify the underlying index tick time.
- Context uses the same snapshots. IV is an annualized fraction; skew and IV
  changes use volatility points. These are descriptive, not causal explanations.
- Findings freeze full fitted parameters, input quotes, timestamps, quality,
  probabilities and formatting rules. Database updates are rejected. Reads and
  exports do not query live snapshots or refit, including after settlement expiry.
- Unavailable comparisons can also be saved, preserving failed research attempts.

## Access and reproduction

Findings use dedicated-key ownership, like the current pilot. Bootstrap keys
cannot own findings. Another key cannot list/read/export them. Individual team
seats are not implemented; a reviewer can receive the complete JSON export.

```sh
pnpm verify:research path/to/finding.json
```

This offline command reproduces probability arithmetic and checks snapshot
identity without a database or refitting. It does not authenticate the file's
origin or independently validate venue data. CSV/Markdown are publication views;
JSON is the complete reproducibility packet.

## Deployment and checks

Run `pnpm prisma:generate` and `pnpm prisma:deploy` before the updated API.
Readiness checks the new `ResearchFinding` table. Backups must include that table;
source-snapshot retention must not delete findings. Findings have no automatic
retention or public delete endpoint; administrative deletion remains possible.

Unit tests: `pnpm exec tsx --test test/research.test.ts test/overview.test.ts`.
Integration tests: `pnpm test:research`, with explicit local `*_test` database,
local Redis, and `IMPLIED_INTEGRATION_TEST=1`. Included in `test:integration`.
Hosted collection coverage and paid-pilot acceptance remain separate.
