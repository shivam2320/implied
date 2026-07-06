import { clamp, mean } from './math.js';

/**
 * Cross-Market Risk Regime Engine
 * ───────────────────────────────
 * Collapses the whole board — crypto sentiment plus the macro/regulatory
 * narratives — into one risk-on / risk-off regime score. This is the top-level
 * "what mood is the market in?" gauge.
 *
 * Risk-ON drivers : bullish crypto sentiment, Fed easing odds, ETF approval odds,
 *                   favorable legislation odds.
 * Risk-OFF drivers: bearish crypto sentiment, recession odds, regulatory
 *                   crackdown odds.
 *
 * Missing narratives default to a neutral 0.5 so absent data doesn't skew the
 * regime. Pure & deterministic.
 */

export type Regime = 'RISK_ON' | 'RISK_OFF' | 'NEUTRAL';

/** The six market states the product detects transitions between (+ NEUTRAL). */
export type RegimeState =
  | 'RISK_ON'
  | 'RISK_OFF'
  | 'LIQUIDITY_EXPANSION'
  | 'LIQUIDITY_CONTRACTION'
  | 'REGULATORY_OPTIMISM'
  | 'REGULATORY_FEAR'
  | 'NEUTRAL';

export interface RegimeInput {
  assetSentiments: Array<{ asset: string; score: number }>; // score ∈ [-1,1]
  narratives: Array<{ key: string; aggregateProbability: number }>;
}

export interface RegimeResult {
  riskOnScore: number; // 0..100
  riskOffScore: number; // 0..100 (= 100 − riskOnScore)
  regime: Regime;
  /** Headline state: the axis deviating most strongly from neutral. */
  state: RegimeState;
  /** Each axis as a 0..100 score (>50 = the first-named direction). */
  axes: {
    risk: number; // >50 risk-on
    liquidity: number; // >50 expansion
    regulatory: number; // >50 optimism
  };
  components: {
    cryptoSentiment: number; // -1..1
    fedEasing: number; // 0..1
    etfApproval: number; // 0..1
    legislation: number; // 0..1
    recession: number; // 0..1
    crackdown: number; // 0..1
  };
}

function narr(narratives: RegimeInput['narratives'], key: string, fallback = 0.5): number {
  const hit = narratives.find((n) => n.key === key);
  return hit ? clamp(hit.aggregateProbability, 0, 1) : fallback;
}

export function computeRegime(input: RegimeInput): RegimeResult {
  const cryptoSentiment = input.assetSentiments.length
    ? clamp(mean(input.assetSentiments.map((s) => s.score)), -1, 1)
    : 0;
  const sentimentPos = (cryptoSentiment + 1) / 2; // → [0,1]

  const fedEasing = narr(input.narratives, 'fed-easing');
  // ETF narrative key varies per asset; take the strongest ETF-tagged narrative.
  const etfApproval = Math.max(
    narr(input.narratives, 'eth-etf'),
    narr(input.narratives, 'sol-etf'),
  );
  const legislation = narr(input.narratives, 'crypto-legislation');
  const recession = narr(input.narratives, 'recession-risk');
  const crackdown = narr(input.narratives, 'regulatory-crackdown');

  // Weighted pools (sentiment is the dominant driver on each side).
  const riskOnRaw =
    0.45 * sentimentPos + 0.2 * fedEasing + 0.2 * etfApproval + 0.15 * legislation;
  const riskOffRaw = 0.45 * (1 - sentimentPos) + 0.3 * recession + 0.25 * crackdown;

  const total = riskOnRaw + riskOffRaw;
  const riskOnScore = total > 0 ? Math.round((riskOnRaw / total) * 100) : 50;
  const riskOffScore = 100 - riskOnScore;

  const regime: Regime = riskOnScore >= 60 ? 'RISK_ON' : riskOnScore <= 40 ? 'RISK_OFF' : 'NEUTRAL';

  // ── Liquidity axis: Fed easing odds (less recession) ⇒ expansion ──
  const liquidity = Math.round(clamp(0.7 * fedEasing + 0.3 * (1 - recession), 0, 1) * 100);

  // ── Regulatory axis: optimism (legislation + ETF) vs fear (crackdown) ──
  const regBull = (legislation + etfApproval) / 2;
  const regSum = regBull + crackdown;
  const regulatory = regSum > 0 ? Math.round((regBull / regSum) * 100) : 50;

  const state = headlineState(riskOnScore, liquidity, regulatory);

  return {
    riskOnScore,
    riskOffScore,
    regime,
    state,
    axes: { risk: riskOnScore, liquidity, regulatory },
    components: {
      cryptoSentiment: round3(cryptoSentiment),
      fedEasing: round3(fedEasing),
      etfApproval: round3(etfApproval),
      legislation: round3(legislation),
      recession: round3(recession),
      crackdown: round3(crackdown),
    },
  };
}

/**
 * Pick the headline state as the axis with the largest deviation from neutral
 * (50). Below a minimum deviation the board is genuinely NEUTRAL.
 */
function headlineState(risk: number, liquidity: number, regulatory: number): RegimeState {
  const MIN_DEV = 10;
  const axes: Array<{ dev: number; hi: RegimeState; lo: RegimeState; score: number }> = [
    { dev: Math.abs(risk - 50), hi: 'RISK_ON', lo: 'RISK_OFF', score: risk },
    { dev: Math.abs(liquidity - 50), hi: 'LIQUIDITY_EXPANSION', lo: 'LIQUIDITY_CONTRACTION', score: liquidity },
    { dev: Math.abs(regulatory - 50), hi: 'REGULATORY_OPTIMISM', lo: 'REGULATORY_FEAR', score: regulatory },
  ];
  const top = axes.reduce((a, b) => (b.dev > a.dev ? b : a));
  if (top.dev < MIN_DEV) return 'NEUTRAL';
  return top.score >= 50 ? top.hi : top.lo;
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
