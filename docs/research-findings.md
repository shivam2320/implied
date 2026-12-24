# Research comparison backend

Initial scope: BTC/Deribit, fixed threshold and settlement, two explicit UTC
reporting cutoffs. Saved questions and UI integration are deferred.

## API

All paths start with `/v1/intelligence/BTC/research`; PRO access is required.

| Method/path | Result |
| --- | --- |
| `POST /comparisons` | Evaluate both cutoffs without saving |
| `POST /findings` | Evaluate and freeze evidence; returns 201 |
| `GET /findings?limit=20&offset=0` | List your finding IDs |
| `GET /findings/:id` | Retrieve original evidence |
| `GET /findings/:id/export?format=json` | JSON, CSV or `markdown` export |

POST body:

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

Unit tests: `pnpm exec tsx --test test/research.test.ts`.
Integration tests: `pnpm test:research`, with explicit local `*_test` database,
local Redis, and `IMPLIED_INTEGRATION_TEST=1`. Included in `test:integration`.
Hosted collection coverage, UI delivery and paid-pilot acceptance remain separate.
