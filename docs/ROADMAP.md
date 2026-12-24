# Implied development roadmap

Updated 19 December 2026. This replaces the earlier signal/backtesting roadmap.
Current evidence lives in [CAPABILITIES.md](CAPABILITIES.md); positioning lives
in [PRODUCT.md](../PRODUCT.md). Milestones are acceptance gates, not date promises.

## Product direction

Institutional market-implied probability data, research and licensed terminal
chart integrations. Implied owns distribution calculations, provenance, quality
and delivery; Shape owns trading workflows. Existing trading prototype code stays
preserved while its eventual location is deferred.

No external terminal partner has been identified. Partner discovery can proceed
alongside service hardening; a reference demo alone does not validate demand.

## Phase 1 — Establish the baseline

Status: baseline and release-test wiring completed locally on 19 December 2026;
verification results and release-scope caveats recorded in [CAPABILITIES.md](CAPABILITIES.md).

- Reconcile positioning, source/asset coverage, active API families and UI scope.
- Distinguish implementation inspection, local verification and hosted acceptance.
- Include intelligence, pilot, brief and assembled API integration tests in the
  same sequential release command and CI.
- Identify existing working-tree dependencies before selecting a release.

Exit: capability matrix, coherent current product documents, and repeatable local
checks with explicit results. Hosted state remains a separately recorded unknown
until inspected; configuration and historical verification are not deployment proof.

## Phase 2 — Dependable distribution service

In progress: phase 2A is locally complete, with independent options scheduling,
global single-flight collection and 7 new worker integration tests.
Phase 2B is locally complete: persisted source/expiry outcomes, fit rejection
diagnostics, shared snapshot validation and 7 new collection integration tests.
Phase 2C is locally complete: reference-price provenance across options adapters,
persisted metadata and consistent API/freshness handling with legacy unknowns.
Phase 2D is locally complete: adapter-level omitted-expiry evidence, settlement
exclusions and Derive per-expiry failures are persisted in the collection audit.
Phase 2E adds local operational telemetry for freshness, collection outcomes,
queue backlog/delay and existing HTTP error metrics, with an operator runbook.
Phase 2F is locally complete: a repeatable isolated logical backup/restore drill
and retention/recovery runbook, with preserved history and integrity checks.
Phase 2G adds a read-only API acceptance command with pinned snapshot/cutoff
checks and sanitized evidence reports, verified against the local assembled API.
Actual hosted execution, alert wiring, approved retention/recovery targets and
deployment backup/restore acceptance remain subsequent work.

Implementation order:

1. Schedule options collection independently of prediction-market analytics;
   preserve single-flight operation, retry behavior and graceful shutdown.
2. Record collection outcomes by source/asset/exact expiry, including rejection
   reasons, last successful fit and input freshness.
3. Share persisted-snapshot validation and quality interpretation between latest
   options surfaces and historical intelligence; preserve existing response contracts.
4. Preserve reference-price source/time and settlement conventions on new snapshots;
   label unknown historical metadata rather than inventing it.
5. Monitor data freshness, collection failures, fit rejection, queue delay and API
   errors; verify restart/outage recovery and isolated backup restoration.

Exit: repeatable hosted acceptance covering authenticated access, fresh usable
distributions, explicit stale/unavailable behavior, history reproducibility,
recovery, backup restoration and measured service behavior. Agree service targets
from pilot requirements rather than publishing an unmeasured SLA.

## Phase 3 — One correct terminal integration

Local reference implementation: the existing `/dashboard` shared candle chart, with the versioned snapshot overlay
endpoint, shared probability evaluation, price-axis-aligned density, linear/log
scales, interval selection, quantile levels, provenance and explicit quality
states. See [local terminal reference](terminal-reference.md).
Hosting remains deferred by product direction; it does not block local work.

Initial reference scope: BTC, Deribit, one explicit expiry, using the existing
Lightweight Charts dependency. Confirm or change the actual integration target
with the first external design partner before building library-specific packaging.

- Version the partner response: snapshot identity, asset/denomination, source,
  expiry/settlement, model/measure, observation/recording/reference-price times,
  PDF/CDF, density units, quantiles, diagnostics and availability reasons.
- Reuse persisted fits and shared probability functions; no second fitter.
- Align the density profile with the chart price axis; support selected intervals
  and quantile bands, pan/zoom/resize, and defined logarithmic-axis semantics.
- Keep source, expiry and timestamps visible; clear superseded asset/expiry data.
- Keep partner service credentials server-side; enforce agreed access and usage.
- Document displayed-domain tail mass; do not normalize a cropped plot into an
  apparently complete distribution or fabricate data after a failed fit.

Exit: probabilities reconcile with the API within declared numerical tolerance;
axis and interaction tests pass; stale, expired, rejected and unavailable states
work; an external partner accepts the integration in its actual chart library.
Upstream display/redistribution rights and commercial scope are checked before
commercial delivery. A reference integration is an intermediate result, not this gate.

## Phase 4 — Paid usage validation

- Terminal pilot: measure integration effort, feature usage, freshness/reliability,
  support burden and willingness to continue paying.
- Research-team pilot: reuse fixed-contract questions, history and evidence exports;
  measure repeated research use and an export used in actual work.
- Treat the earlier $500/30-day research offer as a pricing hypothesis, not the
  terminal license price or evidence of a customer.

Exit: explicit paid continuation decision, or documented evidence to revise the offer.

## Phase 5 — Repeatable onboarding

Stabilize API versioning/deprecation, partner entitlements, historical exports,
usage reporting, integration documentation and support. Package a reusable SDK
only where partner integrations justify it; set pricing from requirements and costs.

Exit: a second customer can onboard without a bespoke rebuild.

## Phase 6 — Demand-led expansion

Expand assets, venues, expiry coverage and historical research according to
demonstrated workflows and sufficient input quality. Preserve probability-measure,
settlement and model-version distinctions.

Exit: expanded coverage improves customer workflows without weakening quality gates.

## Verification and release discipline

- `pnpm test`: unit/regression checks.
- `pnpm test:integration`: intelligence, pilot, brief and API suites, sequentially,
  against explicit isolated test services.
- `pnpm verify`: local release checks, including integration, types, lint, backend
  and dashboard builds, Prisma validation and whitespace checks.
- Hosted acceptance: separate environment-specific evidence, never inferred from
  local passing tests.
- Preserve existing changes; give each completed phase a scoped commit message.
  Review selected files and dependencies before staging; do not commit the entire
  existing working tree as a phase change.
