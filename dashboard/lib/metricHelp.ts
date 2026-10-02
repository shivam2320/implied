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
    what: 'The middle of the fitted settlement-price distribution. Half of the implied probability lies below it and half lies above it.',
    read: 'Compare it with spot. A median above spot means the distribution is centered higher; a median below spot means it is centered lower. It is not a guaranteed or single expected settlement price.',
    use: 'Use it to summarize where the market-implied distribution is centered and to compare that center across time or expiries.',
    formula: 'P(settlement ≤ median) = 50%',
    aliases: ['Crowd-implied median', 'Median', 'Median now', 'Median then', 'Median vs spot', 'Median centering'],
  },
  finishAboveSpot: {
    title: 'Probability of finishing above spot',
    what: 'The fitted probability that BTC settles above the spot-price reference captured for this distribution.',
    read: '50% is balanced around spot. Above 50% places more implied mass above spot; below 50% places more below. Always read it with the settlement time.',
    use: 'Use it as a compact directional description of the distribution, not as a trade instruction.',
    formula: '1 − CDF(spot)',
    aliases: ['P(finish > spot)', 'P(> spot)', 'P(above spot)', 'P(>spot) estimator range'],
  },
  expectedRange50: {
    title: '50% expected range',
    what: 'The interval between the 25th and 75th percentiles of the settlement distribution.',
    read: 'The model assigns 50% probability to settlement inside this band and 50% outside it. A wider band means greater uncertainty.',
    use: 'Use it as the distribution’s central, everyday range and compare its width across expiries or over time.',
    formula: 'P25–P75',
    aliases: ['50% expected range', '50% Range', '50% width'],
  },
  expectedRange90: {
    title: '90% expected range',
    what: 'The interval between the 5th and 95th percentiles of the settlement distribution.',
    read: 'The model assigns 90% probability inside this band and 10% outside it—5% in each tail.',
    use: 'Use it to inspect broader tail uncertainty, stress ranges, and how risk changes across settlement dates.',
    formula: 'P05–P95',
    aliases: ['90% expected range', '90% width'],
  },
  dispersion: {
    title: 'Implied dispersion',
    what: 'A standardized measure of how spread out the fitted settlement distribution is.',
    read: 'Higher dispersion means the market allows a wider set of outcomes; lower dispersion means probability is more concentrated. It is distribution width, not options implied volatility.',
    use: 'Use it to compare uncertainty through time and across expiries on a consistent scale.',
    aliases: ['Implied dispersion', 'Annualized dispersion', 'Dispersion', 'Dispersion gap'],
  },
  distributionShift: {
    title: 'Distribution shift',
    what: 'The percentage change in the fitted median over the selected lookback window while keeping the same settlement series.',
    read: 'Positive means the distribution’s center moved higher; negative means it moved lower. Check the window and baseline timestamp.',
    use: 'Use it to identify repricing in the market-implied settlement outlook.',
    formula: '(current median ÷ baseline median) − 1',
    aliases: ['Median change · 24h', 'Distribution drift'],
  },
  drift: {
    title: 'Distribution drift',
    what: 'The displacement of the distribution’s center relative to its reference width.',
    read: 'Positive values indicate an upward displacement and negative values a downward displacement. Values near zero indicate little displacement.',
    use: 'Use it to compare directional displacement across distributions with different widths.',
    aliases: ['Drift'],
  },
  tailSkew: {
    title: 'Tail skew',
    what: 'A comparison of the probability assigned to equivalent downside and upside moves.',
    read: 'A downside-heavy value means relatively more probability in the left tail; an upside-heavy value means more in the right tail.',
    use: 'Use it to see whether the distribution is asymmetric even when its median is near spot.',
    aliases: ['Skew', '5% tail skew', 'Tail symmetry'],
  },
  quantileLoss: {
    title: '5% quantile loss',
    what: 'The return associated with the fifth percentile of settlement outcomes.',
    read: 'Only 5% of the fitted distribution lies below this return. A more negative number indicates a deeper modeled downside tail.',
    use: 'Use it as a downside threshold for scenario analysis and risk comparison.',
    formula: 'P(return ≤ quantile loss) = 5%',
    aliases: ['5% quantile loss'],
  },
  expectedShortfall: {
    title: 'Expected shortfall at 5%',
    what: 'The average return within the worst 5% of fitted settlement outcomes.',
    read: 'It is normally more negative than the 5% quantile loss because it averages outcomes beyond that threshold.',
    use: 'Use it to compare the modeled severity of extreme downside, not just the point where the tail begins.',
    formula: 'Average return conditional on being in the worst 5%',
    aliases: ['ES 5%'],
  },
  tailBalance: {
    title: '10% tail balance',
    what: 'The probability of a move at least 10% down divided by the probability of a move at least 10% up.',
    read: 'Above 1 means the downside tail is heavier; below 1 means the upside tail is heavier; 1 means balanced tails.',
    use: 'Use it to compare severe downside and upside asymmetry in one number.',
    formula: 'P(return ≤ −10%) ÷ P(return ≥ +10%)',
    aliases: ['10% tail balance'],
  },
  downsideProbability: {
    title: 'Downside probability',
    what: 'The fitted probability that BTC settles below a specified downside threshold.',
    read: 'The threshold is shown in the label. A larger percentage assigns more probability to settlement below that level.',
    use: 'Use it to compare downside-tail weight across time, thresholds, and settlement dates.',
    formula: 'CDF(downside threshold)',
    aliases: ['1σ downside P'],
  },
  residual: {
    title: 'Market–model residual',
    what: 'The difference between a contract’s observed market probability and the probability implied by the fitted distribution.',
    read: 'The sign shows which side is higher; the absolute size shows disagreement. Large residuals may reflect market noise, liquidity, semantics, or model limitations.',
    use: 'Use it to find contracts worth investigating and to diagnose fit quality—not as an automatic mispricing signal.',
    formula: 'Model probability − market probability',
    aliases: ['Residual', 'Resid', 'Largest residual', 'Fit vs quote', 'Fit agreement'],
  },
  effectiveMarkets: {
    title: 'Effective markets',
    what: 'The number of equally weighted markets that would provide the same amount of fitting information as the actual weighted inputs.',
    read: 'Higher is generally better. A value much lower than the raw market count means a few markets dominate the fit.',
    use: 'Use it to judge whether the distribution is broadly supported or concentrated in a small number of inputs.',
    aliases: ['Effective markets', 'Included inputs', 'Strike coverage'],
  },
  weightConcentration: {
    title: 'Weight concentration',
    what: 'A measure of how much the distribution fit depends on a small number of market inputs.',
    read: 'Higher values mean greater concentration and less diversified evidence. Lower values mean weights are spread more evenly.',
    use: 'Use it alongside effective markets and residuals to assess fit robustness.',
    aliases: ['Weight concentration'],
  },
  beliefFlow: {
    title: 'Belief flow',
    what: 'The signed 24-hour probability change weighted by recent market participation.',
    read: 'Positive values mean probability moved higher with capital behind it; negative values mean it moved lower. Larger absolute values indicate stronger repricing.',
    use: 'Use it to rank where meaningful probability changes are occurring, while still checking the underlying contract and liquidity.',
    formula: '24h probability change × capital weight',
    aliases: ['Belief Flow', 'Cap flow'],
  },
  informationVelocity: {
    title: 'Information velocity',
    what: 'The fastest recent probability-change rate across the available 1h, 4h, and 24h windows.',
    read: 'Higher values indicate faster repricing right now, regardless of direction.',
    use: 'Use it to identify markets where beliefs are changing unusually quickly.',
    formula: 'Maximum absolute probability change per hour',
    aliases: ['Velocity/h', 'Velocity', 'Daily rate'],
  },
  trendChange: {
    title: 'Change versus previous 24 hours',
    what: 'How much the latest 24-hour probability move differs from the move during the preceding 24 hours.',
    read: 'A large positive value means acceleration upward or a reversal from falling to rising. A large negative value means acceleration downward or a reversal from rising to falling.',
    use: 'Use it to distinguish continuation from a genuine break in a market’s recent direction.',
    formula: 'Latest 24h change − previous 24h change',
    aliases: ['Change vs previous', 'Latest 24h', 'Previous 24h'],
  },
  repricingScore: {
    title: 'Repricing score',
    what: 'A ranking score that combines the size of a 24-hour probability move with market participation.',
    read: 'Higher means a larger move occurred in a market with more capital or liquidity behind it. The sign is not retained in the score.',
    use: 'Use it to prioritize which changing markets to inspect first.',
    formula: '|24h probability change| × capital weight',
    aliases: ['Repricing score'],
  },
  holderAllocation: {
    title: 'Holder allocation',
    what: 'The share of covered wallet AUM positioned in an outcome or side.',
    read: 'Higher percentages mean more covered capital is allocated to that outcome. Coverage and freshness determine how representative it is.',
    use: 'Use it to compare positioning across wallet-size cohorts, not to infer that one cohort is necessarily better informed.',
    aliases: ['Outcome allocation', 'Large-holder allocation', 'Holder-cohort difference'],
  },
  holderSmartScore: {
    title: 'Holder smart score',
    what: 'A coverage-aware score based on a wallet cohort’s prior resolved positions, shrunk toward neutral when evidence is limited.',
    read: 'Higher indicates stronger historical outcomes in the scored sample. Always read it with scored coverage and sample limitations.',
    use: 'Use it as descriptive context for cohort history, not as proof of information advantage.',
    aliases: ['Holder smart score', 'Smart'],
  },
  concentration: {
    title: 'Position concentration',
    what: 'How much of covered AUM is concentrated in the largest displayed positions.',
    read: 'Higher values mean positioning depends more heavily on a few holders. HHI rises as concentration increases.',
    use: 'Use it to distinguish broad participation from whale-dominated positioning.',
    aliases: ['Top-one share', 'Top-five share', 'Top-five concentration', 'Listed-position HHI'],
  },
  calibration: {
    title: 'Calibration',
    what: 'Whether outcomes historically occurred at rates consistent with the probabilities assigned to them.',
    read: 'Good calibration means events assigned about 70% probability occur roughly 70% of the time over a sufficiently large sample.',
    use: 'Use it to assess historical reliability. Passing a test is evidence, not proof, and small samples remain uncertain.',
    aliases: ['PIT uniformity', 'Median estimator range', 'Estimator refits', 'Locally validated bins', '50% coverage', '90% coverage'],
  },
  scenarioCost: {
    title: 'Simulation cost',
    what: 'The total modeled amount paid for all selected binary contracts at the entered prices.',
    read: 'It is quantity multiplied by entry price for each position and then summed. It is a simulation; no money is deposited.',
    use: 'Use it as the portfolio’s initial outlay when comparing settlement payoffs.',
    formula: 'Σ(quantity × entry price)',
    aliases: ['Simulation cost'],
  },
  scenarioPayout: {
    title: 'Scenario-weighted payout',
    what: 'The average settlement payout after weighting every possible price region by your scenario probabilities.',
    read: 'This is the gross payout before subtracting simulation cost. It can be above or below the amount paid.',
    use: 'Use it with simulation cost to understand where expected profit or loss comes from.',
    formula: 'Σ(scenario probability × settlement payout)',
    aliases: ['Scenario-weighted payout'],
  },
  expectedPnl: {
    title: 'Expected profit / loss',
    what: 'The scenario-probability-weighted average portfolio profit or loss across possible settlement outcomes.',
    read: 'Positive means the modeled average payout exceeds cost under your scenario; negative means it does not. It is not the most likely single outcome.',
    use: 'Use it to compare portfolios under the same scenario assumptions and inspect sensitivity to those assumptions.',
    formula: 'Scenario-weighted payout − simulation cost',
    aliases: ['Expected profit / loss'],
  },
  profitProbability: {
    title: 'Chance of positive P&L',
    what: 'The scenario probability of settlement regions where the portfolio payoff is greater than its cost.',
    read: 'It measures frequency, not profit size. A high probability can still accompany a poor payoff ratio.',
    use: 'Use it together with expected P&L and best/worst outcomes rather than in isolation.',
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
