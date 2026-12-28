# Implied: operator handover for a paid research pilot

Status: implemented and checked locally on 9 December 2026. Not deployed to production. No buyer has agreed or paid. Pricing below is a validation proposal, not demonstrated willingness to pay.

## Offer

$500 USD per team for 30 days, one research workflow, up to 20 saved BTC questions, one dedicated expiring access key. Includes onboarding, two research check-ins and CSV/JSON evidence exports. Start the paid period only after hosted acceptance and onboarding. No automatic renewal. Invoice manually after agreement; there is no checkout integration. Do not collect payment before the hosted workflow is accepted.

Target: a crypto research team already checking BTC options probabilities or producing regular market notes. Proposed job: compare the same fixed BTC price question at the same settlement across recorded observations, investigate significant changes, and export evidence for research. This is not a trading signal or a guarantee of forecast accuracy.

## Included product

- Options source and exact settlement selection, historical observations and distribution comparisons.
- Private server-persisted monitoring questions; expiry, settlement reference and model remain fixed.
- Absolute probability-change threshold in percentage points. Checks on opening, refresh, and every minute while the page is visible. No email, push or background delivery.
- Explicit watching, triggered, expired and unavailable states. No silent expiry rollover.
- Reset reference and remove monitor; export before resetting to retain the previous reference.
- CSV and JSON include snapshot IDs, timestamps, quality flags, model and settlement. Probability columns are fractions from 0 to 1; change_pp is percentage points.
- Expiring/revocable PRO access; cross-key monitor isolation; maximum 20 questions per key. This is key-level access, not individual seats or enterprise SSO.
- Barrier/mixed/unknown prediction contracts withheld from terminal-distribution outputs. Raw input audit remains available. Risk-neutral options probabilities are not calibrated real-world forecasts.

## Release gate

The local demo deliberately uses AUTH_DISABLED=true on loopback. Never expose that configuration publicly.

1. Review the existing dirty working tree and select intended changes. Do not publish unrelated changes.
2. Obtain production release approval. Back up production storage before schema migration. Apply migration 20261209020000_pilot_monitors after existing intelligence migrations; generate Prisma client and build both packages.
3. Set AUTH_DISABLED=false. Use database-backed individual pilot keys, not shared bootstrap keys. Configure HTTPS, API origin and browser origin for the intended host. Keep secrets outside the repository. Keep the collector running and verify fresh options snapshots.
4. Confirm /ready returns true including pilot_schema. Verify unauthenticated/private API rejection, owner isolation, expiry and revocation on the hosted deployment, then create/read/reset/export/delete a monitor in its browser UI.
5. Confirm no keys are logged or included in exports. The dashboard stores its access key in browser storage: use a dedicated limited-lifetime key and trusted browser; revoke on device loss.
6. Invite a buyer only after acceptance. Provision access after agreement; start the paid period on onboarding. Share the secret through an approved private channel, never a public issue or repository.

Provision against the intended database, after checking its host:

```sh
pnpm exec tsx scripts/pilot-key.ts create 'customer-pilot' 30
pnpm exec tsx scripts/pilot-key.ts revoke KEY_ID
```

The command prints metadata and a private file path, never the key. The secret file is mode 0600 under ~/.config/implied/pilot-keys; the database holds its hash. Revoke at end of pilot or on compromise. Do not delete monitor records to revoke access.

Rollback: stop invitation/access, revoke pilot keys and roll back application code if necessary. Keep the additive table and nullable column; do not drop customer data as part of rollback. No automated destructive down migration is supplied.

## Acceptance and measurement

During onboarding: buyer creates three real questions from their existing workflow, explains the probability/percentage-point distinction, checks provenance and exports a usable research artifact. Measure weekly use and exports with buyer consent through check-ins; no analytics collector was added.

Current proposed success gate: qualify five desks; two teams pay, both use the product in three separate weeks, and one renews. Onboard three real questions per team. Measure time saved, exports used in actual notes and a second analyst independently reproducing a figure. Record unavailable data separately from voluntary non-use. These are experiment criteria, not established demand. Saved-question consolidation remains deferred; frozen research findings now provide the durable export/reviewer path.

## Verification completed

297 unit tests passed before the final small layout/readiness/shift-gate changes. After those changes: backend typecheck, lint and production build; dashboard production build; six API integration tests and three targeted pilot tests passed. Earlier isolated database suites passed eight intelligence integration tests and two pilot integration tests covering persistence, ownership, expired/revoked access, stale data and operations.

Browser: create a real local Deribit question; reload persistence; live probability move flagged; reset returned to zero change; CSV/JSON downloads inspected; mobile viewport 390px had no page overflow. Table is horizontally scrollable. Desktop 1470px checked. Demo monitor deleted and empty onboarding restored. Overview explicitly withheld the live barrier-based terminal probabilities. Scoped independent visual review returned ship; incumbent design documentation preserved. Local readiness checks database, distribution schema, pilot schema and Redis successfully. Local operator demo and automated authenticated tests are separate; hosted authentication remains a release gate.

No production deployment, outbound outreach, customer agreement or payment was performed. The verification history above describes the earlier pilot; it does not assert that any services are currently running. Current releases also require the research-findings migration and end-to-end comparison/export acceptance; see [research backend](research-findings.md).

## First buyer hypothesis

K33 Research publishes BTC derivatives commentary and sells professional/institutional research. Its public page lists research@k33.com: https://k33.com/research (checked 9 December 2026). This is evidence of workflow relevance, not proof of demand or budget. Start with one discovery/demo conversation rather than treating a prospect list as sales validation.

Other research-firm candidates need current contact and workflow verification before outreach. No personal contact data or budget assumptions are needed to start.
