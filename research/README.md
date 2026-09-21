# research/

Offline analysis workspace. Nothing in here runs in production, and production never
learns it exists.

Current question: **is curve delta correct?** — measure the true price→odds slope from
historical data and compare it directly against what the production bump-and-reprice
delta predicts.

## The two isolation rules

**1. Dependency isolation.** `research/requirements.txt` holds heavy research deps
(pandas, numpy, scipy, scikit-learn, matplotlib, jupyter, pyarrow) and *only* those.
They are never added to `package.json` or any production requirement. Production runs
without a single thing from this folder.

**2. One-way imports.** `research/` MAY import the production curve-fit and
bump-and-reprice code, read-only, so we test the REAL delta rather than a re-implemented
copy of it. Production MUST NEVER import from `research/`, and must run fine if this
folder were deleted outright.

The one-way import is done by `src/extract.ts`, which imports:

- `fitBucket`, `modelQuote` from `src/analytics/sentimentCore/distribution.ts`
- `marketDelta`, `marketDeltaLogit` from `src/analytics/sentimentCore/momentum.ts`
- `defaultSentimentCoreConfig` from `src/analytics/sentimentCore/config.ts`

Nothing is copied. If the production fit changes, this analysis changes with it.

Isolation is structurally enforced on the TypeScript side too: the root `tsconfig.json`
`include` is `src/`, `prisma/`, `scripts/` — `research/` is outside it, so `npm run
build` and `npm run typecheck` never see this folder.

## Layout

```
research/
  requirements.txt   research deps only
  README.md          this file
  .gitignore         data/, *.parquet, *.csv, .ipynb_checkpoints/, __pycache__/
  data/              extracted ladders + curve deltas (gitignored, regenerable)
  src/               helpers — TS extractor (the one-way import) + Python analysis lib
  notebooks/         the analysis
```

TypeScript lives alongside Python here because the production fit is TypeScript. The
extractor is a thin bridge: it replays history through the real production fit and
writes a flat table; all statistics happen in Python.

## Running it

```bash
# 1. python env (research-only; never activate this for production work)
python3.12 -m venv research/.venv
research/.venv/bin/pip install -r research/requirements.txt

# 2. extract: replay history through the production fit, emit ladder + curve delta
npx tsx research/src/extract.ts ../polymarket-btc-dataset/data/exports \
    research/data/ladder_delta.csv 313 5

# 3. analyse (main run + three targeted diagnostics)
research/.venv/bin/python research/src/analysis.py
PYTHONPATH=research/src research/.venv/bin/python research/src/near_expiry_check.py
PYTHONPATH=research/src research/.venv/bin/python research/src/tau_window_check.py
PYTHONPATH=research/src research/.venv/bin/python research/src/moneyness_check.py
```

## Study 2 — does fattening the crash tail also fix curve delta?

`fit_variants.ts` is a RESEARCH COPY of the bucket fit. Production is untouched. It
re-uses production's mixture CDF, quote mapping, moment helpers and LM solver by import,
so the only thing that differs is what each variant is meant to change: the parameter
bounds and the least-squares residuals. `verify_baseline.ts` asserts the copy's
`baseline` reproduces production `fitBucket` parameter-for-parameter (it does: 0.000e+0
across 16,025 fits) — without that, every before/after number would be measuring copy
drift.

Variants: `A` loosen component-2 bounds · `B` downside skew anchor (−0.6) ·
`B2` same, 2.5× harder (−1.5) · `W` widen the vol anchor 1.5×, no skew.

Scoreboards: `tail_audit.py` (PIT/coverage vs realized outcomes) and
`delta_variant_check.py` (measured price→odds slope ÷ curve delta).

Two traps specific to this study:

* **PIT clustering.** Every snapshot of one event shares a single realized `S_T`, so the
  effective sample size is the number of EVENTS (313), not snapshots. The extractor
  emits at most one row per (event, horizon, variant) and all CIs bootstrap over events.
* **Per-variant filtering.** The delta check's "predicted move clears one tick" filter
  must be defined by the BASELINE delta for every variant. Filtering each variant on its
  own delta lets a large-delta variant admit smaller BTC moves — which are more
  quantization-attenuated — and score artificially low.

## Study 3 — is the delta over-steepness caused by sticky-moneyness?

`delta_blend.ts` is a RESEARCH COPY of `marketDelta`. Production's is untouched.
`verify_blend.ts` asserts `blend(1,1)` equals production exactly (it does, 0.000e+0).

The blend lets the two mixture components slide by different fractions of the spot move:
`(wCalm, wWide)`, where `(1,1)` is production sticky-moneyness and `(0,0)` is fully
sticky-strike. Three things established before running anything expensive:

* The **one-parameter slide is a pure scalar** (p95 deviation 3.7e-3 from `w·delta`). It
  can rescale delta but never reshape it across strikes, so it can only work if the
  measured ratio is constant. It is not (required w ranges 0.73–1.07 at ≥1 day alone).
* The **component blend is NOT linear** in `(wCalm, wWide)` (worst 3.4e-1), so each grid
  point must be computed directly rather than combined from two pure component deltas.
* Fully sticky-strike means delta = 0, which matters for the trap below.

**The trap: variant-dependent row dropping.** Anchoring the wide component drives delta to
exactly zero for strikes priced entirely by it (longshot OTM, near-certain ITM). A
`delta > MIN_DELTA` guard then silently drops those rows from the blend's regression while
production keeps them — survival is only ~42–45% in the near-expiry corners, so the blend
gets scored on an easier subset. `blend_fair.py` re-scores both models on strictly common
rows. Any comparison that does not do this overstates the blend.

**Judge the pattern, not the average.** The blend improves median |ratio−1| (0.155→0.117)
while *widening* the spread across cells (+30% range, +20% sd). A level shift that helps
the middle and breaks the previously-correct cells is not a fix; the dispersion number is
the one that answers the question.

## Study 4 — the near-expiry delta correction (the one surviving fix)

`corrected_delta = curve_delta x f(tau)`, `f(tau) = 1 - a*exp(-tau/b)`, a=0.2364,
b=10.13h. Fitted Sep 2025-Apr 2026, validated on held-out May-Jul 2026. See
`PROPOSED_PATCH.md` for the config-ready change (NOT applied to production).

Scripts: `tau_correction.py` (fit + validate), `tau_final.py` (the shipped form),
`residual_check.py` (downstream), `tau_moneyness.py` (rejected moneyness variants).

Three traps this study hit, all of which produced confident-looking wrong answers first:

* **Demean within (contract x tau bin), never over a contract's whole life.** logit(p)
  carries a huge deterministic decay toward +-inf as tau -> 0; one linear ln(tau) control
  cannot absorb it across a full life, so near-expiry deviations end up dominated by decay
  and the fitted ratio collapses (0.23 at 1-2h against a known ~0.69).
* **Separate the two defects before fitting.** The raw ratio grid mixes the near-expiry
  decay with a tenor-independent per-moneyness offset (longshot OTM ~0.79 even at 4-8d).
  Fitting one function to both makes the moneyness form collapse to nonsense (0.057
  correction at ATM where 0.324 is needed) and drives the tau scale to its bound.
  Normalise each moneyness bucket by its own far-tenor level first; then the moneyness
  term correctly fits to zero.
* **Never tune against the 5-min residual.** 43% of 5-min windows have no odds tick, so
  the residual stays negatively correlated with dS at any delta. Tuning `a` there would
  bake quote staleness into the model. Use 60-min windows.

## Two measurement traps (both bite hard here)

**1. Tick quantization + quote staleness attenuate every difference-based slope.**
`yes_mid` is quoted on a 1-cent grid and the book does not requote every minute. 43% of
5-min windows show *no odds tick at all*. Consequences:

* A median-based robust estimator (Theil-Sen) collapses to exactly 0 once >50% of
  responses are zero. Use **Huber** — tick rounding is symmetric so a mean-type
  estimator stays unbiased, and Huber still discards news outliers.
* Difference-based slopes are attenuated: the measured ratio climbs 0.43 (5-min) →
  0.94 (240-min) purely as staleness washes out. The market-reacts-fast prior does
  **not** hold at the granularity of these mid quotes, so the measurement window very
  much *is* a confound. `analysis.py` runs a window scan to expose this.
* Headline therefore uses a **level** estimator: `logit(p) ~ btc_close + ln(tau)`, which
  is staleness-immune, with `ln(tau)` controlling for time decay.

**2. Near expiry, curve delta is not constant within a cell.** Within-cell delta
dispersion (IQR/median) is 0.61 at 3d+ but 1.72 at 1-6h and 5.69 at <1h, so comparing a
single per-cell regression slope against the cell's *median* delta is meaningless there.
Near-expiry numbers must come from an estimator that scales each observation by its own
point-in-time delta (`near_expiry_check.py`, `tau_window_check.py`).

## Data

Source: `../polymarket-btc-dataset/data/exports` — per-minute Polymarket "BTC above $K
on <date>" ladders joined to BTC OHLCV. One CSV per expiry event.

Per-minute ladder columns used: `ts, strike, yes_mid, btc_close, minutes_to_expiry,
log_moneyness`. The extractor adds `curve_delta` (probability per $1) and
`curve_delta_logit` (logit per $1) from the production fit, point-in-time.

Note: `scripts/replay-fit.ts` in production parses these CSVs by **positional index**
against an older column layout and is stale w.r.t. the current header. The extractor
here parses by header name instead. That is a production bug, not a research one — it is
left untouched, and flagged only.

## Study 5 — frozen-surface exact repricing and pass-through

`extract_counterfactual.ts` compares the shipped current-fit linear delta with a
point-in-time previous-fit linear delta and a finite-move exact reprice. The output is
gzip-compressed because the full common replay exceeds the host's 4 GiB single-file
limit. `counterfactual_validation.py` fits pass-through only on the pre-May training
period and scores the untouched May–July holdout with event-clustered bootstrap CIs.

See [`COUNTERFACTUAL_VALIDATION.md`](COUNTERFACTUAL_VALIDATION.md) for commands, the
locked result, failed production gates, and required next data collection.

## Study 6 — event-time quote collection and response kernels

The next phase records every distinct polled CLOB event in `ClobQuoteObservation`,
separating the exchange timestamp, local HTTP receipt, and database persistence clocks.
Bid-side and ask-side depth are retained separately. Coinbase spot samples use their
actual HTTP receipt time. This is shadow data: live residual/momentum is unchanged.

```bash
# Export quote, spot and prior-fit streams.
pnpm exec tsx research/src/export_event_time.ts research/data/event_time BTC 2026-09-01

# Fail-closed data-readiness gate.
research/.venv/bin/python research/src/event_time_readiness.py \
  research/data/event_time research/data/event_time.readiness.json

# Estimate cumulative 1/2/5/15/30/60-minute response only after readiness passes.
research/.venv/bin/python research/src/event_time_response.py \
  research/data/event_time research/data/event_time.response.json
```

The response study uses the latest prior exact-settlement fit, exact frozen-surface
repricing, and the existing tau correction. It supports terminal HIT_PRICE, PRICE_RANGE,
and officially anchored UP_DOWN contracts. Touch/dip contracts remain excluded.

Initial collection smoke test: 462 BTC quote rows across 160 markets; 100% valid books,
100% exchange timestamps, zero duplicate event keys, 2.9s median source latency, 100%
spot matching within 90s, and 16.3s p99 spot offset. The estimator correctly remains
locked because only 41 minutes of data exist; promotion requires >=100k quotes and 28
days in addition to the quality gates.
