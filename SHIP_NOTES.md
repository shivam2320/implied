# Ship notes — near-expiry delta correction

**Status: staged for review. Not deployed, not pushed.**

## What changed

Two files, 26 insertions, 3 deletions.

Curve delta (bump-and-reprice) is measurably too steep close to expiry. It is now
multiplied by a smooth time-to-expiry factor:

```
corrected_delta = curve_delta × f(τ)
f(τ) = 1 − a · exp(−τ_hours / b_hours)      a = 0.2364,  b_hours = 10.13
```

- `src/analytics/sentimentCore/config.ts` — new `momentum.deltaTauCorrection { a, bHours }`
- `src/analytics/sentimentCore/momentum.ts` — new 4-line `tauCorrection()` helper, applied
  to the return value of `marketDelta` and `marketDeltaLogit`

`tauHours` was already on `MarketConstraint`, so there are no signature or call-site
changes. Nothing else was touched.

Scale applied: `f(0h)=0.764 · f(1h)=0.786 · f(6h)=0.869 · f(24h)=0.978 · f(72h)=0.9998`.

## How to disable

Set `a: 0` in `momentum.deltaTauCorrection`. `tauCorrection` then returns exactly `1` and
delta is bit-identical to the previous behaviour — verified across 33,018 real
contract-snapshots at a worst relative difference of `0.000e+0`, for both `marketDelta`
and `marketDeltaLogit`. Config-only revert: no code change, no logic redeploy.

## Evidence (held-out May–Jul 2026, never used in fitting)

| | before | after |
|---|---|---|
| near-expiry (<6h) real/curve ratio | 0.737 | **0.916** |
| far (≥1 day) ratio | 0.986 | 0.986 (max change 0.0072) |
| median \|ratio−1\| across cells | 0.127 | 0.110 |

Fitted on Sep 2025–Apr 2026. Refitting on the held-out window alone gives a = 0.2412,
b = 10.02h against a = 0.2364, b = 10.13h — ~2% drift, i.e. the defect is stable.

## What to watch after deploy

1. **Near-expiry momentum residual should get cleaner.** On 60-min windows, held-out,
   `corr(residual, ΔS)` at τ<6h moves from −0.192 to +0.038, and residual noise falls ~11%
   (sd 0.1325 → 0.1172). If the near-expiry residual still leans negative in live data,
   `a` is too small; if it flips clearly positive, too large.
2. **Far horizon should not move.** τ≥3 days sees `|f−1| < 0.02%`; τ≥1 day `< 2.2%`.
   Any visible change in ≥1-day momentum or volatility output is a red flag — nothing
   there should shift.
3. **Momentum z-scores near expiry will shift slightly** because the residual changes.
   The z-score normalises by trailing std, so expect a short re-baselining as the
   trailing window rolls over (`zWindowDays: 7`).

## Known-open, deliberately NOT addressed here

1. **Longshot-OTM offset.** Contracts at p<0.15 run at real/curve ≈ 0.73–0.79 at *every*
   tenor, including far from expiry. This is tenor-independent, so `f(τ)` does not touch
   it. It survived every curve reshape and every sticky-strike delta blend tested. Still
   open, needs its own fix.
2. **Near-certain ITM gets a slight over-nudge.** That bucket was already marginally above
   1.0 and the correction pushes it a little further: worst held-out cell 1.119 → 1.158.
   Accepted knowingly — the net across all cells improves.

Neither should be a surprise later.

## Do not tune `a` against the 5-minute residual

43% of 5-min windows contain no odds tick at all, so the residual stays negatively
correlated with ΔS at *any* delta (−0.28 → −0.13 at τ<6h even after the correction).
That is quote staleness, not delta error. Tuning against it would bake staleness into the
model. `a` and `b` were fitted using a staleness-immune level estimator; use 60-min
windows for any live sanity check.

## Re-check cadence

Re-fit `a` and `b` **quarterly**. The ratio has been stable across the two periods
measured, but it is a market-structure property (tick size, quoting cadence, maker
behaviour near expiry) and could shift. The fit is reproducible from `research/`:

```bash
npx tsx research/src/extract.ts ../polymarket-btc-dataset/data/exports \
    research/data/ladder_delta.csv 313 5
PYTHONPATH=research/src research/.venv/bin/python research/src/tau_final.py
```

Re-verify the shipped behaviour after any parameter change:

```bash
npx tsx research/src/verify_shipped.ts ../polymarket-btc-dataset/data/exports 6
```

## Verification run for this change

- typecheck: PASS · build: PASS
- test suite: **177/177 PASS** (173 existing + 4 new)
- kill switch (`a = 0`) identical to pre-change: PASS (0.000e+0, both functions,
  33,018 real contract-snapshots via `research/src/verify_shipped.ts`)
- far horizon untouched: PASS (τ≥1d max |f−1| 2.19%, τ≥3d 0.019%)
- only behavioural change is the scalar: PASS (corrected ÷ raw equals f(τ) to 1.4e-16)
- mutation check: deleting the multiplier from `marketDelta` fails 2 of the 4 new tests,
  so the suite genuinely guards the correction rather than passing vacuously

## Test coverage

`test/sentimentCore.deltaTauCorrection.test.ts` covers, via the exported deltas
(`tauCorrection` is module-private and stays that way):

1. `a = 0` reproduces the uncorrected formula **exactly** (strict equality) at
   τ = 0, 1, 6, 24, 72h, for both `marketDelta` and `marketDeltaLogit` — the revert path
2. `a = 0` implies f(τ) = 1 at every one of those horizons
3. shipped `a`/`b` give f(0)≈0.7636, f(24h)≈0.9779, f(72h)≈0.9998, monotone rising in τ
4. the correction damps near expiry and is inert (ratio within 1e-6 of 1) far out

## Reviewer notes

**The test suite is not tracked by git.** `.gitignore` line 9 is `*.test.*`, so all 37
`*.test.ts` files — the 36 pre-existing ones and the new kill-switch test — are ignored;
`git ls-files test/` returns only `helpers.ts`. The new test therefore runs locally but
will not land in the repo or any CI. This is pre-existing repo state, not something this
change introduced, and I did not alter it because the brief said to change nothing else
in `.gitignore`.

If the kill-switch test should actually protect the correction, one of these is needed:

```
!test/sentimentCore.deltaTauCorrection.test.ts   # just this test
!*.test.ts                                        # or restore the whole suite (37 files)
```

Worth deciding deliberately — the second option is the bigger question, since it means
the entire suite has been uncommitted for some time.
