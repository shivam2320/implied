# Implied Dashboard: Complete Reading Guide

This guide follows the dashboard in exactly the same order and uses exactly the same labels as the interface.

For every unique metric, it explains:

1. The question the metric answers.
2. The source data used.
3. The calculation in plain language.
4. A worked example.
5. How a trader can use it.
6. What the metric does not prove.

All numbers in the examples are illustrative. The dashboard measures what is implied by available Polymarket prices. It does not know the future, identify guaranteed trades, or prove that any wallet has private information.

---

# Before reading any metric

## What the model is doing

Polymarket usually does not offer one contract that directly says:

> BTC has a 63% chance of settling between $90,000 and $105,000.

Instead, it offers separate contracts such as:

- Will BTC finish above $90,000?
- Will BTC finish above $95,000?
- Will BTC finish above $100,000?
- Will BTC finish below $105,000?
- Will BTC finish inside a price range?
- Will BTC touch a price before expiry?

The dashboard first identifies what each contract actually means. A contract about **finishing above** a price is a terminal event. A contract about **touching** a price is a barrier event. They are not interchangeable.

For every usable contract, the system records:

- Best bid
- Best ask
- Midpoint probability
- Nearby order-book depth
- Spread
- Quote age
- Exact settlement timestamp
- Event type and strike

The current midpoint is:

    midpoint = (best bid + best ask) / 2

## What “market weight” means

The model does not trust every market quote equally.

Imagine two contracts:

- Contract A has $20,000 of nearby orders, changed a few seconds ago and has a one-cent spread.
- Contract B has $100 of nearby orders, has not changed for three hours and has a three-cent spread.

Both contracts produce a midpoint, but treating them as equally reliable would allow Contract B's weak quote to move the fitted distribution as much as Contract A's stronger quote.

The system therefore calculates a **weight** for every selected market. Weight means:

> How strongly this market's probability is allowed to influence the fitted distribution.

Weight is calculated by this application. Polymarket supplies the order-book data used to calculate it; Polymarket does not supply the final weight.

### Depth factor

The system measures dollar depth within approximately one cent of the current market price:

    depth factor = min(1, depth within 1 cent / $7,500)

Examples:

| Depth within 1 cent | Depth factor |
|---:|---:|
| $750 | 0.10 |
| $3,750 | 0.50 |
| $7,500 | 1.00 |
| $20,000 | 1.00 |

Depth above $7,500 does not increase this factor further. This prevents one extremely deep market from receiving unlimited influence.

### Freshness factor

The system calculates the age of the quote from its last book-update timestamp:

    freshness factor = exp(-quote age in hours / 4)

Examples:

| Quote age | Approximate freshness factor |
|---:|---:|
| Just updated | 1.00 |
| 1 hour | 0.78 |
| 2 hours | 0.61 |
| 3 hours | 0.47 |

A quote at least four hours old is excluded before fitting, even though the mathematical decay factor would not yet be zero.

### Spread factor

The spread is:

    spread = best ask - best bid

The spread factor is:

    spread factor = max(0, 1 - spread / 0.04)

Examples:

| Bid / ask | Spread | Spread factor |
|---|---:|---:|
| 0.49 / 0.50 | 0.01 | 0.75 |
| 0.48 / 0.50 | 0.02 | 0.50 |
| 0.47 / 0.50 | 0.03 | 0.25 |
| 0.46 / 0.50 | 0.04 | 0.00 |

A four-cent spread reaches zero weight and is excluded. A tight spread receives more weight because its midpoint is more precisely located.

### Final market weight

    market weight
    = depth factor
    × freshness factor
    × spread factor

Worked example:

- Depth within one cent: $3,750 → depth factor 0.50
- Quote age: one hour → freshness factor about 0.78
- Bid/ask: 0.48/0.50 → spread factor 0.50

Therefore:

    weight = 0.50 × 0.78 × 0.50 = 0.195

Suppose another market has weight 0.78. The second market has four times as much influence because:

    0.78 / 0.195 = 4

The model minimizes weighted probability disagreement. An error of five probability points in a weight-0.80 market matters much more than the same error in a weight-0.10 market.

Weight is relative. A value such as 0.20 cannot be judged alone; it must be compared with the other selected market weights.

The model then finds one probability distribution that best explains all selected markets for the **same exact settlement**. The main model is a two-component lognormal mixture. A simpler single-lognormal model can be used when the larger model is not sufficiently supported.

The fitting objective primarily minimizes the weighted squared difference between model probabilities and debiased market probabilities. It also contains a small width penalty toward the time-scaled reference dispersion. That penalty stabilizes poorly identified fits; it means the fitted width is informed mainly by the markets but is not estimated with no external width anchor at all.

Once that distribution exists, the dashboard can answer questions that no single contract directly answers, such as:

- What is the middle implied settlement price?
- What price range contains 50% or 90% of implied outcomes?
- What is the probability of finishing above an arbitrary price?
- Is more probability concentrated in the downside or upside tail?

Every fitted metric depends on this chain:

    market semantics
    → usable order books
    → weighted probabilities
    → exact-settlement distribution
    → displayed metric

If an earlier step is weak, later metrics must be interpreted cautiously.

## Observed, derived and fitted

### observed

Taken directly from a source. Examples are spot price, bid, ask, depth and holder position value.

### derived

Calculated from other values. Examples are percentage change, concentration and holder allocation.

### fitted

Read from the canonical probability distribution. Examples are Crowd-implied median, expected ranges and P(finish > spot).

“Fitted” does not mean “predicted with certainty.” It means the value is implied by a model fitted to current market prices.

## Terms and notation used throughout this guide

### CDF

CDF means cumulative distribution function. At price K:

    CDF(K) = fitted probability of settling at or below K

Therefore:

    1 - CDF(K) = fitted probability of settling above K

### P05, P25, P50, P75 and P95

These are percentile prices:

- P05: 5% of fitted probability is below this price.
- P25: 25% is below.
- P50: 50% is below; this is the Median.
- P75: 75% is below.
- P95: 95% is below.

### Probability point or pp

A move from 40% to 55% is +15 probability points, written +15pp. It is a 37.5% relative increase, but probability dashboards normally use points to avoid confusion.

### Terminal

Where BTC finishes at the exact settlement time.

### Barrier or touch

Whether BTC reaches a level at any time before settlement. It is about the price path.

### AUM

Assets under management in this dashboard means current covered position value. In Holder Positioning it is not the wallet's total wealth and not necessarily original cash invested.

### Reference annualized dispersion

This is the external volatility anchor used by Distribution drift, Dispersion gap and the fit's width-stabilization penalty.

The system resolves it in this order:

1. At-the-money options implied volatility for the asset and remaining maturity, when available.
2. Realized volatility, when options IV is unavailable.
3. The configured fallback, currently 60% annualized, when neither source is available.

The dashboard currently does not put the chosen source beside every metric. Treat comparisons with this anchor cautiously when its provenance is not visible.

### RMSE

Root mean squared error. It summarizes typical model-versus-market probability disagreement while penalizing larger errors more strongly.

### HHI

Herfindahl-Hirschman Index:

    sum of squared shares

It is near 1 when one item dominates and becomes lower as influence spreads across more items.

### exp, ln and sqrt

- **exp(x):** the exponential function; used for smooth freshness decay.
- **ln(x):** natural logarithm; used to compare proportional prices and compress very large activity values.
- **sqrt(x):** square root; used in time scaling and RMSE.

---

# Shared context bar

## Asset

The asset being analysed. The current dashboard is primarily scoped to BTC.

## Exact settlement

The precise time at which the selected contracts resolve.

If the selector says:

> September 29, 2026, 9:30 PM · daily · 8 markets

the dashboard is using a distribution fitted specifically for that timestamp. The eight markets are the selected constraints in that fit. They are not necessarily every BTC market in the database.

Why this matters: a contract resolving at 9:30 PM and one resolving at midnight do not describe the same event. The dashboard does not silently combine nearby expiries.

## Fit observed

When the current canonical fit was created.

Example:

- Exact settlement: tomorrow at 9:30 PM
- Fit observed: today at 7:45 PM

The first is the future resolution time. The second tells you how fresh the displayed analysis is.

## Model

The model version used to create the fit. Keep this visible when comparing saved results because a model-version change can alter values even if market prices are similar.

## Canonical fit

**Available** means an exact-settlement distribution passed the configured identification and quality gates.

**Unavailable** does not mean the market is balanced or has zero probability. It means the system could not produce an acceptable fit from the available inputs.

---

# 1. Overview

## Exact-settlement snapshot

This section gives the shortest summary of the selected settlement.

## P(finish > spot)

### Question answered

What probability does the fitted distribution assign to BTC finishing above the spot price recorded when the fit was created?

### Inputs

- The canonical fitted distribution
- The spot price stored with that same fit

### Logic

The fitted CDF answers: “What probability is below this price?”

Therefore:

    P(finish > spot) = 1 - CDF(fit-time spot)

### Worked example

Suppose the fit-time spot is $94,000.

The fitted distribution assigns:

- 37% probability at or below $94,000
- 63% probability above $94,000

The dashboard displays:

> P(finish > spot): 63%

### How to use it

Use it as a directional summary for this exact settlement. It is especially useful when compared with:

- Crowd-implied median
- 5% tail skew
- Holder outcome allocation
- Earlier values for the same settlement

### What it does not mean

- It does not mean BTC will rise by 63%.
- It does not mean an Above contract is cheap.
- It does not mean the model has historically been correct 63% of the time.
- It does not use the latest spot unless the fit itself is also latest.

## Crowd median

### Question answered

What price divides the fitted settlement distribution into two equal halves?

### Inputs

The complete canonical fitted distribution, not one individual market.

### Logic

The model searches for the price where cumulative probability equals 50%:

    CDF(crowd median) = 50%

### Worked example

If the Crowd median is $96,000:

- 50% of fitted probability is below $96,000
- 50% is above $96,000

If spot is $94,000, the dashboard also shows:

    ($96,000 / $94,000 - 1) × 100 = +2.13%

### How to use it

- Compare the centre of market pricing with spot.
- Track how the centre moves after new information.
- Compare the centres of different settlements in Implied Term Structure.

### What it does not mean

- It is not the only “most likely exact price.” A continuous distribution assigns almost no probability to one exact number.
- It is not necessarily the average terminal price.
- A median above spot does not guarantee positive expected profit from bullish contracts.

## Spot

The observed spot reference saved with the fit.

The standalone spot-price client uses the configured USD spot endpoint, which defaults to Coinbase's public asset-USD spot endpoint. The crucial display rule is that fitted metrics use the value persisted with that fit; they do not silently substitute the browser's newest price.

It anchors:

- P(finish > spot)
- Crowd median versus spot
- Distribution drift
- 5% tail skew
- 1σ downside P
- Downside Distribution Tail thresholds

When comparing historical fits, remember that the stored spot can change between observations.

## Crowd-implied median

This card repeats Crowd median and shows its percentage difference from Spot. It is not a separate metric.

## P(finish > spot)

This card repeats the snapshot probability described above.

## 50% expected range

### Question answered

What central price interval contains half of the fitted terminal outcomes?

### Inputs

The complete fitted terminal-price distribution.

### Logic

The lower edge is the price where the CDF reaches 25%. The upper edge is where it reaches 75%.

    lower edge = P25 price
    upper edge = P75 price

This leaves:

- 25% below the range
- 50% inside the range
- 25% above the range

### Worked example

Suppose the dashboard shows:

> 50% expected range: $90,000–$100,000

That means:

| Settlement region | Fitted probability |
|---|---:|
| Below $90,000 | 25% |
| $90,000 to $100,000 | 50% |
| Above $100,000 | 25% |

The range width is $10,000. If it later widens to $88,000–$103,000, the centre may be similar while uncertainty has increased.

### How to use it

- Describe the market’s central settlement zone.
- Compare uncertainty before and after an event.
- Compare range width across historical snapshots.
- See whether a strike lies inside or outside the central mass.

### What it does not mean

- It is not the probability that BTC stays inside the range throughout the period.
- It does not say that prices inside the range are equally likely.
- It is not a guaranteed trading range.
- It does not mean the two endpoints are support and resistance.

## 90% expected range

### Question answered

What wide terminal-price interval contains 90% of the fitted probability?

### Inputs

The same canonical distribution used by the median and 50% expected range.

It is not produced by taking spot and adding an arbitrary percentage. It is read from the fitted distribution whose shape is constrained by multiple market prices.

### Exact logic

The model has a cumulative distribution function, or CDF. For any price, the CDF tells us how much probability lies below that price.

The system numerically finds:

    lower edge: the price where CDF(price) = 5%
    upper edge: the price where CDF(price) = 95%

These are called P05 and P95.

The probability is divided as follows:

| Settlement region | Fitted probability |
|---|---:|
| Below P05 | 5% |
| Between P05 and P95 | 90% |
| Above P95 | 5% |

### Worked example

Assume:

- Spot at fit time: $94,000
- P05: $78,000
- Crowd median: $96,000
- P95: $115,000

The dashboard displays:

> 90% expected range: $78,000–$115,000

This means the fitted distribution assigns:

- 5% probability of settling below $78,000
- 90% probability of settling from $78,000 through $115,000
- 5% probability of settling above $115,000

It does **not** mean every price inside the interval has the same chance. The density chart might place much more probability around $94,000–$100,000 than near either edge.

It also does not mean there is a 90% chance BTC never leaves this range before settlement. BTC could trade at $120,000 intraday and later settle at $100,000; that outcome is still inside the terminal range.

### What can make it wider?

- Threshold markets pricing more tail probability
- Greater disagreement about terminal price
- A longer time until settlement
- Changes in high or low strike probabilities
- A mixture fit detecting more than one plausible outcome region

### What can make it narrower?

- Markets concentrating probability around a smaller settlement region
- Less time remaining
- Tail contracts moving toward very low probabilities

### How to use it

- Build broad terminal scenarios.
- Identify whether a proposed settlement price is central or extreme.
- Compare risk across time using both endpoints, not only the width.
- Compare the current interval with Distribution History.
- Read it together with Downside Distribution Tail for severity below the lower edge.

### What it does not mean

- It is not a guarantee.
- It is not a path range.
- It is not automatically a statistically validated 90% forecast interval; historical 90% coverage in Data Quality tells you whether realised outcomes have actually landed inside it at the expected rate.
- It is not symmetrical around spot or the median.
- P05 and P95 are probability boundaries, not predicted support and resistance.

## Implied dispersion

### Question answered

How wide is the fitted terminal distribution after adjusting for time remaining?

### Inputs

- Dispersion of log terminal price under the fitted distribution
- Years remaining until settlement

### Logic

    annualized dispersion
    = terminal log-price dispersion / square root of years remaining

The square-root-of-time conversion makes different maturities more comparable.

### Worked example

Suppose terminal log-price dispersion is 4% and 0.01 years remain:

    4% / sqrt(0.01) = 40%

The displayed 40% is an annualized comparison value. It does not say BTC is expected to move 40% before this short settlement.

### How to use it

- Compare uncertainty across settlements.
- Detect whether uncertainty is expanding or contracting.
- Compare fitted width with the reference anchor through Dispersion gap.

### What it does not mean

- It has no bullish or bearish direction.
- It is not directly an options IV quote.
- It is not the expected percentage move by settlement.

## Fit diagnostics

This compact card displays Fit error and the number of fitted markets. Read its detailed components under Fit & Coverage.

## MARKET READ → What Polymarket Implies

This panel converts existing metrics into sentences. It does not run another model.

- **Crowd-implied median:** uses the fitted median.
- **Implied 90% range:** uses P05 and P95.
- **Finish above spot:** uses the fit-time spot and fitted CDF.
- **Distribution shift:** uses the first available comparison, preferring 4h, then 24h, 1h and 7d.
- **Downside tail:** uses the first configured downside threshold, preferring 5% when available.

## CHANGE & POSITIONING → What Changed

### Median now

The latest Crowd-implied median for the selected exact settlement.

### Baseline timestamp

The actual historical fit selected for the requested window. The system looks for the latest point at or before the target time and rejects it if it is too far from that target.

### Median then

The Crowd-implied median in the accepted baseline fit.

### Change

    (Median now / Median then - 1) × 100

Example: $96,000 now versus $94,000 then produces +2.13%.

### Daily rate

    median percentage change / actual elapsed days

This normalizes an observed past change. It is not a forecast for the next day.

### Availability

If there is no sufficiently close baseline, the comparison is unavailable. The system does not replace it with a nearby settlement or a much newer point.

## CHANGE & POSITIONING → Holder Snapshot

### Outcome allocation

The side with the most covered holder AUM:

    leading outcome AUM / total Above and Below AUM

### Large-holder allocation

Whale and dolphin AUM are combined, then the leading side is shown:

    leading large-holder side AUM / total large-holder AUM

Large describes position size, not intelligence.

### Holder smart score

The side with the highest available AUM-weighted wallet Smart Score. It is historical wallet-performance evidence, not the current event probability.

### Top-five concentration

The five largest displayed holder-side positions divided by all covered AUM. A high value means allocation may be driven by very few rows.

### Snapshot freshness

Holder-derived values are hidden when their snapshot is stale. Freshness does not guarantee complete market coverage; also inspect the included/eligible count in Holder Positioning.

## RELIABILITY → Fit & Coverage

## Strike coverage

### Question answered

Does the distribution have useful strike evidence both below and above Spot, or is almost all of its evidence on only one side?

This matters because a model cannot reliably describe directional balance when, for example, it sees many strong Above-spot thresholds but almost nothing below Spot.

### First: what is a strike?

A strike is the price threshold named by a market.

If Spot is $100,000:

- “Will BTC finish above $90,000?” has a $90,000 strike below Spot.
- “Will BTC finish above $110,000?” has a $110,000 strike above Spot.
- A range market uses the midpoint of its lower and upper strikes for this coverage calculation.

### Second: markets are counted by weight, not by count

Suppose there are five markets above Spot and five below. That does not automatically mean coverage is balanced.

If the five below-Spot markets are stale, thin and wide, their combined weight might be much smaller than the five above-Spot markets. Strike coverage uses the calculated market weights described earlier.

### Third: the system builds two weight totals

For each usable constraint, the representative strike is compared with Spot.

- More than 2% above Spot: its weight goes into the **above total**.
- More than 2% below Spot: its weight goes into the **below total**.
- Within 2% of Spot: its weight goes into **both totals** because an at-the-money market directly helps locate the centre from either side.

UP_DOWN markets also sit at Spot and count toward both totals.

This “within 2% counts twice” rule is important. Strike coverage is not simply the sum of all original weights split into two buckets.

### Worked example without an at-the-money market

Assume Spot is $100,000:

| Strike | Position relative to Spot | Market weight | Added to |
|---:|---|---:|---|
| $90,000 | Below | 0.20 | Below |
| $95,000 | Below | 0.30 | Below |
| $105,000 | Above | 0.60 | Above |
| $110,000 | Above | 0.90 | Above |

Totals:

    below total = 0.20 + 0.30 = 0.50
    above total = 0.60 + 0.90 = 1.50
    combined coverage total = 0.50 + 1.50 = 2.00

The calculation deliberately uses the weaker side:

    Strike coverage
    = min(above total, below total)
      / (above total + below total)

Therefore:

    min(1.50, 0.50) / 2.00 = 0.25 = 25%

The dashboard shows 25%. The fit has evidence on both sides, but the above-Spot side has three times as much weight.

### Worked example with a near-Spot market

Keep the previous markets and add:

| Strike | Position relative to Spot | Market weight | Added to |
|---:|---|---:|---|
| $101,000 | Within 2% | 0.50 | Above and Below |

New totals:

    below total = 0.50 + 0.50 = 1.00
    above total = 1.50 + 0.50 = 2.00

Coverage becomes:

    min(2.00, 1.00) / 3.00 = 33.3%

The near-Spot market improved coverage because it helps anchor the centre of the distribution.

### Why does the calculation use the weaker side?

Suppose:

    above total = 2.00
    below total = 0

There may be excellent upside markets, but there is no direct below-Spot strike evidence. The calculation is:

    min(2.00, 0) / 2.00 = 0%

Counting only the total number or total weight would hide this one-sidedness.

### Why is 50% the maximum?

The maximum occurs when both sides have exactly equal weight:

    above total = 1
    below total = 1

Then:

    min(1, 1) / (1 + 1) = 1 / 2 = 50%

So the scale means:

| Displayed Strike coverage | Meaning |
|---:|---|
| 0% | Completely one-sided evidence |
| 5% | Extremely unbalanced |
| 15% | Minority side has enough weight for full drift/skew scaling under the current rule |
| 25% | Useful evidence on both sides, but still unbalanced |
| 40% | Strongly balanced |
| 50% | Perfect balance, the mathematical maximum |

The current name can be misleading because most percentages are expected to reach 100%. A clearer name would be **Strike balance**, but the dashboard currently calls it **Strike coverage**.

### Connection to Distribution drift and 5% tail skew

The dashboard reduces those two directional metrics when Strike coverage is weak:

    coverage factor = min(Strike coverage / 15%, 1)

Examples:

| Strike coverage | Coverage factor applied to drift and skew |
|---:|---:|
| 0% | 0 |
| 5% | 0.33 |
| 10% | 0.67 |
| 15% or more | 1.00 |

If raw Distribution drift is +0.60σ but Strike coverage is only 5%:

    displayed drift = +0.60σ × 0.33 = approximately +0.20σ

The dashboard intentionally weakens the directional claim because the strike evidence is one-sided.

### How to use it

Use Strike coverage to answer:

> Do I have enough two-sided strike information to take Distribution drift and 5% tail skew seriously?

- Higher balance makes those directional measurements better supported.
- Low balance tells you that the fitted centre or tail comparison relies heavily on one side of the ladder.
- Read it together with Effective markets, Weight concentration and Fit error.

### What it does not tell you

- It is not the percentage of all Polymarket contracts collected.
- It is not the percentage of strikes that exist.
- It is not overall data completeness.
- It is not market liquidity.
- It is not model accuracy.
- It does not say whether BTC is bullish or bearish.
- A value above 15% does not mean the whole distribution is reliable; it only means drift and skew are no longer reduced by this particular balance guard.

## Fit error

### Question answered

How far, on average, are fitted probabilities from the included market probabilities?

### Inputs and logic

For every included market the system has:

- The debiased market probability used as a fit constraint
- The probability produced by the fitted distribution for the same event
- The market's calculated weight

The difference between fitted and market probability is called a residual. Fit error combines all residuals:

    sqrt(
      sum(weight × probability difference²)
      / sum(weight)
    )

Squaring prevents positive and negative differences from cancelling. Weight makes a liquid, fresh, tight market matter more than a weak quote. Taking the square root returns the result to probability units.

### Worked example

Assume three constraints:

| Market | Market probability | Fitted probability | Residual | Weight |
|---|---:|---:|---:|---:|
| A | 60% | 62% | +2pp | 0.80 |
| B | 40% | 35% | -5pp | 0.40 |
| C | 20% | 30% | +10pp | 0.05 |

Market C has the largest raw disagreement, but its very small weight limits its effect on Fit error. Market A matters most because it has the largest weight.

An RMSE of 0.03 is roughly three probability points of weighted error.

### How to use it

- Compare fit coherence across snapshots.
- Treat a rising value as evidence that one distribution is struggling to explain the selected constraints.
- Inspect Largest residual to find whether the error is broad or caused by one market.
- Read it with Effective markets and Weight concentration; a tiny error based on one dominant market is not broad evidence.

### What it does not tell you

- It does not measure realised forecast accuracy.
- Low Fit error does not make market prices correct.
- It does not tell you whether the distribution is bullish or bearish.
- It does not show which market disagrees; Largest residual and the residual table do that.

## Effective markets

### Question answered

How many equally influential markets would provide roughly the same amount of fit evidence?

### Why raw market count is insufficient

Suppose both fits use eight markets:

- Fit A gives every market similar weight.
- Fit B gives almost all weight to two markets.

Both show eight Markets, but Fit A has broader evidence. Effective markets converts unequal weights into an equivalent equal-weight count.

### Logic

    (sum of weights)² / sum of squared weights

### Worked examples

If four markets each have weight 1:

    (1 + 1 + 1 + 1)² / (1² + 1² + 1² + 1²)
    = 16 / 4
    = 4 effective markets

If the weights are 1, 0.1, 0.1 and 0.1:

    1.3² / (1 + 0.01 + 0.01 + 0.01)
    = 1.69 / 1.03
    = about 1.64 effective markets

Eight quoted markets might show only 3.1 Effective markets if two deep, fresh contracts dominate and the other six have little weight.

### How to use it

- Compare it with Markets to see whether the displayed count overstates evidence breadth.
- A five-parameter mixture needs at least five Effective markets under the current gate.
- The simpler fallback requires at least two Effective markets.

### What it does not tell you

- It does not count unique traders.
- It does not measure liquidity directly.
- A high value does not guarantee diverse strikes; check Strike coverage too.
- It does not measure future accuracy.

## Weight concentration

### Question answered

Is fit influence broadly distributed, or concentrated in a few selected markets?

### Logic

    sum((individual weight / total weight)²)

This is HHI:

- Near 1 means one market dominates.
- Near 1/N means N markets have similar weights.
- 0.25 resembles four equally weighted markets.

### Worked example

If four markets each hold 25% of total weight:

    0.25² + 0.25² + 0.25² + 0.25² = 0.25

If one market holds 90% and another holds 10%:

    0.90² + 0.10² = 0.82

The second fit is much more concentrated.

### Relationship with Effective markets

Using the same normalized weights:

    Effective markets = 1 / Weight concentration

Therefore HHI 0.25 corresponds to four Effective markets. Both are displayed because one is an intuitive equivalent count and the other is a standard concentration measure.

### How to use it

Lower is broader. A value above the dashboard's warning threshold indicates that one or a few quotes have substantial control over the fitted result.

It measures fit-input influence, not holder concentration, market-price concentration or probability certainty.

## Largest residual

### Question answered

What is the single biggest disagreement between the fitted distribution and an included market?

### Logic

    maximum absolute value of:
    fitted probability - included market probability

### Worked example

If a contract used by the fit has:

- Debiased market probability: 54%
- Fitted probability for the same event: 62%

then:

    signed residual = 62% - 54% = +8 percentage points
    Largest residual contribution = abs(+8pp) = 8pp

The quality card shows magnitude. The Disagreements table preserves the sign.

### How to use it

- Find a local inconsistency hidden by average Fit error.
- Investigate the corresponding quote, semantics, spread and weight.
- Compare magnitude with weight: a large low-weight residual may barely move the fit, while a large high-weight residual is more concerning.

### What it does not tell you

A residual is not automatically an arbitrage. The fitted model can be wrong, the contract can have special semantics, or the market quote can be stale or thin.

## Estimator refits

### Question answered

How sensitive are fitted headline values to plausible changes in the selected constraints and estimated parameters?

### Logic

The system performs 24 deterministic Bayesian-style bootstrap attempts. Each attempt changes the effective contribution of constraints and refits the model. A refit counts as successful only if it passes the same identification and quality gates.

The card shows:

    successful gated refits / attempted refits

At least eight successful refits are required before estimator ranges are reported.

### Worked example

If the card shows 18/24:

- 24 variations were attempted.
- 18 produced acceptable fits.
- Median estimator range and P(>spot) estimator range are calculated from those 18 results.

If only 5/24 pass, estimator ranges are withheld because too few accepted variations exist.

### How to use it

A high success count suggests the fit remains identifiable across many input variations. A low count warns that the displayed estimate is fragile even if the main fit passed.

The resulting estimator ranges describe model-estimate sensitivity. They are not ranges for BTC's future settlement.

## PROBABILITY SURFACE PREVIEW → Current Distribution

This is the same component as Probability Density below. It is a preview, not a separate distribution.

---

# 2. Probability Surface

## Survival Probability

### Question answered

For any threshold K, what is the fitted probability BTC finishes above K?

### Logic

    Survival Probability at K = 1 - CDF(K)

The curve slopes downward because finishing above a higher price cannot be more likely than finishing above a lower price.

### Worked example

| Threshold | P(finish above threshold) |
|---|---:|
| $85,000 | 91% |
| $95,000 | 55% |
| $105,000 | 24% |

The difference between 91% and 55% means 36% of fitted probability lies between $85,000 and $95,000.

### Raw terminal points

Dots are current terminal contract midpoints. Above markets are used directly; Below markets are complemented. Touch markets are excluded.

Dots can disagree with the curve because the curve combines all constraints, applies weights and uses persisted fit inputs, while dots show current quotes.

### Historical overlays

Earlier accepted canonical fits for the same exact settlement. A movement in only the high-strike section indicates different repricing from a parallel movement of the whole curve.

### Custom threshold

The entered price is evaluated directly with 1 - CDF(price). It can show a fitted probability even when no contract exists at exactly that threshold.

### How to use it

- Read a fitted probability at a strike that has no direct contract.
- Compare probabilities across several thresholds for the same exact settlement.
- Compare a raw terminal-market dot with the common fitted curve at the same strike.
- Use historical overlays to identify whether repricing occurred around the centre, one tail or the whole ladder.

### What it does not mean

- The vertical difference between two points is probability inside that interval; the height at one point is not probability concentrated exactly at that dollar.
- The curve describes terminal settlement, not whether price touches a threshold before settlement.
- A smooth curve can hide disagreement among individual contracts; inspect raw dots and residuals.
- A custom-threshold value is model interpolation or extrapolation, not a newly observed quote.

## Probability Density

### Question answered

Where is terminal settlement probability concentrated?

### Logic

The model evaluates the probability-density function of the fitted mixture across prices.

The curve’s height is density, not probability at one exact dollar value. Probability between two prices is the area under the curve between them.

### Worked interpretation

Suppose the curve is highest around $98,000. This means nearby settlement-price intervals contain more probability per dollar than equally wide intervals where the curve is lower. It does not mean there is a large probability of settling at exactly $98,000; for a continuous distribution, one exact price has essentially zero probability.

If the shaded area from $90,000 to $105,000 contains 50% of the curve's total area, that interval is the 50% expected range. The density shape explains how that 50% is distributed inside the interval.

### How to read the shape

- A narrow high peak means probability is concentrated.
- A broad low curve means probability is spread across more prices.
- Two shoulders or peaks can arise from the two-component mixture.
- A longer left tail means meaningful probability extends farther downward.

### Spot

The observed fit-time reference price.

### Median

The fitted P50 price. The percentage beside it is Median vs spot.

### P(> spot)

One minus the fitted CDF at fit-time spot.

### Drift

### Question answered

How far is the median displaced from spot relative to a reference amount of uncertainty?

### Logic

    raw drift
    = ln(median / spot)
      / (reference annualized dispersion × sqrt(effective time remaining))

For this metric only, effective time remaining is never allowed to fall below two hours. This prevents tiny median movements in the final minutes before settlement from becoming enormous standardized drift values merely because the denominator is approaching zero.

    effective time remaining
    = max(actual time remaining, 2 hours)

The result is multiplied by a Strike coverage factor. Weak two-sided coverage pulls it toward zero.

### Worked example

Assume:

- Spot: $100,000
- Median: $102,000
- Reference annualized dispersion: 60%
- Time remaining: four days, or about 0.01095 years
- Strike coverage: 10%

First calculate the reference uncertainty over four days:

    60% × sqrt(0.01095) = approximately 6.28%

The log displacement is approximately 1.98%, so:

    raw drift = 1.98% / 6.28% = approximately +0.315σ

Coverage is below the 15% full-strength threshold:

    coverage factor = 10% / 15% = 0.667

Therefore:

    displayed drift = +0.315σ × 0.667 = approximately +0.21σ

Drift of +0.6σ means the median is 0.6 reference terminal-dispersion units above spot after coverage adjustment.

### How to use it

- Compare the direction and size of centre displacement across settlements with different time remaining.
- Distinguish a small median move in a quiet reference environment from the same move in a volatile environment.
- Read it with Strike coverage: low coverage deliberately weakens the displayed value.

### What it does not mean

- It is not a forecasted return.
- It is not the drift parameter of a price process.
- A positive value does not guarantee that price will rise.
- The reference dispersion is a normalization anchor, not proof that the fitted distribution has the same dynamics as an options model.

### 1σ downside P

This replaces the old fixed “Crash-P below -5%” measurement with a threshold that adjusts for both volatility and time remaining.

The backend calculates a trailing 30-day annualized realised volatility from stored spot-price ticks. It scales that annualized value to the exact remaining settlement time:

    reference log-return width
    = annualized reference volatility × sqrt(years remaining)

The downside threshold is one reference-volatility unit below Spot in log-return space:

    downside threshold
    = Spot × exp(-reference log-return width)

The displayed probability is:

    1σ downside P
    = fitted CDF(downside threshold)

### Worked example

Assume:

- Spot: $100,000
- Annualized realised volatility: 60%
- Time remaining: seven days

The time-scaled reference width is:

    60% × sqrt(7 / 365.25) = approximately 8.3%

The corresponding downside price is:

    $100,000 × exp(-0.083) = approximately $92,040

If the fitted CDF at $92,040 is 18%, the card displays approximately:

    1σ downside P (<-8.0%): 18%

The percentage in the label changes with volatility and time remaining. A five-hour settlement may use a much smaller move, while a one-month settlement may use a larger move.

When there are insufficient spot ticks to estimate realised volatility, the fit uses the configured annualized fallback. The metric therefore uses the persisted fit-time reference width and does not silently fetch a newer volatility value in the browser.

Use this as a horizon-adjusted downside-tail probability. It is not the probability of any price decline, and one reference-volatility unit is not a universal definition of a market crash.

### SUP

The terminal support marker and P(finish at or above that price).

The chart first tries to use an engine-generated support level from the same fit that lies inside the main distribution region. If none exists, it uses P05 as a visual fallback.

Therefore SUP is not always a separately observed support market.

### RES

The terminal resistance marker and P(finish at or below that price).

The chart prefers a same-fit engine level and otherwise falls back to P95.

### 50% range and 90% range

The shaded P25-P75 and P05-P95 areas. The shading shows where probability mass lies; it does not imply uniform probability inside each band.

### Skew

The displayed 5% tail skew explained under Distribution Diagnostics.

### Hover P(>= price)

The fitted survival probability at the cursor price.

### How to use the chart

Use Density to see shape, ranges to see cumulative mass, and the Spot/Median markers to see location. A second peak can reveal two fitted outcome regions that a single median would hide. A broad left tail can reveal downside severity that P(finish > spot) alone would hide.

Do not compare density heights between charts as though they were ordinary probabilities unless the x-axis units and scaling are identical. For a specific event probability, use the shaded area, Survival Probability or a percentile rather than the height of the curve.

## Distribution History

### Question answered

How has the complete fitted view for this exact settlement changed over time?

### What enters the chart

Only canonical snapshots belonging to the same asset, exact settlement series and model version are compared.

Snapshots within roughly 15 seconds are collapsed so repeated writes from one update cycle do not appear as independent information.

### Worked interpretation

Suppose Median remains near $100,000, but P25-P75 widens from $97,000-$103,000 to $93,000-$108,000. The fitted centre barely changed, but central uncertainty increased.

If Median, P25, P75, P05 and P95 all move upward by similar amounts without spreading apart, the dominant change is location rather than width.

### How to use it

- Centre movement: median changes
- Width movement: range or dispersion changes
- Direction movement: P(> spot) changes
- Shape movement: skew changes

### What it does not tell you

- A first-to-last chart change is not automatically an exact 24-hour change.
- P(> spot) can change because both the distribution and the stored Spot changed.
- Missing snapshots are not real observations and should not be read as a continuous measured path.

## Implied Term Structure

### Question answered

How does the fitted settlement distribution differ across expiration times?

### Logic

Each point is a separately fitted exact settlement with its own selected markets, weights, fit-time Spot and diagnostics. The daily fit does not mathematically force the weekly or monthly fit to agree.

### Worked example

| Settlement | Median | 50% Range | Dispersion | P(> spot) |
|---|---:|---|---:|---:|
| Tomorrow | $100k | $97k-$103k | 55% | 52% |
| One week | $103k | $92k-$114k | 38% | 58% |
| One month | $108k | $80k-$135k | 34% | 60% |

This says longer settlements have higher fitted centres and wider dollar ranges, while annualized width is greatest in the shortest settlement.

### How to use it

- Compare short- and long-horizon direction.
- Locate event-specific uncertainty at one settlement.
- See whether tail balance changes with horizon.
- Check whether apparent maturity differences survive quality comparisons.

### What it does not tell you

- It does not predict a smooth price path between the medians.
- It is not one jointly constrained term-structure model.
- Different quality, strikes and Spot references can create apparent differences.

## Term Structure Detail

### Exact settlement

The timestamp independently fitted in that row. The timestamp, not only the bucket name, defines the event.

### Median

That settlement's fitted P50. Compare it with the row's own Spot context.

### 50% Range

That settlement's P25-P75 interval. Dollar width and Annualized dispersion answer different questions.

### P(> spot)

Probability above that row’s own fit-time spot. Different rows can have different spot references, so this is not a perfectly fixed-threshold comparison.

### Dispersion

Annualized fitted log-price width. Use it for time-normalized width comparisons; it is not options IV.

### Skew

The row's symmetric 5% upside-minus-downside tail difference.

### Coverage

That row's Strike coverage. The table displays the raw decimal: 0.15 means 15%, and 0.50 is the mathematical maximum.

### Markets

Raw number of selected constraints. It ignores unequal influence; Effective markets corrects for that.

## Distribution Diagnostics

## Distribution drift

The coverage-adjusted normalized median displacement described under Probability Density.

## 5% tail skew

### Question answered

Is fitted probability greater in a symmetric 5% upside event or 5% downside event?

### Logic

    P(finish above spot × 1.05)
    - P(finish below spot × 0.95)

The result is coverage-damped.

### Example

- P(up at least 5%): 19%
- P(down at least 5%): 27%
- 5% tail skew: -8 percentage points

Negative means more fitted probability in the selected downside event. It is not the mathematical skewness of the entire distribution.

## Dispersion gap

### Question answered

Is the fitted terminal distribution wider or narrower than the volatility reference implies for the same remaining time?

### Logic

    fitted terminal log width
    - reference annualized dispersion × sqrt(time remaining)

Example: fitted width 8% and reference width 6% gives +2 points.

Positive means wider than the anchor; it does not prove the prediction market is more accurate.

## Strike coverage, Fit error, Effective markets, Weight concentration and Largest residual

These repeat the detailed Fit & Coverage measurements explained under Overview.

## Parameter bounds

### Question answered

Did the optimizer find an interior solution, or push a parameter as far as configuration permits?

The optimizer restricts component locations, dispersions and mixture weight to safe ranges. This card names parameters that landed on those boundaries.

Zero is preferable. A boundary hit does not automatically invalidate a fit, but it warns that the data may be pushing beyond what the configured model allows.

Example: a dispersion parameter at its maximum means the selected markets are asking for a component at least as wide as the model allows. The result then depends materially on that configured boundary.

It is a model-specification warning, not a direction signal.

## Median estimator range

### Question answered

How much does the estimated Median move across successful bootstrap refits?

The system sorts accepted refit medians and displays their P10-P90 range.

Example: $94,500-$97,200 means the median estimate moved across that range when the accepted input variations were refitted.

A narrow range suggests a stable centre estimate; a wide range warns that the estimate depends heavily on input variation.

It is not an 80% terminal-price interval and cannot replace the 50% or 90% expected ranges.

## P(>spot) estimator range

P10-P90 range of P(> spot) across successful bootstrap refits.

Example: 48%-63% means accepted refits produced materially different direction probabilities. A displayed headline of 57% should therefore be treated as sensitive to the fitted constraints.

It answers “how sensitive is the estimate?” rather than “what is the objective event probability?”

## Observation

The fit observation time, exact settlement and raw market count. This is provenance, not a signal. Use it to confirm that the metric and market context belong to the same snapshot.

## Distribution Shift

The same accepted-baseline median table explained under Overview → What Changed.

## LEVELS & TAILS → Exact-Settlement Probability-Level Heatmap

This panel overlays fitted or observed event levels on live BTC candles.

The candle path is context. The event probabilities still refer to the exact selected settlement.

### Where these levels come from

The heatmap does not simply draw percentiles from Probability Density.

- Terminal levels come from debiased terminal market probabilities arranged into a strike ladder.
- The ladder is adjusted with weighted isotonic regression so P(finish above K) cannot increase as K rises.
- Barrier levels come from debiased touch/dip markets after checking that the barrier has not already fired.
- Range bands come from the group of range contracts after their YES probabilities are normalized.
- The canonical fitted distribution is used to calculate agreement with terminal and barrier measurements; it is not the only source of the displayed levels.

## Finish above

Solid terminal-support line.

The percentage is:

    monotonic adjusted market P(terminal settlement finishes above the line)

Example: Finish above $85,000 · 90% means the adjusted terminal-market ladder assigns 90% to settling above $85,000.

BTC can still trade below $85,000 before settlement.

### Derivation

1. Convert Above or Below terminal contracts into a common P(finish above strike) convention.
2. Keep the heaviest market when duplicate contracts represent the same strike.
3. Sort strikes from low to high.
4. Apply weight-aware monotonic adjustment, because survival probability should fall as strike rises.
5. Keep levels whose adjusted certainty crosses the horizon's tier threshold.
6. Compare the adjusted market certainty with the canonical fitted certainty to calculate Fit agreement.

The displayed level certainty is primarily the adjusted market-ladder measurement. The fitted curve validates it.

## Finish below

Solid terminal-resistance line.

The percentage is:

    1 - monotonic adjusted market P(finish above the line)

It does not claim price will reverse when it touches that line.

Example: adjusted P(finish above $115,000) is 12%. Finish below certainty is 88%.

## No dip to

Dashed barrier-support line.

The percentage is the probability that BTC does **not** dip to the lower level at any time before expiry.

Example:

- Finish above $85,000: 90%
- No dip to $85,000: 65%

These can coexist. The model can imply a 35% chance BTC touches $85,000, while only a 10% chance it ultimately settles below it.

### Derivation

For a DIP contract:

    No dip to certainty = 1 - debiased P(dip to strike)

Only a barrier verified as not already hit is usable. If duplicate contracts exist at one strike, the heaviest is retained. The canonical first-passage model supplies Fit agreement, while the displayed certainty comes from the barrier market.

## Not reach

Dashed barrier-resistance line.

The percentage is the probability that BTC does not reach the upper level before expiry.

This is a path event, not a terminal event.

For a TOUCH_UP contract:

    Not reach certainty = 1 - debiased P(touch upper strike)

As with No dip to, the named-source path must be verified as not already hit.

## Range (tight), Range and Range (wide)

Dotted edges derived from terminal PRICE_RANGE contracts, not from P25/P75 or P05/P95 of Probability Density.

### Derivation

1. Keep range contracts whose midpoint lies inside the configured price window around Spot.
2. Add their YES probabilities.
3. Normalize each YES probability by the group sum because exactly one range in the negative-risk group should resolve YES.
4. Find the range bucket with the highest normalized probability.
5. Expand outward while adjacent range NO probabilities stay under the tier cutoff.

The three resulting bands are progressively wider:

- Range (tight)
- Range
- Range (wide)

If raw YES probabilities do not sum near 100%, the system records an overround dislocation before normalization.

These are terminal range-market bands, not path limits and not the same as 50% expected range or 90% expected range.

## Decent, Strong and Very strong

Certainty tiers used to choose terminal and barrier levels:

| Horizon | Decent | Strong | Very strong |
|---|---:|---:|---:|
| Daily | 85% | 90% | 98% |
| Weekly | 80% | 85% | 95% |
| Monthly or longer | 75% | 80% | 90% |

The labels rank named-event certainty. “Very strong” does not prove a technical level will hold intraday.

Only one nearest relevant level per strength tier is retained: the highest floor for support and lowest ceiling for resistance. This avoids showing many deeper strikes that repeat the same certainty tier.

## Levels (detail)

This is the text form of the same events:

- **FINISH ABOVE:** terminal support event
- **FINISH BELOW:** terminal resistance event
- **NO DIP TO:** downside barrier-held event
- **NOT REACH:** upside barrier-held event

The displayed percentage always belongs to the written event. Never compare FINISH ABOVE and NO DIP TO as though they ask the same question.

The provenance badge also matters:

- Terminal levels are derived from the monotonic adjusted market ladder.
- Barrier levels remain observed/debiased barrier measurements.
- Fit agreement is supporting validation and is shown separately where available.

## Outcome Dispersion

## Median vs spot

    (Crowd-implied median / Spot - 1) × 100

## P(finish > spot)

One minus CDF at fit-time spot.

## Distribution drift

Coverage-adjusted normalized median displacement.

## 5% tail skew

Symmetric 5% upside-event probability minus downside-event probability.

## Annualized dispersion

Terminal log-price dispersion divided by square root of years remaining.

## Dispersion gap

Fitted terminal width minus reference terminal width.

This panel groups the distribution-shape measurements; it does not calculate new versions of them.

## Probability Cliffs

### Question answered

Between which nearby thresholds does a large amount of probability disappear?

### Logic

Probability Cliffs do not begin with the smooth fitted density curve. They begin with adjacent prices in an observed market ladder.

For terminal thresholds, the system first converts contracts into P(finish above strike), keeps the strongest duplicate at each strike and uses weighted isotonic adjustment so probability cannot rise as the strike rises. It then calculates:

    probability mass between K1 and K2
    = adjusted market P(finish above K1)
      - adjusted market P(finish above K2)

For barrier markets, DIP and TOUCH_UP ladders are processed separately. Their debiased probabilities are also monotonically adjusted before the probability change between neighbouring barriers is measured. Terminal and barrier changes are never mixed into one cliff.

The price gap is expressed as a fraction of Spot:

    relative span = (K2 - K1) / Spot

The displayed density is:

    Density = probability mass / relative span

This is a ladder steepness score. It is not the fitted probability-density-function height shown in Probability Density.

With the current defaults, consecutive steps are merged only when each has Density of at least 3.0. The completed span must contain at least ten probability points of change and may be no wider than 8% of Spot. These guards stop a tiny noisy probability change or an extremely wide interval from being called a cliff.

### Worked example

- Adjusted market P(finish above $95,000): 62%
- Adjusted market P(finish above $100,000): 44%
- Spot: $100,000

Then the ladder probability change is:

    62% - 44% = 18 percentage points

The relative span is:

    ($100,000 - $95,000) / $100,000 = 5%

Therefore:

    Density = 0.18 / 0.05 = 3.6

The interpretation is that a large amount of market-implied probability changes over a relatively small price interval. It does not mean there is a 360% probability; 3.6 is a normalized steepness score.

### Columns

- **Settlement:** exact horizon represented.
- **Basis / event:** terminal mass, dip-probability change or reach-probability change. These ladders are never pooled.
- **Side:** support below spot or resistance above spot.
- **Span:** lower and upper cliff prices.
- **Delta probability:** total adjusted market probability change across the span.
- **Density:** Delta probability divided by the span as a fraction of Spot.
- **Fit agreement:** 1 minus the absolute difference between the market-ladder change and the canonical model's change over the same event and span, clamped from 0 to 1.

### Fit agreement example

If the market ladder changes by 18 percentage points and the fitted distribution changes by 15 points across the same terminal span:

    Fit agreement = 1 - abs(0.18 - 0.15) = 0.97

High agreement means the common fitted model reproduces that local market-ladder change. It does not prove the cliff will affect spot trading.

### Use and limitation

Use terminal cliffs to find price intervals where terminal market probability changes rapidly. Use barrier cliffs to find intervals where path-event probability changes rapidly. Then inspect the underlying contracts, weights and Fit agreement.

They are not order-book walls, clusters of limit orders, technical support/resistance, or guarantees of price rejection. A cliff can also be sensitive to sparse strikes: the dashboard only knows the intervals for which markets exist.

## Downside Distribution Tail

## Minus X% rows

For each threshold:

    CDF(Spot × (1 - drop percentage))

Example: Spot $100,000 and -10% probability 18% means 18% fitted probability below $90,000 at settlement.

Thresholds become larger for longer horizons.

## 5% quantile loss

The return from Spot to the P05 terminal price.

Example: Spot $100,000 and P05 $78,000 gives a -22% quantile loss.

It marks where the worst 5% tail begins; it does not describe average severity inside that tail.

## ES 5%

### Question answered

If the settlement lands in the worst 5% of fitted outcomes, what is the average result inside that tail?

### Logic

The model calculates the conditional mean terminal price below P05 and converts it to a return from Spot.

Example:

- P05 price: $78,000
- Mean price inside worst 5%: $70,000
- ES 5%: -30%

Expected shortfall therefore provides severity information that P05 alone does not.

## 10% tail balance

    P(finish down at least 10%)
    / P(finish up at least 10%)

Example: downside 20%, upside 10%, balance 2x.

It compares event probabilities, not dollar payoffs or expected returns.

---

# 3. Market Ladder

The ladder exposes the contracts behind the selected exact settlement. Unlike a fitted chart, it lets you compare current quotes, terminal events, barrier events and the historical inputs actually used by the fit.

## Terminal versus barrier before reading the table

Assume expiry is tomorrow:

- **Terminal event:** “Will BTC finish above $100,000 tomorrow?”
- **Barrier event:** “Will BTC touch $100,000 at any time before tomorrow?”

BTC can touch $100,000 and later finish at $97,000. The barrier event wins; the terminal-above event loses. That is why the ladder never complements touch probabilities into terminal probabilities.

## P(touch <= K) → Raw barrier

### Question answered

What probability does the current market midpoint assign to BTC touching or crossing downward through K before expiry?

### Source and logic

It comes from the current best bid and ask of a downside barrier contract:

    Raw barrier probability = (best bid + best ask) / 2

The barrier must be verified as not already hit before it can constrain a future first-passage calculation.

### Example

At K = $90,000, 22% means a current market midpoint of 22% for touching $90,000 before expiry. It says nothing directly about where BTC finishes.

## Terminal P(<= K) → Raw / complement

### Question answered

What probability does the current terminal market assign to finishing at or below K?

If a Below contract exists, its midpoint is used. If only the corresponding Above contract exists:

    Terminal P(<= K) = 1 - Terminal P(> K)

The cell labels whether the value is directly from a market or derived by complement.

### Example

If the Above-$100,000 midpoint is 38%, the complemented terminal-below value is 62%. This complement is valid because they are opposite outcomes of the same binary terminal event.

## Terminal P(<= K) → Canonical fit

The canonical distribution's fitted probability of settling at or below the strike:

    canonical CDF(strike)

It is the exact complement of canonical Terminal P(> K):

    canonical P(<= K) = 1 - canonical P(> K)

Example: if canonical P(> $100,000) is 42%, canonical P(<= $100,000) is 58%. Both sides are displayed so raw-versus-canonical comparisons remain visually symmetrical.

## Threshold → Price / spot

The threshold is the contract's strike K. The percentage below it is:

    (strike / Spot - 1) × 100

Example: Spot $95,000 and strike $100,000 gives +5.26%. This tells you distance from Spot, not probability.

## Terminal P(> K) → Canonical fit

### Question answered

After combining all selected constraints, what probability does the canonical distribution assign to finishing above this strike?

### Logic

    1 - canonical CDF(strike)

### Example

The raw $100,000 market may show 38%, while Canonical fit shows 42%. The four-point difference means the complete fitted ladder assigns more probability than this individual current quote.

### Fallback warning

If the canonical distribution is absent, the ladder can create a monotonic curve through raw terminal points using liquidity-aware weights. This keeps probabilities ordered by strike, but it is not the canonical mixture distribution and does not support all canonical metrics.

## Terminal P(> K) → Raw / complement

Current terminal-above midpoint. It is directly observed from an Above market or calculated as 1 - Below when only a Below market exists.

This is a current quote. It may differ from Fit snapshot input because the fit is an earlier immutable observation.

## P(touch >= K) → Raw barrier

Current midpoint probability of touching or crossing upward through K before expiry.

Example: P(touch >= $100,000) can be 60% while Terminal P(> $100,000) is 38%. The market is saying that reaching the level is more likely than staying above it at settlement.

## Liquidity

### What it measures

Dollar value of orders within approximately one cent of the current best prices.

Depth matters because a midpoint backed by $50 can be moved more easily than one backed by $50,000.

### How it is used

- It contributes to market Weight.
- The ladder warns about no/thin books.
- When duplicate contracts represent a strike, contract quality uses nearby depth plus the square root of lifetime volume.

### Limitation

Displayed depth is a snapshot, not guaranteed execution for a large order. Orders can be cancelled or consumed.

## Volume

Stored market volume, generally lifetime volume.

High Volume means substantial past trading, but a high-volume market can currently have a thin book. Volume and Liquidity answer different questions.

## Current quote

The observation timestamp and age of the current two-sided order book.

Use it to distinguish a real disagreement from a timing difference. A quote observed after the canonical fit is not evidence that the fit ignored information available at fit time.

## Fit snapshot input

### What it contains

- Debiased probability actually used
- Constraint event type
- Calculated market Weight
- Historical quote timestamp

Current quote and Fit snapshot input can differ because the market may have moved after fitting. The dashboard keeps them separate intentionally.

### Example

- Current quote: 55% at 8:05 PM
- Fit snapshot input: 49% with weight 0.42 at 8:00 PM
- Fit observed: 8:01 PM

The fit correctly used the 8:00 PM input. The 55% quote belongs to a later market state.

## CLOB mid

    (best bid + best ask) / 2

Example: bid 0.47 and ask 0.51 gives a midpoint of 0.49, or 49%.

It is an observed pricing midpoint, not an executable price for arbitrary size and not proof of true probability.

## Bid / ask

Current best executable buy and sell quotes. Their difference is the spread:

    spread = best ask - best bid

A wider spread makes the midpoint less precise and reduces calculated Weight.

## Depth +/-1 cent

Nearby dollar depth around the best prices. This is the same depth input used by the Weight depth factor.

## How to use the ladder as a whole

For one strike:

1. Compare touch probability with terminal probability to separate path risk from settlement risk.
2. Compare Raw terminal with Canonical fit to locate disagreement.
3. Check Liquidity, spread and Current quote age before taking the disagreement seriously.
4. Compare Current quote with Fit snapshot input to determine whether it is a true fit residual or simply later repricing.
5. Open contract detail to verify stored semantics and fit inclusion. The dashboard does not invent unavailable resolution-rule text.

---

# 4. Repricing

## Change Summary

This panel describes how the **selected canonical distribution** changed from an accepted historical baseline. It is different from the heatmap, which describes raw individual contracts across all open settlements.

The 1h, 4h, 24h and 7d buttons choose a requested lookback. The displayed baseline timestamp is the actual accepted historical observation.

## Median

### Logic

    (Median now / Median at baseline - 1) × 100

Example: $102,000 now versus $100,000 then gives +2%.

Use it for centre movement. It does not tell you whether the distribution widened, narrowed or changed tail shape.

## P(above spot)

### Logic

    current P(above current fit-time Spot)
    - baseline P(above baseline fit-time Spot)

Example: 58% now minus 51% then gives +7 percentage points.

Important: each fit uses its own stored spot. This change can reflect both a changed distribution and a changed spot reference.

Therefore do not read +7pp as a pure fixed-strike probability move. Survival Probability history at one fixed threshold is better for that question.

## 50% width

    current (P75 - P25) - baseline (P75 - P25)

Example:

- Baseline range: $96k-$104k → width $8k
- Current range: $94k-$106k → width $12k
- 50% width change: +$4k

Positive means the central terminal interval widened in USD. It does not indicate direction because both edges can move.

## 90% width

    current (P95 - P05) - baseline (P95 - P05)

This can reveal tail expansion that the 50% width misses.

Example: unchanged 50% width but a +$15k 90% width means central pricing is stable while extreme outcomes gained probability.

## Tail skew

Current 5% tail skew minus baseline skew, in percentage points.

Example: skew moves from -10pp to -3pp. Change is +7pp, meaning downside tail dominance became less severe. It does not necessarily mean the whole distribution became bullish.

## Dispersion

Current Annualized dispersion minus baseline value, in percentage points.

Example: 35% to 44% gives +9pp. This indicates wider time-adjusted uncertainty, not a predicted 9% price move.

## Strike / Settlement Heatmap

### Scope

Unlike Change Summary, this scans all open threshold markets for the asset and lays strikes out against settlement dates.

Each cell is:

    current raw midpoint - raw midpoint at requested baseline

### Worked example

The $100k / September 30 cell shows +12pt:

- Current raw midpoint: 57%
- Historical raw midpoint: 45%
- Cell: +12 probability points

Green means the named event probability increased; red means it decreased. Blank means no valid baseline or no market for that strike/settlement combination.

If every market lacks the selected baseline, the dashboard replaces the empty grid with an explanation. For example, a 4h change requires at least one stored observation at or before four hours ago. Newly deployed ingestion, newly listed contracts, interrupted ingestion or lost historical storage can therefore make the whole 4h heatmap unavailable even though current markets exist.

**terminal** uses finish-price events. **touch / barrier** uses path events. Do not compare them as identical outcomes.

### How to use it

- A vertical pattern shows many strikes repricing for one settlement.
- A horizontal pattern shows the same strike repricing across maturities.
- One isolated intense cell may be a contract-specific move; inspect its liquidity and quote age.

The heatmap shows raw repricing, not fitted residuals or trade recommendations.

## Distribution History

Returns to the selected exact-settlement canonical history. It is shown here to connect raw contract repricing with fitted-distribution movement.

## Largest Movers

Ranks up to the largest open-market raw probability moves. Its universe is all open markets for the asset, not only the selected exact settlement.

## Prob

Current raw midpoint probability for the named market. Always read the market title and semantics because 70% can refer to a terminal, touch or other event.

## 1h / 4h / 24h / 7d

Raw probability-point changes from each accepted baseline.

Example: 40% to 55% is +15pt, not a 15% relative increase.

Unavailable history remains blank rather than being treated as zero.

## Score

### Question answered

Which markets combine a large 24-hour probability move with a larger activity proxy?

### Logic

    abs(24h probability change) × ln(1 + capital proxy)

The capital proxy uses 24h volume when available, otherwise liquidity, otherwise lifetime volume.

### Worked example

- Market A: 20pp move, capital proxy $100
- Market B: 10pp move, capital proxy $100,000

The logarithm prevents activity from scaling linearly, but Market B can still rank higher because much more activity supports its smaller move.

### Use and limitation

The score ranks attention-worthy repricing. It does not predict continuation, correctness, expected return or profitability.

Current limitation: Score always uses 24h change even when another heatmap window is selected.

## Belief Flow · BTC

## Belief Flow

### Question answered

Was activity-weighted probability repricing positive or negative?

### Logic

    signed 24h probability change × ln(1 + capital proxy)

Positive means probability moved upward; negative means downward.

It is called Belief Flow because it combines direction, movement and activity. It is not observed signed money flow.

Example: a +10pp move and capital weight 8 produces +0.8 in probability units before display scaling. A -10pp move with the same weight produces -0.8.

## 24h Delta

Raw 24-hour probability-point change used by Belief Flow. It provides the unweighted move so you can see whether a high flow value comes from movement, activity or both.

## Velocity/h

### Question answered

At what fastest observed hourly pace has this market repriced across the available short windows?

### Logic

    max(
      abs(1h change),
      abs(4h change) / 4,
      abs(24h change) / 24
    )

Example:

- 1h move: 2pp → 2pp/hour
- 4h move: 12pp → 3pp/hour
- 24h move: 24pp → 1pp/hour

Velocity/h is 3pp/hour from the four-hour window.

It uses absolute movement, so direction must be read from Delta or Belief Flow.

## Net

Sum of signed Belief Flow across markets.

Positive Net means upward repricing dominates after activity weighting. Opposing markets can cancel, so always compare with Gross.

## Gross

Sum of absolute Belief Flow. Gross can be high while Net is near zero when large positive and negative moves offset.

Example: +20 and -18 gives Net +2 but Gross 38. There was substantial repricing even though aggregate direction is nearly balanced.

## Breadth HHI

### Logic

    sum((absolute market flow / Gross)²)

Low means movement is broad; high means a few markets dominate.

This is concentration of the Belief Flow proxy, not holder concentration or fit Weight concentration.

## Top-3

Share of Gross explained by the three largest absolute market flows.

If Top-3 is 85%, most measured repricing is concentrated in three markets. If it is 20%, movement is spread broadly.

## Top Surprises

## Surprise

### Question answered

Is the latest 24-hour probability move stronger or weaker than the previous 24-hour move?

### Logic

    latest 24h move - previous 24h move

or:

    (P now - P 24h ago) - (P 24h ago - P 48h ago)

Positive means probability rose faster, fell more slowly, or reversed upward relative to the previous day. It needs roughly 48 hours of usable history.

### Worked examples

| First 24h | Latest 24h | Surprise | Interpretation |
|---:|---:|---:|---|
| +5pp | +15pp | +10pp | Upward move accelerated |
| +15pp | +5pp | -10pp | Upward move slowed |
| -10pp | +5pp | +15pp | Reversed upward |
| +5pp | -10pp | -15pp | Reversed downward |

Surprise measures change in momentum. It does not say the new direction will persist.

---

# 5. Holder Positioning

## Data scope

The panel combines fresh top-holder records from eligible terminal threshold markets included in the selected fit.

Fresh currently means the oldest source capture in the combined bundle is no more than 30 minutes old. The threshold is configurable through HOLDERS_MAX_DATA_AGE_MS; the deployed value can therefore differ from the default.

For each market:

1. Fetch up to the top 100 holders for each binary outcome.
2. Map YES/NO to Above/Below from the contract semantics.
3. Sum each wallet’s positions across strikes separately by side.
4. Use current_value, or amount × current price when current_value is missing.

The result is gross position value across contracts. It is not wallet wealth or unique deposited capital.

### Why summing across contracts matters

A wallet can hold $1,000 of Above-$90k and $700 of Above-$100k. The aggregated Above AUM is $1,700 because these are two current contract positions.

That does not prove the wallet committed $1,700 of original cash. Current position values move with contract prices, and the contracts can have related payoffs.

The same wallet is deduplicated within one side while positions are summed. If it holds both Above and Below positions, it can appear once on each side because those exposures are intentionally kept separate.

## OUTCOME ALLOCATION

    outcome share = outcome AUM / total Above and Below AUM

Example: Above $80,000 and Below $50,000 produces 61.5% Above.

This measures covered position value, not event probability.

The panel says Balanced when the leading side is less than six percentage points ahead.

## Fitted markets covered

Included holder markets divided by eligible fitted terminal markets.

Fresh 6/8 coverage means the included data is fresh, but two eligible markets are still missing.

Low coverage can distort Outcome allocation if missing strikes contain materially different holders. Freshness answers “is included data recent?” Coverage answers “how much of the fitted terminal set is represented?”

## COHORT COMPARISON

Wallet classes use combined selected-settlement AUM across both sides:

- Whale: above $100,000
- Dolphin: $10,000 through $100,000
- Shrimp: below $10,000

## Whale allocation, Dolphin allocation and Shrimp allocation

For each cohort:

    leading side cohort AUM / total cohort AUM across both sides

Example: whale Above AUM $70,000 and Below AUM $30,000 produces 70% Above.

This tells you which side a size cohort favours. It does not establish that the cohort is informed.

If Whale allocation is unavailable or says No positions, the covered bundle contains no whale AUM. It does not prove no whale exists outside the top-holder records or missing markets.

## Above smart score and Below smart score

### Question answered

Among the covered holders on this outcome, what is the AUM-weighted historical performance score of the wallets for which enough closed-position history was available?

It does not ask whether the current outcome is correct. It asks how the scored wallets performed in their previous closed Polymarket positions.

### Historical data used for one wallet

The scorer requests up to 100 closed positions for the wallet, sorted by token amount. The condition currently being analysed is excluded before scoring. A row is usable only when it has positive invested amount and available realised or total PnL.

    invested amount = average entry price × total token size

    position return = PnL / invested amount

At least five usable closed positions are required. Otherwise the wallet has no Smart Score.

Current implementation caveat: wallet scores are cached for 24 hours under the wallet address alone. The excluded current condition is not part of that cache key. On a cache miss the condition is excluded as described above; a cached score originally calculated while analysing another condition can be reused during that cache window without recalculating the new exclusion.

### Wallet-level logic

The score has three components.

#### 1. Smoothed win component

    smoothed win rate = (wins + 5) / (positions + 10)

    win component = smoothed win rate × 100

The added five wins and ten total observations act like a neutral 50% prior. For example, four wins in five positions has an observed win rate of 80%, but its smoothed win rate is only 60%:

    (4 + 5) / (5 + 10) = 60%

This prevents a tiny winning sample from immediately receiving an extreme score.

#### 2. ROI component

    ROI = total historical PnL / total historical invested amount

    ROI component = 50 + 50 × tanh(ROI / 0.5)

Zero ROI maps to 50. Positive ROI maps above 50 and negative ROI below 50. The tanh transformation compresses extreme values so one unusually large win or loss cannot increase the component without limit.

#### 3. Consistency component

    consistency component
    = 50 + 50 × tanh(
        mean position return
        / (return standard deviation + 0.1)
      )

Positive average returns with low variability score higher. The added 0.1 prevents a tiny measured standard deviation from producing an unstable extreme value.

The three components are combined:

    raw score
    = 45% win component
    + 40% ROI component
    + 15% consistency component

Finally, the result is shrunk toward neutral according to sample size:

    sample confidence = positions / (positions + 20)

    final score
    = 50 + sample confidence × (raw score - 50)

Small samples stay close to 50. Larger histories allow more extreme scores.

### Complete wallet example

Assume a wallet has 20 usable closed positions:

- 12 wins
- 20% aggregate ROI
- 3% mean return per position
- 15% standard deviation of position returns

The components are approximately:

    smoothed win rate = (12 + 5) / (20 + 10) = 56.7%
    win component = 56.7

    ROI component
    = 50 + 50 × tanh(0.20 / 0.50)
    = approximately 69.0

    consistency component
    = 50 + 50 × tanh(0.03 / (0.15 + 0.10))
    = approximately 56.0

    raw score
    = 0.45 × 56.7 + 0.40 × 69.0 + 0.15 × 56.0
    = approximately 61.5

Its sample confidence is:

    20 / (20 + 20) = 50%

So its final score is only halfway from neutral 50 toward 61.5:

    50 + 0.50 × (61.5 - 50) = approximately 55.8

The dashboard would therefore show about 55.8, not the raw 61.5.

### Outcome-level logic

    sum(wallet score × current outcome AUM)
    / scored current outcome AUM

Only the top ten AUM holders per outcome per market are requested for scoring.

That means at most 20 wallet selections are made for a binary market before duplicate wallet addresses are removed. All top-100 holder records can contribute to Outcome allocation, but only this smaller top-AUM subset can contribute Smart Scores.

### Worked example

| Wallet | Smart Score | Above AUM |
|---|---:|---:|
| A | 70 | $6,000 |
| B | 50 | $4,000 |

Outcome score:

    (70 × 6,000 + 50 × 4,000) / 10,000 = 62

This does not mean Above has a 62% chance of winning. It means the scored Above AUM has an AUM-weighted historical score of 62.

### How to use it

- Compare the historical performance quality of the scored Above and Below holder subsets.
- Read the score together with Percentage of outcome AUM scored; a high score covering little AUM is weakly representative.
- Use it as supporting holder context after checking allocation and concentration.

### What it does not mean

- 62/100 is not a 62% event probability.
- It does not prove information advantage or insider knowledge.
- It does not account for unscored holders.
- It is not purely a win-rate score; ROI, return consistency and sample size materially affect it.
- The source is limited to the fetched closed-position history, currently at most 100 rows sorted by token amount, not necessarily the wallet's complete lifetime history.

## Percentage of outcome AUM scored

    scored outcome AUM / total covered outcome AUM

A score of 70 with 10% coverage is much less representative than 70 with 90% coverage.

Example: Above has $100,000 total covered AUM, but scored wallets represent $25,000. Coverage is 25%. The outcome Smart Score describes that $25,000 subset; the remaining $75,000 contributes to allocation but not score.

## SIZE MIX WITHIN EACH OUTCOME

For each side:

    cohort side AUM / total side AUM

Example: Above can be 60% shrimp even while whales are 80% Above. These statements answer different questions:

- Size mix: who owns Above?
- Whale allocation: which side do whales favour?

## Accumulation & exits

Not calculated because historical wallet share quantities are not stored.

AUM can rise because a contract price rose even when the wallet did nothing. Without quantities over time, calling that accumulation would be false.

## CONCENTRATION

## Top-one share

Largest displayed holder-side position divided by all covered AUM.

Example: largest row $20,000 and total covered AUM $100,000 gives 20%.

This answers whether one listed position dominates the complete covered bundle.

## Top-five share

Five largest displayed holder-side positions divided by all covered AUM.

Wallets are not deduplicated across opposite sides for this displayed-row calculation.

Example: one wallet with a $15,000 Above row and $10,000 Below row can contribute both rows. The metric is position-row concentration, not unique-wallet ownership concentration.

## Listed-position HHI

    sum((row AUM / total displayed top-row AUM)²)

It measures concentration among the displayed top ten holder-side rows only, not the complete holder population.

Example:

- Ten equal displayed rows → HHI 0.10
- One displayed row holding all listed AUM → HHI 1.00

Do not compare this denominator directly with Top-one or Top-five share: HHI uses displayed-row AUM as its denominator, while Top-one and Top-five use all covered AUM.

## TOP HOLDERS

- **Holder:** source name or shortened wallet address.
- **Side:** mapped Above or Below position.
- **Class:** whale, dolphin or shrimp by combined selected-settlement AUM.
- **Smart:** historical wallet Smart Score.
- **AUM:** current aggregated value of this holder-side position.
- **PnL:** source-provided current position PnL, not lifetime realised PnL.

---

# 6. Data Quality

## CURRENT AVAILABILITY → Availability

### Question answered

Which parts of the selected-settlement dashboard are actually present and safe to display right now?

This panel separates missing data from neutral values. A dash or unavailable component must not be interpreted as zero.

- **available:** component exists and passed current gates.
- **stale:** data exists but is too old for current use.
- **unavailable:** component could not be produced.

The component rows show the canonical fit, levels, raw markets and holder snapshot with evidence or reason codes.

### Worked interpretation

If Canonical fit is available but Holder snapshot is stale:

- Distribution metrics can still be read.
- Holder allocation and Smart Score are withheld.
- The absence of holder values says nothing about holder direction.

Use the reason code to distinguish no source data, stale data, failed fit and unsupported input.

## FIT DIAGNOSTICS → Current Fit & Coverage

This repeats Distribution Diagnostics so reliability can be audited in one place. It does not calculate different versions.

## INPUT AUDIT → Selected Input Coverage

## Included inputs

Current contract IDs that also appear in the immutable persisted constraints for this fit.

Example: eight Included inputs means eight stored contract observations actually contributed to the selected canonical snapshot.

## Not selected

Current contracts with executable books that did not enter the selected fit. Reasons can include duplicate economic constraints, weaker quality or unsupported use.

A contract being visible now does not prove it was valid or available when the fit was created.

## No executable book

Contracts without a valid current two-sided bid/ask snapshot.

This count can include one-sided, empty or otherwise non-executable books. Such a contract cannot supply a reliable midpoint.

## Unmatched fit IDs

Persisted fit inputs with no matching current contract row.

The audit never replaces a historical fit input with a current quote.

An unmatched ID does not alter the already persisted fit; it warns that the current market inventory cannot fully reconstruct its displayed source rows.

## Classification Audit

Before a contract enters analytics, the classifier must identify its event semantics. It checks the title, description, stored type, strike, comparator, settlement and required references.

## Open markets audited

All stored open markets in scope.

This is the audit universe, not the number of fit inputs.

## Fit candidates

Markets with supported semantics, future settlement and complete required inputs.

Candidate means eligible for further processing. It does not guarantee selection into one exact-settlement fit.

## Rejected

Markets failing eligibility or quality checks. The table gives exact reasons.

Examples include unsupported type, missing strike, invalid book, expired settlement, missing reference price or unverified barrier path.

Rejected is intentionally not forced into the fit merely to increase market count.

## Needs review

Stored classification differs from the current classifier output.

This is not classifier accuracy because no manually labelled ground-truth sample is being compared.

Use it to find records whose stored semantics may be stale or inconsistent. A zero count only means the two automated representations agree.

## Production Health

This panel asks whether the ingestion and serving pipeline is operational, not whether the model will predict correctly.

### Availability

Shows the number of exact-settlement series that passed and were rejected in the current cycle. Available means at least one usable canonical result exists for the asset.

### Canonical fit age

Seconds or minutes since the newest canonical fit. The subtext separately shows Spot age and ingestion age.

Interpretation example:

- Ingest age 20 seconds, Spot age 15 seconds, fit age 12 minutes
- Sources are updating, but analytics may not be producing a new accepted fit

### Executable books

Current markets with valid two-sided books divided by all open markets. The subtext reports missing settlements.

This is operational book coverage, not Strike coverage.

### Input verification gaps

Sum of:

- UP_DOWN markets missing their required session-open reference
- Barrier markets whose path has not been verified as unhit

These markets are withheld because their event probability cannot be interpreted safely.

Use this before interpreting strange analytics. A surprising value can originate from weak data rather than a real market signal.

## HISTORICAL CALIBRATION → Distribution Calibration

Calibration uses one frozen pre-resolution fit per resolved settlement.

## PIT uniformity

For each realised outcome:

    PIT = fitted CDF(realised settlement price)

If distributions are calibrated, PIT values should be spread approximately uniformly from 0 to 1.

Too many values near 0 and 1 suggest realised outcomes enter fitted tails too often. Too many near 0.5 can suggest distributions are too wide.

The displayed error measures deviation of ten PIT-bin shares from the expected 10% each.

### Worked example

For a perfectly illustrative set of 100 forecasts, each of ten PIT bins would contain about ten outcomes.

If many realised prices land in the first and last bins, the distributions placed too many outcomes in supposedly rare tails. If most land near the middle, distributions may have been unnecessarily wide.

PIT uniformity evaluates the entire distribution, not just direction or one interval.

## 50% coverage

Share of realised settlements inside the historical P25-P75 ranges.

If the ranges are calibrated, the long-run value should be about 50%.

Example:

- 40 resolved forecasts
- 14 outcomes inside their 50% ranges
- Observed coverage: 35%

The ranges contained fewer outcomes than claimed and may be too narrow, subject to sampling uncertainty.

## 90% coverage

Share inside P05-P95. Long-run target: about 90%.

This is the historical check that tells you whether “90% expected range” has actually contained outcomes at roughly the claimed rate.

Example: 42 of 50 outcomes inside gives 84%. That is below 90%, but the gate considers sample size, confidence interval and practical tolerance before warning or failing.

## Median centering

Share of realised prices above their fitted medians. Long-run target: 50%.

Persistent 65% would suggest the fitted distributions were often centred too low.

This does not require each individual forecast to be correct. It checks systematic centering across many independent settlements.

## Tail symmetry

Observed rates below P05 and above P95. Long-run target: about 5% on each side.

Example: 12% below P05 and 3% above P95 indicates more extreme misses on the downside. The gate compares left versus right conditional on enough tail events.

## Direction match

How often the median direction relative to spot matched the final direction. Diagnostic only; probability calibration cannot be reduced to direction accuracy.

A model can have a 55% probability, lose that individual event and still be well calibrated over many comparable events.

## Overall

The gate combines:

- Minimum sample size
- Practical error tolerance
- 99% statistical intervals
- Significance threshold around 1%

Pass means the available sample did not reveal a sufficiently large, statistically resolved failure. It is not proof that the model is correct.

Possible states:

- **insufficient sample:** not enough independent resolved settlements
- **partial:** some gates are ready and pass, others lack sample
- **pass:** all ready gates are inside policy
- **warning:** practical deviation exists but evidence is not sufficient for fail
- **fail:** deviation is both practically material and statistically resolved

## Level Calibration

Distribution Calibration tests ranges and full-distribution behaviour. Level Calibration separately tests whether declared support/resistance events held as often as their displayed certainties claimed.

## Declared

Average certainty stated by historical level declarations.

If one level declared 80% and another 90%, their average Declared is 85%, but the statistical test preserves each individual probability rather than pretending both were identical.

## Held

Observed percentage whose exact named event held.

Terminal support is evaluated using settlement price. Barrier support is evaluated using path minimum; barrier resistance uses path maximum.

Therefore Finish above and No dip to are scored against different realised facts.

## Gap

    Held - Declared

Example: Declared 85%, Held 76%, Gap -9 percentage points.

## 99% held-rate CI

Uncertainty interval for the observed hold rate.

A wide interval means the sample is still too small to precisely estimate the true hold rate.

## Gate

Exact Poisson-binomial comparison against each declaration’s own probability, subject to sample and practical-effect requirements.

Repeated intraday declarations resolving to the same settlement are deduplicated.

At least 30 independent resolved declarations are required under the current policy, and a gap must be practically meaningful before fail is possible.

## Debias Calibration

Market probabilities can show systematic favourite-longshot or tenor effects. The debias model applies a calibrated transformation before fitting.

The transformation operates in log-odds space:

    logit(debiased probability)
    = alpha + tenor-adjusted beta × logit(raw probability)

Debiased probabilities are clamped between 0.5% and 99.5% to avoid numerical certainty.

## Mode

- **cold:** insufficient calibration history.
- **partial:** only part of calibration is learned.
- **learned:** configured sample requirements are met.

Cold or partial mode means defaults still control some calibration parameters; it does not mean probabilities are absent.

## Leakage-safe samples

Resolved samples whose calibration uses only information available before resolution.

This prevents the calibration model from appearing accurate because it accidentally used post-outcome information.

## OOS observations

Observations tested outside the data used to fit that calibration stage, using an expanding historical window.

For each later period, only earlier resolved samples train the calibration. The later result then tests it.

## OOS Brier improvement

    raw Brier loss - calibrated Brier loss

Brier loss is squared probability error. Positive improvement means calibrated probabilities had lower out-of-sample loss.

Worked example:

- Raw Brier loss: 0.210
- Calibrated Brier loss: 0.195
- Improvement: +0.015

Positive is better. Negative means calibration increased out-of-sample loss.

The comparison evaluates probability calibration, not trading profitability.

---

# 7. Featured Metrics

## Notable BTC Measurements

This view selects available measurements from a configured list and shows their API-provided methodology.

Selection is based on availability and magnitude. It is not a recommendation ranking, opportunity score or expected-return list.

The metrics themselves are the same values explained in their main dashboard sections.

### How to use it

Treat it as a shortcut back to notable measurements, then open the owning view before interpreting one:

- A notable residual belongs with Disagreements and fit diagnostics.
- A notable holder difference belongs with Holder coverage and concentration.
- A notable distribution shift belongs with its actual baseline timestamp.
- A notable tail ratio belongs with Downside Distribution Tail.

The panel deliberately returns recommendation: null. Being featured means “available and numerically notable,” not “actionable.”

---

# 8. Narratives

Narratives use a separate event and macro market universe. They are not constraints in the selected BTC exact-settlement distribution.

## Top Narrative Shifts

Narratives are fixed theme definitions matched with regular expressions against event, ETF, macro, regulation and politics markets. Current themes include ETH ETF, SOL ETF, Fed easing, recession, regulatory action and favourable legislation.

The matching rules determine membership. This is not semantic topic discovery.

## Prob

### Logic

    sum(member raw probability × member volume weight)
    / sum(member volume weight)

Each member's stored lifetime volume is used with a minimum weight of 1.

### Example

| Member market | Probability | Volume weight |
|---|---:|---:|
| A | 60% | 1,000 |
| B | 30% | 500 |

Aggregate:

    (60% × 1,000 + 30% × 500) / 1,500 = 50%

This 50% is an aggregate of different related questions. It is not necessarily the probability of one precisely defined event.

## Vel 48h

### Logic

The implementation pools timestamped probability snapshots from all member markets over the last 24 hours, sorts them by time and fits a probability-per-hour regression slope.

It then displays:

    regression slope per hour × 48 × 100

The sign shows whether pooled theme probabilities have generally risen or fallen.

Current limitation: only 24 hours of snapshots are loaded, so the displayed value is an extrapolation, not a directly observed 48-hour change.

Member snapshots are not first synchronized into one volume-weighted time series. Markets with more snapshot rows can therefore influence the slope more strongly.

## Cap Flow

    narrative momentum × 24 × ln(total narrative volume + 1)

It is a movement-and-activity proxy, not observed signed capital flow.

Positive means rising pooled probability; negative means falling pooled probability. Large volume increases magnitude logarithmically.

## Conv

    60% volume score + 40% constituent agreement score

High conviction means more volume and closer agreement among theme markets. It does not prove the narrative will occur.

### Agreement logic

The engine calculates the average absolute distance of member probabilities from Aggregate Prob. Smaller spread raises agreement.

### Volume logic

Total member volume is compressed on a log10 scale and capped. This prevents extremely large themes from receiving unlimited conviction.

Conv ranges from 0 to 1. It is data support for the aggregate, not outcome probability.

## Narrative Exposure Matrix

Shows narrative conviction against affected assets.

Current bullish/bearish direction is assigned by category rules, not estimated from asset returns. Recession and crackdown themes are marked bearish; most others are marked bullish.

### Cell value

    signed exposure = Conv with a rule-assigned positive or negative sign

Example: -72 for BTC means conviction 0.72 with a bearish rule direction. It does not mean BTC is expected to fall 72%.

Momentum and Cap flow beside the row describe recent theme movement; the cell describes signed conviction exposure.

## Narrative / Asset Co-movement

Correlation between first changes in narrative aggregate probability and first changes in asset spot history.

Correlation describes co-movement in the available sample. It does not establish causation or a stable future beta.

### Columns

- **rho:** Pearson correlation between changes, from -1 to +1.
- **Impact:** absolute value of rho, so both strong positive and strong negative correlation have high Impact.
- **n:** number of aligned change observations.

### Worked example

- rho = -0.70
- Impact = 70%
- n = 8

The available changes moved strongly in opposite directions, but eight observations are a small sample. Impact intentionally removes direction, so rho must also be read.

---

# 9. Live Measurements

## Event Stream

Shows realtime notifications such as:

- measurements.updated
- market.updated
- volatility.changed
- narrative.shifted
- regime.changed
- surprise.detected
- distribution.shifted

These events tell the browser that something changed. The dashboard then fetches canonical values through HTTP.

An event is not itself a trading signal, and its payload is not necessarily the final displayed metric.

---

# 10. Disagreements

## Fit vs quote

Number of included constraints with absolute residual above the configured threshold, currently five probability points.

For every persisted fit input:

    residual = fitted probability - debiased market probability

The row is counted when:

    absolute residual > 0.05

Example: Market P is 41% and Fitted P is 48%. The residual is +7 percentage points, so the row counts as one Fit vs quote disagreement.

Use the count as an investigation summary, then inspect the residual table. Five disagreements among five inputs is different from five among fifty, and low-weight disagreements matter less to the fitted result.

## Largest residual

    fitted model probability - debiased market probability

Positive means the fitted model is higher; negative means the market input is higher.

Residuals can arise from local mispricing, stale quotes, low liquidity, model rigidity or genuine disagreement. They are not automatically arbitrage.

## Median change · 24h

Percentage change in selected exact-settlement Crowd-implied median from the accepted 24-hour baseline.

    (current median / accepted baseline median - 1) × 100

The baseline is the latest valid fit at or before the 24-hour target, subject to the historical tolerance. If no acceptable baseline exists, this metric is unavailable rather than zero.

Example: $102,000 now and $100,000 at the accepted baseline gives +2%. This describes how the fitted centre moved; it does not mean Spot rose 2% or predict another 2% move.

## Holder-cohort difference

Intended logic:

    large-holder YES allocation - small-holder YES allocation

Current implementation issue: this renderer searches for YES/NO while the settlement holder aggregator emits Above/Below. It can therefore show unavailable even when holder data exists.

## MODEL-MARKET RESIDUALS

- **Fitted P:** probability from the canonical distribution.
- **Market P:** debiased probability used as a fit constraint.
- **Residual:** Fitted P minus Market P.
- **Weight:** influence assigned to that constraint.

Use the table to identify exactly which input disagrees with the common curve and whether that input had enough weight to influence the fit.

---

# A practical way to read the dashboard

For one selected settlement:

1. Check **Fit observed** and **Canonical fit**.
2. Read **Crowd-implied median**, **P(finish > spot)** and the **50% expected range**.
3. Use **90% expected range**, **5% tail skew**, **1σ downside P** and **Downside Distribution Tail** for risk.
4. Check **Strike coverage**, **Effective markets**, **Weight concentration** and **Fit error** before trusting the shape.
5. Use **Survival Probability** for a specific threshold.
6. Keep **Finish above / Finish below** separate from **No dip to / Not reach**.
7. Use **What Changed** and **Repricing** to understand movement, not future direction.
8. Use **Holder Positioning** as supporting exposure and historical-skill context, not as event probability.
9. Check **Data Quality** before acting on an unusual value.
10. Treat **Disagreements** as an investigation queue, not a trade list.

# Current interpretation issues

1. Strike coverage has a 50% mathematical maximum although its label resembles a normal 0-100% percentage.
2. SUP and RES in Probability Density can fall back to P05 and P95.
3. Largest Movers Score always uses 24h change.
4. Historical P(above spot) comparisons can use different spot references.
5. Holder AUM is gross contract position value, not unique capital.
6. Listed-position HHI covers displayed rows only.
7. Holder freshness does not guarantee complete eligible-market coverage.
8. Narrative Vel 48h is extrapolated from 24 hours of loaded history.
9. Holder-cohort difference currently has an Above/Below versus YES/NO label mismatch.
10. Wallet Smart Score cache keys do not include the condition excluded during scoring.
11. The volatility-reference source is resolved internally but is not displayed beside every metric that uses it.
12. Market-implied measurements are not objective probabilities, expected returns or recommendations.

# Implementation references

- dashboard/components/Dashboard.tsx
- dashboard/lib/panels.ts
- dashboard/components/ProbabilitySurface.tsx
- dashboard/components/DistributionCurve.tsx
- dashboard/components/LevelsHeatmap.tsx
- dashboard/components/PredictionMarketChain.tsx
- dashboard/components/RepricingWorkspace.tsx
- src/analytics/sentimentCore/marketInputs.ts
- src/analytics/sentimentCore/distribution.ts
- src/analytics/sentimentCore/levels.ts
- src/analytics/repricing.engine.ts
- src/analytics/flow.engine.ts
- src/analytics/narrative.engine.ts
- src/modules/holders/holders.service.ts
- src/ingestion/holders.client.ts
- src/ingestion/walletScore.client.ts
