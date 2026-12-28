# Implied

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users and purpose

First user: a derivatives analyst at a crypto research desk publishing recurring
BTC commentary. Buyer: the head of research. Implied helps prepare and verify the
numbers in a research note.

## Positioning

**See how Bitcoin risk is being repriced.**

Track the same price level and expiry over time, inspect the underlying market
data and export the numbers behind your next research note.

Start with BTC on Deribit, subject to usable coverage at the desk's reporting
cutoffs. Options-implied probabilities describe risk-neutral pricing, not
calibrated forecasts or trading recommendations. Context is descriptive; a
probability change alone does not establish its cause.

Commercial order: research workspace first; historical API packaging when repeated
exports establish demand; terminal integration when a partner commits engineering
time and a paid rollout. Existing chart overlays remain supporting visualizations.

Shape is the separate trading brand. Preserve existing trading prototype code;
keep its navigation separate from Implied's primary research workflow.

## Current workflow

Compare a fixed outcome at two UTC cutoffs → inspect probability, spot and
volatility context → save a frozen finding → export note/CSV/JSON → independently
reproduce the probability calculation. Both snapshot identities, observation and
recording times, quality and model evidence accompany the finding.

The backend and dashboard implement this workflow locally. Saved-question
consolidation is deferred; existing monitors are retained. Other source adapters
are exploratory capabilities, not evidence of continuous usable coverage.

## Pilot hypothesis

$500 per team for 30 days, up to 20 saved questions when that workflow is ready.
Qualify five desks and onboard three real questions per team. Proposed demand
gate: two pay, both use it in three separate weeks, and one renews.
Measure task time, actual note usage and independent reproduction. These are
targets, not customer results. Verify hosted access, fresh coverage, recovery
and data-use rights before billing.

## Design and delivery

- Reuse `/dashboard`; homepage at `/`. Contact: https://x.com/implied_live.
- Paired warm-dark (`#0D0C09`, `#171510`) and light (`#F2F1EB`, `#FFFFFF`) themes; orange accents.
- Geist Sans with Mono for evidence identifiers; chart-led hierarchy and quiet, grouped controls.
- Overview, Repricing and Findings are the primary research destinations.
- Overview leads with matched distributions, central implied ranges, fixed-level probability movers and an evidence-derived brief; volatility is supporting context.
- Historical research adds fixed-outcome probability paths, settlement-gated venue overlays, tenor-matched IV/skew percentiles and user-timestamped event studies. See [exploration methodology](docs/research-exploration.md).
- Polymarket has the same core research loop: fixed-price history, two-cutoff repricing, event studies, recorded quote/rule inspection, frozen findings and note/CSV/JSON exports. Historical comparisons require an unchanged contract set and model; they do not establish options/prediction-market settlement equivalence.
- Red/green communicate meaningful market movement, not decoration.
- Preserve explicit unavailable states and clearly label illustrative data.
- Finish locally first; hosting and commercial acceptance are separate gates.

See [capabilities](docs/CAPABILITIES.md), [roadmap](docs/ROADMAP.md) and
[research API](docs/research-findings.md).
