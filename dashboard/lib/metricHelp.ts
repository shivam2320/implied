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
    what: 'The middle price expected by the market. There is a 50% chance of finishing below it and a 50% chance of finishing above it.',
    read: 'Compare it with the current BTC price. Higher means the market leans upward; lower means it leans downward.',
    use: 'It quickly shows where the market thinks BTC may settle.',
    formula: 'P(settlement ≤ median) = 50%',
    aliases: ['Crowd-implied median', 'Median', 'Median now', 'Median then', 'Median vs spot', 'Median centering'],
  },
  finishAboveSpot: {
    title: 'Probability of finishing above spot',
    what: 'The chance that BTC finishes above its current price at settlement.',
    read: 'Above 50% leans upward. Below 50% leans downward.',
    use: 'It gives a quick view of the market’s direction for this settlement.',
    formula: '1 − CDF(spot)',
    aliases: ['P(finish > spot)', 'P(> spot)', 'P(above spot)', 'P(>spot) estimator range'],
  },
  expectedRange50: {
    title: '50% expected range',
    what: 'The price range containing the middle 50% of possible outcomes.',
    read: 'A wider range means more uncertainty. A narrower range means more agreement.',
    use: 'It shows the market’s most likely central price area.',
    formula: 'P25–P75',
    aliases: ['50% expected range', '50% Range', '50% width'],
  },
  expectedRange90: {
    title: '90% expected range',
    what: 'The wider price range containing 90% of possible outcomes.',
    read: 'Only 10% of outcomes sit outside this range.',
    use: 'It shows a broader best-to-worst range for planning risk.',
    formula: 'P05–P95',
    aliases: ['90% expected range', '90% width'],
  },
  dispersion: {
    title: 'Implied dispersion',
    what: 'A measure of how widely spread the possible settlement prices are.',
    read: 'Higher means more uncertainty. Lower means outcomes are grouped more closely.',
    use: 'It helps compare uncertainty across dates and over time.',
    aliases: ['Implied dispersion', 'Annualized dispersion', 'Dispersion', 'Dispersion gap'],
  },
  distributionShift: {
    title: 'Distribution shift',
    what: 'How much the market’s middle expected price changed during the selected period.',
    read: 'Positive means it moved higher. Negative means it moved lower.',
    use: 'It shows whether the market outlook is being repriced.',
    formula: '(current median ÷ baseline median) − 1',
    aliases: ['Median change · 24h', 'Distribution drift'],
  },
  drift: {
    title: 'Distribution drift',
    what: 'How far the expected price has moved compared with the usual range.',
    read: 'Positive is upward, negative is downward, and near zero means little change.',
    use: 'It makes shifts comparable even when market uncertainty differs.',
    aliases: ['Drift'],
  },
  tailSkew: {
    title: 'Tail skew',
    what: 'A comparison of large downside moves with equally large upside moves.',
    read: 'Downside-heavy means more risk below. Upside-heavy means more chance above.',
    use: 'It shows which side of the market has the heavier tail.',
    aliases: ['Skew', '5% tail skew', 'Tail symmetry'],
  },
  quantileLoss: {
    title: '5% quantile loss',
    what: 'The loss level reached only in the worst 5% of outcomes.',
    read: 'A more negative number means a worse downside case.',
    use: 'It provides a clear downside threshold for stress testing.',
    formula: 'P(return ≤ quantile loss) = 5%',
    aliases: ['5% quantile loss'],
  },
  expectedShortfall: {
    title: 'Expected shortfall at 5%',
    what: 'The average loss across the worst 5% of outcomes.',
    read: 'More negative means the extreme downside is more severe.',
    use: 'It shows how bad losses may be after entering the worst tail.',
    formula: 'Average return conditional on being in the worst 5%',
    aliases: ['ES 5%'],
  },
  tailBalance: {
    title: '10% tail balance',
    what: 'Compares the chance of falling 10% with the chance of rising 10%.',
    read: 'Above 1 favors downside risk, below 1 favors upside, and 1 is balanced.',
    use: 'It summarizes large-move risk on both sides.',
    formula: 'P(return ≤ −10%) ÷ P(return ≥ +10%)',
    aliases: ['10% tail balance'],
  },
  downsideProbability: {
    title: 'Downside probability',
    what: 'The chance that BTC finishes below the shown price level.',
    read: 'A higher percentage means a greater chance of finishing below that level.',
    use: 'It helps compare downside risk across prices and settlement dates.',
    formula: 'CDF(downside threshold)',
    aliases: ['1σ downside P'],
  },
  residual: {
    title: 'Market–model residual',
    what: 'The difference between the contract’s market price and the dashboard’s estimated probability.',
    read: 'A larger number means the market and model disagree more.',
    use: 'It highlights contracts that may need closer inspection.',
    formula: 'Model probability − market probability',
    aliases: ['Residual', 'Resid', 'Largest residual', 'Fit vs quote', 'Fit agreement'],
  },
  effectiveMarkets: {
    title: 'Effective markets',
    what: 'How many markets meaningfully contribute to the estimate.',
    read: 'Higher means the estimate uses broader evidence. Low means a few markets dominate.',
    use: 'It helps judge how well supported the estimate is.',
    aliases: ['Effective markets', 'Included inputs', 'Strike coverage'],
  },
  weightConcentration: {
    title: 'Weight concentration',
    what: 'How strongly the estimate depends on only a few markets.',
    read: 'Higher means fewer markets have more influence.',
    use: 'It helps identify estimates that rely on narrow evidence.',
    aliases: ['Weight concentration'],
  },
  beliefFlow: {
    title: 'Belief flow',
    what: 'A 24-hour probability move adjusted for how active the market is.',
    read: 'Positive moved up, negative moved down, and larger values show stronger moves.',
    use: 'It helps find important probability changes backed by market activity.',
    formula: '24h probability change × capital weight',
    aliases: ['Belief Flow', 'Cap flow'],
  },
  informationVelocity: {
    title: 'Information velocity',
    what: 'How quickly a market’s probability is changing.',
    read: 'Higher means faster change, regardless of direction.',
    use: 'It highlights markets reacting unusually quickly.',
    formula: 'Maximum absolute probability change per hour',
    aliases: ['Velocity/h', 'Velocity', 'Daily rate'],
  },
  trendChange: {
    title: 'Change versus previous 24 hours',
    what: 'Compares today’s probability move with the previous day’s move.',
    read: 'A large value means the trend accelerated or changed direction.',
    use: 'It helps separate a continuing trend from a new shift.',
    formula: 'Latest 24h change − previous 24h change',
    aliases: ['Change vs previous', 'Latest 24h', 'Previous 24h'],
  },
  repricingScore: {
    title: 'Repricing score',
    what: 'A score combining the size of a probability move with market activity.',
    read: 'Higher means a larger, better-supported move.',
    use: 'It helps rank which changing markets to inspect first.',
    formula: '|24h probability change| × capital weight',
    aliases: ['Repricing score'],
  },
  holderAllocation: {
    title: 'Holder allocation',
    what: 'The share of tracked money positioned on each outcome.',
    read: 'A higher percentage means more tracked money is on that side.',
    use: 'It shows how different holder groups are positioned.',
    aliases: ['Outcome allocation', 'Large-holder allocation', 'Holder-cohort difference'],
  },
  holderSmartScore: {
    title: 'Holder smart score',
    what: 'A score based on how a holder group performed in past resolved markets.',
    read: 'Higher means better past results, but small samples are less reliable.',
    use: 'It adds historical context; it does not prove that a group is better informed.',
    aliases: ['Holder smart score', 'Smart'],
  },
  concentration: {
    title: 'Position concentration',
    what: 'How much tracked money is controlled by the largest positions.',
    read: 'Higher means a few large holders dominate.',
    use: 'It shows whether positioning is broad or whale-driven.',
    aliases: ['Top-one share', 'Top-five share', 'Top-five concentration', 'Listed-position HHI'],
  },
  calibration: {
    title: 'Calibration',
    what: 'Checks whether past probabilities matched what actually happened.',
    read: 'A well-calibrated 70% event should happen about 70% of the time.',
    use: 'It helps judge past reliability, while remembering that small samples are uncertain.',
    aliases: ['PIT uniformity', 'Median estimator range', 'Estimator refits', 'Locally validated bins', '50% coverage', '90% coverage'],
  },
  scenarioCost: {
    title: 'Simulation cost',
    what: 'The total simulated price of all selected contracts.',
    read: 'Quantity is multiplied by entry price and added together. No real money is deposited.',
    use: 'It is the starting cost used to calculate simulated profit or loss.',
    formula: 'Σ(quantity × entry price)',
    aliases: ['Simulation cost'],
  },
  scenarioPayout: {
    title: 'Scenario-weighted payout',
    what: 'The average simulated payout across all possible outcomes.',
    read: 'This is before subtracting the simulation cost.',
    use: 'Compare it with cost to understand expected profit or loss.',
    formula: 'Σ(scenario probability × settlement payout)',
    aliases: ['Scenario-weighted payout'],
  },
  expectedPnl: {
    title: 'Expected profit / loss',
    what: 'The average simulated profit or loss across all outcomes.',
    read: 'Positive means average payout is above cost. Negative means it is below cost.',
    use: 'It helps compare portfolios using the same scenario assumptions.',
    formula: 'Scenario-weighted payout − simulation cost',
    aliases: ['Expected profit / loss'],
  },
  profitProbability: {
    title: 'Chance of positive P&L',
    what: 'The chance that the simulated portfolio finishes with a profit.',
    read: 'It shows how often profit occurs, not how large the profit is.',
    use: 'Read it together with expected profit and the best and worst outcomes.',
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
