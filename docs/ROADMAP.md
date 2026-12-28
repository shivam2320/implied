# Implied roadmap

Research-first direction, updated 25 December 2026. Milestones are acceptance
gates, not delivery dates. [Product contract](../PRODUCT.md).

## Built locally

- Independent options collection, historical snapshots, input provenance,
  quality checks, collection diagnostics, monitoring and recovery groundwork.
- BTC options and Polymarket two-cutoff comparisons with consistent reporting eligibility; Polymarket additionally fixes the recorded contract set and resolution rules.
- Immutable research findings, private access, note/CSV/JSON exports and offline
  probability reproduction. [Backend details](research-findings.md).
- Existing dashboard chart overlay: a supporting visualization and local partner
  prototype. No external partner acceptance or SDK is established.
- Research-first dashboard and homepage, compact orange dark/light design, comparison
  controls, context, evidence inspection and saved-finding retrieval.
- Polymarket fixed-outcome history, event studies, market-input inspection and
  immutable Findings integration; history exports in CSV/JSON and a shared interactive chart.

### Positioning audit — 27 December 2026

The missing local workflow was prediction-market research beyond a current curve.
The new workspace closes history → exact-cutoff comparison → input inspection →
saved finding → reproducible note/data export. Chart price levels now hand off
directly into research; options findings also expose their original quote inputs.
Views are tabbed rather than stacked to keep the analysis workspace compact.

Recorded coverage remains a prerequisite, not a UI feature. Missing observations,
changed contracts, stale quotes and absent provenance remain explicit gaps.
Options IV/skew and cross-venue equivalence are not inferred for Polymarket.
Saved-question consolidation and hosting remain the separate gates below.

## Next acceptance gates

1. **Research workflow:** analyst compares two cutoffs, saves and exports a
   finding; a second analyst reproduces the figure. Test unavailable readings
   as well as successful comparisons. Local fixture checks do not establish
   live reporting-time coverage.
2. **Saved questions — deferred by request:** consolidate existing monitors and
   browser-local saves into one repeatable daily-note workflow.
3. **Hosted readiness — after local completion:** deploy migrations, verify
   dedicated access, continuous collection, cutoff-specific coverage, recovery,
   backups and applicable data-use rights before billing.
4. **Paid research validation:** qualify five desks; onboard three real questions
   per team. Test $500/team for 30 days. Target two paid teams, both active in
   three separate weeks, and one renewal. Measure time saved, actual report use,
   independent reproduction and reasons for failed readings.
5. **Demand-led delivery:** package a historical API when recurring exports
   demonstrate demand. Advance terminal integration only with engineering
   commitment and a paid rollout; derive any SDK from actual integration needs.

Additional venues, assets, portfolio tooling and causal decomposition follow
demonstrated demand and validated input/model coverage. Trading remains Shape's
scope; preserve the prototype without making it an Implied product milestone.

No hosted acceptance, paid demand, calibrated forecasting performance or
redistribution permission is implied by local implementation.
