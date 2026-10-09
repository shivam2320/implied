export type MetricHelp = {
  title: string;
  what: string;
  read: string;
  use: string;
  formula?: string;
  aliases: string[];
};

export const METRIC_HELP: Record<string, MetricHelp> = {
  median: {
    title: 'Crowd-implied median',
    what: 'The 50th percentile of the fitted settlement-price distribution for the selected expiry. Half of the implied probability lies below this price and half lies above it; it is not a single predicted closing price.',
    read: 'Compare it with the spot price captured for the same fit. A median above spot means the distribution is centered higher; a median below spot means it is centered lower. The percentage beside it is that distance from spot.',
    use: 'Use it as the distribution’s central reference when comparing expiries or tracking how the market’s center changes over time. Read it together with the expected ranges because the same median can sit inside very different levels of uncertainty.',
    formula: 'P(settlement ≤ median) = 50%',
    aliases: ['Crowd-implied median', 'Median', 'Median now', 'Median then', 'Median vs spot', 'Median centering'],
  },
  finishAboveSpot: {
    title: 'Probability of finishing above spot',
    what: 'The fitted probability that BTC settles above the spot-price reference used by the selected distribution. It measures the final settlement outcome, not whether BTC trades above spot before expiry.',
    read: '50% is balanced around the reference spot. Above 50% places more implied probability above spot; below 50% places more below. Always check the settlement time and expected range before treating a small difference from 50% as meaningful.',
    use: 'Use it as a compact directional summary of the full distribution and to compare directional lean across expiries. It is descriptive market pricing, not a forecast-confidence score or trade signal.',
    formula: '1 − CDF(spot)',
    aliases: ['P(finish > spot)', 'P(> spot)', 'P(above spot)', 'P(>spot) estimator range'],
  },
  expectedRange50: {
    title: '50% expected range',
    what: 'The interval from the 25th to the 75th percentile of the fitted settlement distribution. Exactly half of the implied probability lies inside it, with 25% below the lower bound and 25% above the upper bound.',
    read: 'A narrow interval means probability is concentrated near the center; a wide interval means greater uncertainty. This is a market-implied probability range, not a guarantee that settlement will fall inside it.',
    use: 'Use it for the market’s central scenario band, comparing uncertainty across expiries, and checking whether a proposed settlement scenario sits inside or outside the distribution’s core.',
    formula: 'P25–P75',
    aliases: ['50% expected range', '50% Range', '50% width'],
  },
  expectedRange90: {
    title: '90% expected range',
    what: 'The interval from the 5th to the 95th percentile of the fitted settlement distribution. It contains 90% of implied probability, leaving 5% in each outer tail.',
    read: 'Prices outside this band are low-probability tail outcomes under the current fit, not impossible outcomes. A wider band indicates more market-implied uncertainty for that settlement horizon.',
    use: 'Use it as a broad stress range for scenario analysis, hedge design and comparing tail exposure across settlement dates. It should not be read as a statistical confidence interval about model accuracy.',
    formula: 'P05–P95',
    aliases: ['90% expected range', '90% width'],
  },
  dispersion: {
    title: 'Implied uncertainty',
    what: 'The fitted distribution’s log-price width converted to an annualized percentage. It summarizes how widely the market spreads probability across settlement prices after adjusting for time remaining.',
    read: 'Higher values mean a broader distribution and greater implied settlement uncertainty; lower values mean outcomes are more concentrated. It is derived from prediction-market prices and is not the same as historical or options implied volatility.',
    use: 'Use it to compare uncertainty across expiries with different time remaining or to track whether the market-implied distribution is expanding or compressing over time.',
    formula: 'Fitted terminal log-width ÷ √(years to settlement)',
    aliases: ['Implied uncertainty', 'Implied dispersion', 'Annualized dispersion', 'Dispersion'],
  },
  dispersionGap: {
    title: 'Dispersion gap',
    what: 'The difference between the fitted prediction-market distribution width and the reference width implied by recent realized volatility over the same horizon.',
    read: 'Positive means prediction markets imply a wider range than the realized-volatility anchor; negative means a narrower range. The value is a width difference, not a probability.',
    use: 'Use it to identify when prediction-market uncertainty is unusually wide or tight relative to recent BTC price movement. The comparison depends on the quality and lookback of the realized-volatility reference.',
    formula: 'Fitted terminal log-width − realized-volatility reference width',
    aliases: ['Dispersion gap'],
  },
  distributionShift: {
    title: 'Distribution shift',
    what: 'The percentage change in the fitted median for the same exact settlement between now and an eligible historical snapshot. The dashboard does not compare different expiries.',
    read: 'Positive means the distribution’s center moved higher; negative means it moved lower. A blank value means no historical observation was close enough to the requested lookback, not that the change was zero.',
    use: 'Use it to see whether expectations for one settlement are being repriced over 1h, 4h, 24h or 7d. Pair it with range changes to distinguish a directional shift from a general widening of uncertainty.',
    formula: '(current median ÷ baseline median) − 1',
    aliases: ['What Changed', 'Median change · 24h', 'Distribution drift'],
  },
  drift: {
    title: 'Distribution drift',
    what: 'The log-distance between the fitted median and spot, scaled by the realized-volatility move expected over the settlement horizon. Strike-coverage quality reduces the reading when the fitted ladder is one-sided.',
    read: 'The unit is σ. +1σ means the fitted center is roughly one realized-volatility reference move above spot; −1σ means one move below. Near zero means the median is close to spot, not that prices are expected to remain unchanged.',
    use: 'Use it to compare directional displacement across expiries whose price ranges and time remaining differ. Read it with strike coverage because sparse one-sided markets make the center less certain.',
    formula: 'ln(median ÷ spot) ÷ horizon-scaled realized volatility, adjusted for strike coverage',
    aliases: ['Drift'],
  },
  tailSkew: {
    title: 'Tail skew',
    what: 'The difference between the fitted probability of settling at least 5% above spot and the probability of settling at least 5% below spot. It compares equal-distance upside and downside tails.',
    read: 'Positive means more probability in the +5% upside tail; negative means more in the −5% downside tail; zero means those two tail probabilities are balanced. Values are shown in percentage points.',
    use: 'Use it to identify asymmetric tail pricing that the median alone cannot show. It describes the selected settlement distribution and does not measure intraday path risk.',
    formula: 'P(settlement ≥ 1.05 × spot) − P(settlement ≤ 0.95 × spot)',
    aliases: ['Skew', '5% tail skew', 'Tail symmetry'],
  },
  quantileLoss: {
    title: '5% quantile loss',
    what: 'The settlement return at the 5th percentile of the fitted distribution, measured from spot. Only 5% of implied outcomes are below this return and 95% are above it.',
    read: 'A value of −4% means the lower 5% tail begins around a 4% loss from spot. A more negative value indicates a more severe downside threshold, but not the average loss beyond that threshold.',
    use: 'Use it as a market-implied downside cutoff for stress scenarios. Read expected shortfall alongside it to understand the severity of outcomes after that cutoff is crossed.',
    formula: 'P(return ≤ quantile loss) = 5%',
    aliases: ['5% quantile loss'],
  },
  expectedShortfall: {
    title: 'Expected shortfall at 5%',
    what: 'The probability-weighted average settlement return inside the worst 5% of the fitted distribution. Unlike the 5% quantile, it measures the outcomes beyond the tail threshold.',
    read: 'A value of −6% means the average implied return within the worst 5% of settlements is about −6% from spot. More negative values indicate a heavier or more severe downside tail.',
    use: 'Use it to compare extreme downside severity across expiries or scenarios. It is model-derived from current market pricing and can change materially when tail-market liquidity is thin.',
    formula: 'Average return conditional on being in the worst 5%',
    aliases: ['ES 5%'],
  },
  tailBalance: {
    title: '10% tail balance',
    what: 'The fitted probability of settling at least 10% below spot divided by the probability of settling at least 10% above spot. It compares equally distant extreme tails.',
    read: '1.0 means the two tail probabilities are equal. Above 1 means the downside tail is more likely; below 1 means the upside tail is more likely. Very large ratios can occur when the upside probability is close to zero.',
    use: 'Use it as a compact measure of extreme tail asymmetry. Always inspect the underlying tail probabilities because the ratio can look dramatic when both sides are very small.',
    formula: 'P(return ≤ −10%) ÷ P(return ≥ +10%)',
    aliases: ['10% tail balance'],
  },
  downsideProbability: {
    title: 'Realized-volatility downside probability',
    what: 'The fitted probability that BTC settles below a threshold one horizon-scaled realized-volatility move beneath spot. Recent realized volatility determines the threshold; prediction-market prices determine the probability below it.',
    read: 'The label shows the threshold as a percentage below spot. A higher probability means the market-implied distribution places more mass beyond that realized-volatility downside benchmark.',
    use: 'Use it to compare market-priced downside risk against the size of move BTC has recently realized. It is not the probability of any loss and depends on the realized-volatility reference used at fit time.',
    formula: 'Fitted CDF at [spot × e^(−realized volatility × √time)]',
    aliases: ['1σ downside P', 'Realized-vol downside P'],
  },
  residual: {
    title: 'Market–model residual',
    what: 'The fitted probability for one contract minus that contract’s normalized market probability. It shows the local mismatch left after fitting one internally consistent distribution across all selected contracts.',
    read: 'A +3pp residual means the model probability is three percentage points above the market; −3pp means it is three points below. Absolute size measures disagreement, while the sign shows its direction.',
    use: 'Use it to find strikes that do not sit smoothly on the fitted curve and may deserve liquidity, quote-age or contract-semantics review. A residual alone is not evidence of mispricing or an executable opportunity.',
    formula: 'Model probability − market probability',
    aliases: ['Residual', 'Resid', 'Largest residual', 'Fit vs quote', 'Fit agreement'],
  },
  effectiveMarkets: {
    title: 'Effective markets',
    what: 'The weight-adjusted number of constraints contributing to the fit. It converts unequal market weights into the equivalent count of equally weighted inputs, so it can be lower than the raw market count.',
    read: 'If 11 markets produce an effective count of 3.7, the fit has roughly the breadth of 3.7 equally weighted markets because some inputs dominate. Higher is broader; it is not a count of unique traders.',
    use: 'Use it to judge how much independent market evidence supports the fitted curve. Compare it with the raw input count and weight concentration rather than applying a universal good-or-bad cutoff.',
    formula: '(Σ weights)² ÷ Σ(weight²)',
    aliases: ['Effective markets'],
  },
  strikeCoverage: {
    title: 'Strike coverage',
    what: 'How well the fitted contracts cover prices below, near and above spot. A ladder concentrated on only one side provides weaker information about the distribution’s center.',
    read: 'Higher coverage means the fit has more balanced price-threshold evidence around spot. Low coverage warns that directional metrics such as median and drift are less securely identified.',
    use: 'Use it as a data-quality check before interpreting directional conclusions. It measures ladder breadth and balance, not trading volume or holder coverage.',
    aliases: ['Strike coverage'],
  },
  includedInputs: {
    title: 'Included fit inputs',
    what: 'The number of normalized contract constraints that passed classification, quote and quality checks and were used in the selected fitted distribution.',
    read: 'More inputs can improve coverage, but input count alone does not guarantee quality because contracts have different weights and may cluster at similar strikes.',
    use: 'Use it with effective markets, strike coverage and fit error to understand the evidence behind the curve and why some visible contracts may not influence it.',
    aliases: ['Included inputs'],
  },
  weightConcentration: {
    title: 'Weight concentration',
    what: 'The Herfindahl index of normalized fit weights. It measures whether influence is spread across many constraints or concentrated in a small number of markets.',
    read: 'The index approaches 1 when one input dominates and falls toward 1/N when N inputs are equally weighted. Effective markets is approximately the inverse of this value.',
    use: 'Use it to identify curves that look well populated but are actually driven by a few high-weight quotes. Compare values only within similar input counts and fitting rules.',
    formula: 'Σ(normalized weight²)',
    aliases: ['Weight concentration'],
  },
  fitError: {
    title: 'Fit error',
    what: 'The root-mean-square difference between fitted probabilities and the normalized probabilities of the selected input contracts.',
    read: 'Lower means the single distribution reproduces the input ladder more closely. A value of 0.03 corresponds to a typical error of roughly three probability points, although individual residuals may be larger.',
    use: 'Use it to assess overall curve consistency and compare candidate fits using the same input set. Low error does not compensate for sparse coverage or stale quotes.',
    formula: '√mean[(model probability − market probability)²]',
    aliases: ['Fit error'],
  },
  parameterBounds: {
    title: 'Parameter bounds',
    what: 'Reports whether any fitted distribution parameter ended at its permitted minimum or maximum during optimization.',
    read: '“None” means no parameter is pinned to a boundary. A listed minimum or maximum warns that the preferred fit may lie outside the permitted model range or that the data do not identify it cleanly.',
    use: 'Use it as a model-stability warning alongside fit error and effective markets. Hitting a bound does not automatically invalidate a fit, but it requires more caution.',
    aliases: ['Parameter bounds'],
  },
  beliefFlow: {
    title: 'Belief flow',
    what: 'A market’s 24-hour probability change multiplied by a logarithmic recent-capital weight. The weight uses 24-hour volume when available, then current liquidity, with lifetime volume only as a fallback.',
    read: 'Positive means probability rose; negative means it fell. Larger absolute values combine a larger probability move with stronger recent participation, but the score is not measured in dollars.',
    use: 'Use it to rank repricing moves that have more market activity behind them and to distinguish broad conviction shifts from small illiquid moves.',
    formula: '24h probability change × ln(recent capital + 1)',
    aliases: ['Belief Flow', 'Cap flow'],
  },
  informationVelocity: {
    title: 'Information velocity',
    what: 'The fastest absolute per-hour probability change observed across the available 1h, 4h and 24h windows for a market.',
    read: 'A larger value means the market is repricing faster. Direction is intentionally removed, so use the signed window changes or belief flow to see whether probability is rising or falling.',
    use: 'Use it to identify markets reacting quickly to new information and then inspect their liquidity and quote history before interpreting the move.',
    formula: 'max(|ΔP₁ₕ|, |ΔP₄ₕ| ÷ 4, |ΔP₂₄ₕ| ÷ 24)',
    aliases: ['Velocity/h', 'Velocity', 'Daily rate'],
  },
  trendChange: {
    title: 'Change versus previous 24 hours',
    what: 'The latest 24-hour probability move minus the move during the preceding 24-hour period for the same market. It requires at least 48 hours of usable history.',
    read: 'A positive value means the latest period was more upward—or less downward—than the prior period. A negative value means it was more downward—or less upward. Matching signs do not remove surprise if the move accelerated sharply.',
    use: 'Use it to distinguish steady continuation from acceleration, deceleration or reversal relative to the market’s own recent trend.',
    formula: 'Latest 24h change − previous 24h change',
    aliases: ['Change vs previous', 'Latest 24h', 'Previous 24h', 'Surprise'],
  },
  repricingScore: {
    title: 'Repricing score',
    what: 'The absolute 24-hour probability change multiplied by a logarithmic capital weight based on recent volume or liquidity. It ranks magnitude and participation while ignoring direction.',
    read: 'Higher means a larger probability move occurred in a more active market. Compare the signed 24-hour change to determine whether the repricing was upward or downward.',
    use: 'Use it to prioritize which changing markets to investigate first. Scores are relative ranking aids and are not expected returns, confidence levels or trade signals.',
    formula: '|24h probability change| × ln(recent capital + 1)',
    aliases: ['Repricing score'],
  },
  repricingHeatmap: {
    title: 'Strike and settlement heatmap',
    what: 'A grid of probability changes across BTC price thresholds and settlement dates. Each populated cell represents one open market at that price and date.',
    read: 'Rows are price thresholds and columns are settlement dates. A positive green value means the contract probability increased over the selected window; a negative red value means it decreased. The value is shown in percentage points, and a dash means no usable comparison is available.',
    use: 'Use it to see where market expectations are changing across prices and dates. Terminal shows contracts decided by the final settlement price; Touch / Barrier shows contracts decided by whether BTC reaches a price before expiry. Hover a cell to see its market question.',
    aliases: ['Strike / Settlement Heatmap'],
  },
  holderAllocation: {
    title: 'Holder allocation',
    what: 'The share of covered position value held on each outcome within the wallets and positions captured by the holder dataset. Large-holder allocation applies the same calculation only to the configured large-wallet cohorts.',
    read: 'A higher percentage means more covered AUM is positioned on that outcome. It does not show entry price, leverage, off-platform hedges or every market participant, so it is not the same as the probability of that outcome.',
    use: 'Use it to compare how covered holders or wallet-size cohorts are positioned and to identify concentration that differs from market pricing.',
    aliases: ['Outcome allocation', 'Large-holder allocation', 'Holder-cohort difference'],
  },
  holderSmartScore: {
    title: 'Holder smart score',
    what: 'An AUM-weighted score from 0 to 100 based on the historical resolved-market performance available for covered holders on an outcome. Only holders with sufficient closed-position history contribute.',
    read: 'Higher indicates stronger historical results within the available sample. Coverage shows what share of that outcome’s covered AUM was actually scorable; a high score with low coverage should be treated cautiously.',
    use: 'Use it as context for holder positioning, not as proof that a cohort is informed or that its current position will be correct. Past performance, sample selection and wallet attribution all limit interpretation.',
    aliases: ['Holder smart score', 'Smart'],
  },
  concentration: {
    title: 'Position concentration',
    what: 'How much of covered AUM is held by the largest listed positions. Top-one and top-five shares report direct percentages; listed-position HHI summarizes concentration across all listed positions.',
    read: 'Higher values mean ownership is dominated by fewer positions. A high top-five share signals dependence on a small group, but it does not reveal whether those holders are coordinated or hedged elsewhere.',
    use: 'Use it to distinguish broad participation from whale-dominated positioning and to judge how representative aggregate holder allocation may be.',
    aliases: ['Top-one share', 'Top-five share', 'Top-five concentration', 'Listed-position HHI'],
  },
  calibration: {
    title: 'Calibration',
    what: 'A family of historical checks comparing frozen probability distributions with realized settlement outcomes. For example, a calibrated 90% range should contain about 90% of outcomes over a sufficiently large independent sample.',
    read: 'Coverage near its stated level and a well-behaved probability-integral-transform distribution are favorable. Confidence intervals and sample counts matter: “no failure detected” is not proof of calibration when history is limited.',
    use: 'Use it to monitor whether the methodology has behaved consistently on resolved settlements and to identify systematic undercoverage, overcoverage or centering bias.',
    aliases: ['PIT uniformity', 'Median centering', 'Tail symmetry', '50% coverage', '90% coverage'],
  },
  estimatorStability: {
    title: 'Estimator stability',
    what: 'The range of fitted metric values produced by repeated gated refits of the selected input set. It measures sensitivity to input sampling and constraint composition, not future price uncertainty.',
    read: 'A narrow range and many successful refits indicate a more stable estimate. A wide range or few successful attempts means the fitted value changes materially when the available evidence is perturbed.',
    use: 'Use it to distinguish uncertainty in the estimated curve from uncertainty represented by the curve itself. It is especially useful when market coverage is sparse or uneven.',
    aliases: ['Median estimator range', 'P(>spot) estimator range', 'Estimator refits'],
  },
  debiasValidation: {
    title: 'Locally validated bins',
    what: 'The number of tenor groups whose probability-debiasing parameters have been validated on local resolved-market data rather than inherited from an external or neutral fallback.',
    read: 'A larger validated share means more of the active correction is supported by local evidence. Unvalidated bins remain explicitly labeled and should be interpreted with additional caution.',
    use: 'Use it to understand where probability corrections are empirically supported and where the dashboard is relying on fallback assumptions.',
    aliases: ['Locally validated bins'],
  },
  scenarioCost: {
    title: 'Simulation cost',
    what: 'The total amount the simulated portfolio pays at the entered contract prices. Each binary contract price is converted from cents to dollars and multiplied by its selected quantity.',
    read: 'This is a paper calculation only: no order is placed and no money is deposited. It excludes fees, slippage and any difference between the entered price and an executable quote.',
    use: 'Use it as the portfolio’s starting cash outflow when comparing possible settlement payouts and simulated profit or loss.',
    formula: 'Σ(quantity × entry price)',
    aliases: ['Simulation cost'],
  },
  scenarioPayout: {
    title: 'Scenario-weighted payout',
    what: 'The probability-weighted average settlement payout of the selected contracts under the scenario distribution. A winning binary contract pays $1 per unit and a losing contract pays $0.',
    read: 'This is gross payout before subtracting simulation cost. It can exceed cost even when some settlement regions lose money because every possible outcome is weighted by the scenario probability assigned to it.',
    use: 'Compare it with simulation cost to calculate expected profit or loss under your chosen median and uncertainty assumptions.',
    formula: 'Σ(scenario probability × settlement payout)',
    aliases: ['Scenario-weighted payout'],
  },
  expectedPnl: {
    title: 'Expected profit / loss',
    what: 'The scenario-weighted average payout minus the simulated entry cost across all settlement prices. It is an expectation under the scenario distribution, not a guaranteed outcome.',
    read: 'Positive means the probability-weighted payout exceeds cost under your assumptions; negative means it falls short. A positive expectation can still accompany a high chance of loss or a large worst-case loss.',
    use: 'Use it to compare portfolios under the same scenario assumptions, together with probability of profit and the full payoff-by-price chart. Fees and slippage are not included.',
    formula: 'Scenario-weighted payout − simulation cost',
    aliases: ['Expected profit / loss'],
  },
  profitProbability: {
    title: 'Chance of positive P&L',
    what: 'The total scenario probability assigned to settlement-price regions where the simulated portfolio’s payout exceeds its entered cost.',
    read: 'It measures frequency, not payoff size. A portfolio can show a high chance of a small profit while retaining a low-probability large loss, or the reverse.',
    use: 'Use it with expected profit, maximum gain, maximum loss and the payoff chart to understand the trade-off between how often profit occurs and how large outcomes may be.',
    aliases: ['Chance of positive P&L'],
  },
};

const normalize = (value: string) => value
  .replace(/&gt;/g, '>')
  .replace(/&lt;/g, '<')
  .replace(/&amp;/g, '&')
  .replace(/\s+/g, ' ')
  .trim()
  .toLowerCase();

const ALIAS_TO_KEY = new Map<string, string>();
for (const [key, help] of Object.entries(METRIC_HELP)) {
  ALIAS_TO_KEY.set(normalize(help.title), key);
  for (const alias of help.aliases) ALIAS_TO_KEY.set(normalize(alias), key);
}

export function metricHelpKey(label: string): string | null {
  return ALIAS_TO_KEY.get(normalize(label)) ?? null;
}

function helpButton(key: string, label: string): string {
  return `<button type="button" class="metric-help-button" data-metric-help="${key}" aria-label="Explain ${label}" title="Explain this metric">i</button>`;
}

export function decorateMetricHelpHtml(html: string): string {
  const decorate = (_match: string, open: string, label: string, close: string) => {
    if (label.includes('metric-help-button')) return _match;
    const key = metricHelpKey(label);
    return key ? `${open}<span class="metric-label-text">${label}</span>${helpButton(key, label)}${close}` : _match;
  };
  return html
    .replace(/(<div class="k">)([^<]+)(<\/div>)/g, decorate)
    .replace(/(<th(?:\s[^>]*)?>)([^<]+)(<\/th>)/g, decorate);
}
