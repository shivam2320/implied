# Implied: final-positioning review

Reviewed 25 December 2026 against the user's eight-page decision brief dated
24 December 2026 and the current working tree, including the uncommitted
dashboard-overlay integration.

This is a product and implementation assessment. No application changes, new
test runs, service startups, customer research or hosted verification were
performed for this review. Competitor and acquisition claims are taken from the
brief, not independently reverified here.

## 1. The product decision

**Implied helps a BTC research analyst repeat a fixed market-pricing question,
explain how its answer changed, and provide evidence another analyst can verify.**

The initial user is a derivatives analyst preparing recurring market commentary.
The buyer is the head of research. The buying reasons to test are preparation
time saved and confidence in published figures.

The unit of value is a reproducible research finding:

> For the same BTC threshold, expiry, settlement and model, the options-implied
> probability changed from A to B between these two reporting cutoffs. Here are
> the observations and limitations behind both numbers.

The distribution model, historical API, collection infrastructure and charts
support that finding. Their existence alone does not establish demand.

### Commercial order

1. Research workspace: replace one recurring task in a daily note.
2. Historical API: replace recurring exports/imports when customers request it.
3. Chart partnership: advance when a partner commits engineering resources and
   agrees a paid rollout; derive SDK requirements from that experience.

Start with BTC/Deribit as the proposed initial supported workflow. Verify usable
coverage at the chosen reporting times rather than equating an adapter with
reliable coverage. Keep the other adapters and research capabilities available
for later use without making them onboarding requirements.

Trading and execution belong to Shape. The existing prototype code can be
preserved while Implied's primary navigation and sales story become research-first.

### What the evidence does and does not establish

- The acquisitions support the importance of historical data, verification and
  risk workflows; they do not establish Implied's valuation or customer pricing.
- Competitors make the chart itself a weak differentiation claim. The workflow
  benchmark is recovering a real number from a desk's previous note.
- The $500/30-day offer is an experiment. The brief's five-team qualification,
  two paid teams, use in three separate weeks, and one renewal are proposed
  decision criteria, not achieved results or proof of market-wide demand.
- Descriptive options-implied probabilities include risk pricing. A probability
  increase does not by itself establish increased demand for protection, a
  physical-probability forecast, or a trading opportunity.

## 2. What is already built

| Capability | Current evidence | Implication for this positioning |
| --- | --- | --- |
| Fixed historical BTC series | `src/intelligence/service.ts:32–81` selects source, expiry and model; checks both observation and recording cutoffs | Directly reusable foundation for “what was available when the note was written” |
| Stored model reproduction | `src/intelligence/distributions.ts:43–53,94–109` exposes stored parameters, inputs, provenance and probability calculations | No new fitter is needed for the research workflow |
| Historical comparisons | `IntelligenceWorkspace.tsx:140–225` and `dashboard/lib/distributionHistory.ts` compare compatible saved observations and export evidence | Much of the numerical comparison already exists; the reporting workflow needs consolidation |
| Server-backed saved questions | `src/intelligence/monitors.ts`, `PilotBoard.tsx`, `PilotMonitor` | Fixed venue, expiry, settlement, model, price and operator; up to 20 per owner key |
| Change evaluation | `monitors.ts:15–23,36–57` computes percentage-point change and explicit unavailable/expired states | Reusable evaluation logic; currently reference-to-latest rather than a persistent daily-note series |
| Volatility research brief | `src/intelligence/brief.ts`, `OptionsBrief.tsx` | ATM IV, downside skew, matched historical changes, method descriptions, Markdown and JSON exports already exist |
| Collection reliability | Independent options queue, persisted source/expiry outcomes, rejection diagnostics, shared validation and reference-price provenance | Keep this work: an analyst's daily comparison depends on it |
| Operational groundwork | Monitoring, acceptance command, restore drill and retention documentation | Useful local engineering evidence; not proof of continuous hosted operation |
| Pilot access | Expiring/revocable dedicated keys and owner-isolated monitors | Enough to build on for a small assisted pilot; not individual team membership |
| Chart overlay | `ChartDensity.tsx`, `TradingViewPriceChart.tsx`, versioned overlay endpoint | Reusable secondary visualization and partner prototype; no longer the next commercial gate |
| Cross-market controls | `distributions.ts:56–90,112–123` preserves unknown Polymarket settlement identity and blocks incompatible comparisons | Correct boundary to retain |

Previous work included local unit/integration validation and a real collected-data
overlay check. Those are specific completed checks, not evidence of uninterrupted
collection across consecutive reporting days.

**Assessment: preserve the data engine. The main work is completing and
consolidating the research workflow, then proving it is useful.**

## 3. Concrete mismatches and gaps

### A. Product documents still prioritize a different buyer journey

`PRODUCT.md:19` explicitly makes chart licensing the next commercial direction.
`docs/ROADMAP.md` puts terminal integration before paid research validation.
That sequence conflicts with the final brief.

`PRODUCT.md:27` also still says the overlay is development work, despite the
implemented local prototype. The capability table combines a planned SDK with
the now-implemented local contract, making its status unclear.

Change the canonical documents to distinguish:

- Research workflow: immediate product priority.
- API: existing delivery capability, commercial packaging driven by research use.
- Overlay: implemented local prototype, external partner acceptance outstanding.
- SDK and broad integrations: conditional future work.
- Local completion, hosted acceptance and customer validation: separate evidence.

### B. The homepage promises breadth before the specific research outcome

`dashboard/components/landing/LandingPage.tsx:41–45` leads with “See the odds
behind crypto markets” and prediction markets plus options. Its primary contact
action is “Let's talk markets.”

Use the brief's final headline and explanation:

> See how Bitcoin risk is being repriced.
>
> Track the same price level and expiry over time, inspect the underlying market
> data and export the numbers behind your next research note.

Show the fixed-question, two-readings, evidence-export journey prominently.
Use a research-demo or pilot-conversation CTA. Keep synthetic demonstrations
explicitly labeled and distinguish them from collected observations.

The current black/orange visual identity can be retained; this does not require
a new landing-page design system or another application.

### C. The default research surface is close, but the central task is secondary

`IntelligenceWorkspace.tsx:43–73` already defaults to BTC, Deribit and a research
brief. That is a useful starting point.

However, the brief primarily organizes volatility metrics by expiry. The saved
monitor board is collapsed, and fixed-question probability comparisons sit deeper
in the explorer. `Dashboard.tsx:363` still puts Trade at the top of navigation.

The proposed default workspace should prioritize:

1. Saved research questions.
2. Changes since the selected prior note/cutoff.
3. Data availability and failed comparisons.
4. Open evidence / prepare note.
5. Contextual volatility metrics and deeper exploration.

Preserve existing research panels, but make them support this path. Move the Trade
entry out of Implied's primary research navigation as part of the Shape boundary;
do not delete or relocate execution code as an incidental cleanup.

### D. There are multiple independent versions of “the question”

The current interface contains:

- Server-persisted monitors in `PilotBoard.tsx`.
- Browser-saved questions in `ProbabilityChanges.tsx:25–43`.
- A transient probability question in `IntelligenceWorkspace.tsx:144`.
- Separate lower/upper chart bounds in `SnapshotPriceChart.tsx`.
- A monitor-creation form that initializes its own threshold from spot in
  `PilotBoard.tsx:9`.

An analyst can inspect one threshold, interact with another chart interval, and
create a monitor using a different initial price. Switching the selected
observation remounts the inspector and resets transient question state.

Make a server-backed saved question the canonical object. Carry its identity and
price/operator through the comparison, chart, evidence and export. Default prices
are appropriate when creating a question, not when reopening a saved one.

Consolidate browser-local saves through an explicit import/migration path, without
silently dropping them. Start with the existing above / at-or-below support.
Range questions can follow when the initial workflow requires them.

### E. “Since I saved/reset this monitor” is different from “since yesterday's note”

`monitors.ts:41–49` evaluates the latest available observation against the saved
baseline. `reset` overwrites the baseline ID. There is no stored daily-note
cutoff or append-only evaluation history in `PilotMonitor`.

The explorer and volatility brief already provide pieces of historical cutoff
selection. They are not yet a single repeatable saved-question reporting flow.

Add an explicit comparison record containing the question and both requested
cutoffs. Resolve and retain both actual snapshot IDs and their timestamps.
For example, “23 Dec 08:00 UTC vs 24 Dec 08:00 UTC” must not silently become
“a convenient older fit vs the latest reading.”

Keep the settlement fixed while time-to-expiry changes. Do not confuse this with
constant-maturity volatility metrics or silently roll an expired saved question
to a new contract.

### F. Historical inspection and publication eligibility need separate treatment

The historical probability path can return values with stale/expired flags.
`historyBlocker()` checks identity, terminal eligibility and fit usability, but
does not itself reject all freshness flags. `HistoricalProbability` displays
those flags alongside numeric changes.

That supports inspecting an old fitted distribution. It is insufficient by
itself for the brief's claim that both reporting readings passed the same
freshness and fit checks at their respective cutoffs.

Define one reporting-eligibility policy for the fixed-question comparison:

- Both readings available by their requested cutoffs.
- Same venue, model, settlement, expiry, measure and question.
- Freshness and usable-input checks at each reading's cutoff.
- Missing, stale, rejected, unknown and expired-at-cutoff reasons retained.
- No stale fallback or substitution presented as a valid daily change.

An archived published comparison should remain reproducible after its contract
expires. Evaluate its original cutoffs; today's expiration is not grounds to
erase yesterday's valid research result.

### G. Export exists, but the published finding is not a durable product object

We already have useful exports:

- Full snapshot/parameter JSON and historical probability-result JSON.
- Monitor CSV/JSON.
- Volatility-brief Markdown and evidence JSON.

They are separate artifacts. The monitor CSV omits both recording timestamps and
does not carry a complete pair of independently evaluated quality records.
The monitor UI explicitly tells the user to export before resetting its reference.

Create a versioned, saved comparison/note package that contains:

- The exact saved question, units, operator and settlement definition.
- Both requested cutoffs and resolved snapshot IDs.
- Both observed and recorded times and reference-price evidence.
- Both probabilities, percentage-point change, precision/rounding convention.
- Both quality states and the policy/evaluator version used.
- Model identity, underlying evidence references and interpretation limits.
- An evidence identifier another authorized analyst can reopen.

Generate the note sentence, CSV and JSON from the same saved comparison. Resetting
a monitor or changing the currently selected model must not rewrite a previously
published finding. Existing model parameters should be reused, not refitted.

### H. Context exists, but it needs to accompany the same saved finding

The explorer shows spot and quote changes. The brief shows ATM IV, 25-delta
put-minus-call IV and other descriptive metrics.

Bring the relevant context beside the saved probability change, using the same
snapshot pair where possible. Label unavailable context instead of substituting
unmatched observations.

Be precise: the current “put premium” is an IV difference in volatility points,
not a dollar price of insurance. If we add dollar protection cost, specify strike,
expiry, quantity, quote side and units.

Do not generate causal explanations such as “protection buying caused this”
from a probability increase alone. Source-specific decomposition requires
separate validation; the Polymarket research does not establish an options
attribution model.

### I. Reviewer workflow and demand measurement are incomplete

Current monitor ownership is by access key, not a team/user model. There is no
saved published-note/reviewer object in the inspected schema.

The first pilot does not require enterprise SSO or a broad collaboration suite.
It does require a practical authorized way for a second analyst to recover a
specific finding, without depending on the first analyst's browser-local state.
A complete export bundle can be an initial reproduction path.

`docs/paid-pilot.md` proposes manual check-ins rather than a usage collector.
Update the experiment to the final brief's criteria and record:

- Existing-process time versus Implied time for the same task.
- Repeat usage by week, exports actually used, and independent reproduction.
- Failed readings, manual corrections and their causes.
- Paid start, renewal decision and preferred delivery format.

Record unavailable data separately from voluntary non-use; otherwise a failed
feed can be misread as weak demand.

## 4. Keep, change and defer

| Keep | Change next | Defer |
| --- | --- | --- |
| Stored snapshots, inputs and historical cutoffs | Canonical positioning and roadmap sequence | Broad terminal integrations and reusable SDK |
| Fitter and probability evaluation | One saved-question workflow | Additional assets and venue expansion |
| Collection/audit/freshness/recovery work | Daily-cutoff comparison and eligibility | Continuous background notifications unless needed for the initial task |
| Volatility/context metrics | Immutable note/evidence package and reviewer recovery | Advanced causal decomposition |
| Fail-closed comparison semantics | Research-first navigation and buyer-facing copy | Full portfolio risk calculations |
| Existing overlay as optional supporting visualization | Pilot task benchmark and renewal measurement | Trading/execution product work under Implied |

The overlay work is reusable, but further chart polish should not displace the
saved-question-to-note workflow. Adding it to the Trade view is not a strategic
milestone under this final positioning.

## 5. Recommended implementation order

### 1 — Align the product contract and simplify the entry path

Update `PRODUCT.md`, roadmap, capability status, homepage copy and navigation.
Make saved research questions and changes since the prior note the central path.
Keep the existing dashboard.

**Acceptance:** a new analyst can identify the task, initial source and next
action without choosing among trading, multiple data products and duplicate
saved-question systems.

### 2 — Complete the fixed-question comparison

Reuse monitor identity and existing historical reads. Add two explicit reporting
cutoffs, shared eligibility, durable evaluation records and precise unavailable
reasons. Preserve the question across charts and observation changes.

**Acceptance:** a real local BTC/Deribit question can be evaluated at two cutoffs
without changing threshold, expiry, settlement or model; missing history produces
a clear failure rather than a substituted comparison.

### 3 — Make a finding publishable and independently recoverable

Save a versioned comparison/note; generate all export formats from it. Include
the contextual spot/volatility information that is supported by the observations.

**Acceptance:** a second analyst can recover both probabilities and the rounded
change from the exported/reopened evidence, without rebuilding the model, after
a monitor reset and after expiry. Verify late-arriving data, model changes and
missing evidence explicitly.

### 4 — Finish local end-to-end acceptance

Use multiple real reporting cutoffs, supplemented by deterministic fixtures for
gaps, stale inputs, failures and expiration. Check review/export usability, not
only numerical endpoint correctness.

**Acceptance:** one complete daily-note task works end to end and its limitations
are visible. Measure whether valid data actually exists at the required cutoffs.

### 5 — Hosted pilot readiness and demand test

Keep hosting deferred while completing the local product, as previously agreed.
Before billing, verify hosted access, dedicated credentials, collection,
cutoff-specific freshness, recovery and applicable data-use rights.

Qualify five relevant desks, onboard three real questions per team, compare
against their existing workflow, and apply the brief's proposed paid-use/renewal
criteria. Customer discovery can run alongside local implementation.

## 6. The next concrete product milestone

**One analyst saves a BTC/Deribit question, compares two daily cutoffs, exports a
note-ready finding, and a second analyst reproduces it from the same evidence.**

That is the next milestone to build toward. More charts, sources or generic API
features should be prioritized only when they remove a blocker in this workflow
or respond to a committed customer's delivery requirement.
