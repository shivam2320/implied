import { clamp } from './math.js';

/**
 * Divergence → Trade Candidates
 * ─────────────────────────────
 * Packages the raw divergence signals into the explicit, trader-facing cases the
 * product surfaces, each turned into a directional trade candidate. Three lenses:
 *
 *   • Spot divergence     — prediction-market sentiment vs how spot has actually
 *                           moved (the four PM×spot cases).
 *   • Smart-money         — deep-market cohort leaning away from retail.
 *   • Narrative           — a narrative repricing up while the exposed asset's
 *                           spot fails to react.
 *
 * Pure & deterministic; the service assembles the numeric inputs from the DB.
 */

export type DivergenceCase =
  | 'PM_BULLISH_SPOT_FLAT'
  | 'PM_BULLISH_SPOT_FALLING'
  | 'PM_BEARISH_SPOT_FLAT'
  | 'PM_BEARISH_SPOT_RISING'
  | 'SMART_MONEY_BULLISH'
  | 'SMART_MONEY_BEARISH'
  | 'NARRATIVE_AHEAD_OF_SPOT';

export interface DivergenceInput {
  asset: string;
  sentimentScore: number; // -1..1
  conviction: number; // 0..1
  spotReturnPct: number | null; // trailing-window spot return, %
  smartMoneyGap: number | null; // smart − retail sentiment, [-1,1]
  smartMoneyConfidence: number; // 0..1
  narratives: Array<{ key: string; label: string; momentum: number; aggregateProbability: number }>;
}

export interface TradeCandidate {
  asset: string;
  case: DivergenceCase;
  direction: 'LONG' | 'SHORT';
  confidence: number; // 0..1
  rationale: string;
  evidence: Record<string, number | string>;
}

const FLAT = 0.5; // |spot move %| below this is "flat"
const SENT = 0.15; // |sentiment| above this is directional
const GAP = 0.15; // |smart-retail gap| above this is a divergence
const NARR_MOMENTUM = 0.03; // narrative move that counts as "repricing up"

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

export function buildTradeCandidates(input: DivergenceInput): TradeCandidate[] {
  const out: TradeCandidate[] = [];
  const { asset, sentimentScore, conviction, spotReturnPct, smartMoneyGap } = input;

  // ── Spot divergence: the four PM × spot cases ──
  if (spotReturnPct != null && conviction > 0.2) {
    const flat = Math.abs(spotReturnPct) < FLAT;
    const falling = spotReturnPct <= -FLAT;
    const rising = spotReturnPct >= FLAT;
    const bullish = sentimentScore > SENT;
    const bearish = sentimentScore < -SENT;
    const mag = clamp(Math.abs(sentimentScore), 0, 1);
    const conf = (bonus: number) => round3(clamp(0.5 * conviction + 0.4 * mag + bonus, 0, 1));

    if (bullish && flat) {
      out.push(candidate(asset, 'PM_BULLISH_SPOT_FLAT', 'LONG', conf(0),
        `${asset} prediction markets are bullish (sentiment ${sentimentScore.toFixed(2)}) while spot is flat (${spotReturnPct.toFixed(2)}%)`,
        { sentimentScore, spotReturnPct, conviction }));
    } else if (bullish && falling) {
      // Markets bullish while spot falls — the strongest mean-reversion setup.
      out.push(candidate(asset, 'PM_BULLISH_SPOT_FALLING', 'LONG', conf(0.1),
        `${asset} prediction markets stay bullish (sentiment ${sentimentScore.toFixed(2)}) while spot falls (${spotReturnPct.toFixed(2)}%)`,
        { sentimentScore, spotReturnPct, conviction }));
    }
    if (bearish && flat) {
      out.push(candidate(asset, 'PM_BEARISH_SPOT_FLAT', 'SHORT', conf(0),
        `${asset} prediction markets are bearish (sentiment ${sentimentScore.toFixed(2)}) while spot is flat (${spotReturnPct.toFixed(2)}%)`,
        { sentimentScore, spotReturnPct, conviction }));
    } else if (bearish && rising) {
      out.push(candidate(asset, 'PM_BEARISH_SPOT_RISING', 'SHORT', conf(0.1),
        `${asset} prediction markets stay bearish (sentiment ${sentimentScore.toFixed(2)}) while spot rises (${spotReturnPct.toFixed(2)}%)`,
        { sentimentScore, spotReturnPct, conviction }));
    }
  }

  // ── Smart-money divergence: deep cohort leaning away from retail ──
  if (smartMoneyGap != null && Math.abs(smartMoneyGap) >= GAP) {
    const conf = round3(clamp(0.5 * input.smartMoneyConfidence + 0.5 * clamp(Math.abs(smartMoneyGap) / 0.4, 0, 1), 0, 1));
    if (smartMoneyGap >= GAP) {
      out.push(candidate(asset, 'SMART_MONEY_BULLISH', 'LONG', conf,
        `Deep ${asset} markets are more bullish than retail (gap +${smartMoneyGap.toFixed(2)})`,
        { smartMoneyGap, smartMoneyConfidence: input.smartMoneyConfidence }));
    } else {
      out.push(candidate(asset, 'SMART_MONEY_BEARISH', 'SHORT', conf,
        `Deep ${asset} markets are more bearish than retail (gap ${smartMoneyGap.toFixed(2)})`,
        { smartMoneyGap, smartMoneyConfidence: input.smartMoneyConfidence }));
    }
  }

  // ── Narrative divergence: narrative repricing up while spot lags ──
  const spotLagging = spotReturnPct == null || spotReturnPct < FLAT;
  if (spotLagging) {
    const lead = input.narratives
      .filter((n) => n.momentum >= NARR_MOMENTUM)
      .sort((a, b) => b.momentum - a.momentum)[0];
    if (lead) {
      const conf = round3(clamp(0.4 + clamp(lead.momentum / 0.1, 0, 1) * 0.4, 0, 1));
      out.push(candidate(asset, 'NARRATIVE_AHEAD_OF_SPOT', 'LONG', conf,
        `Narrative "${lead.label}" is repricing up (momentum +${lead.momentum.toFixed(3)}) while ${asset} spot lags`,
        { narrative: lead.key, narrativeMomentum: round3(lead.momentum), spotReturnPct: spotReturnPct ?? 'n/a' }));
    }
  }

  return out.sort((a, b) => b.confidence - a.confidence);
}

function candidate(
  asset: string,
  c: DivergenceCase,
  direction: 'LONG' | 'SHORT',
  confidence: number,
  rationale: string,
  evidence: Record<string, number | string>,
): TradeCandidate {
  return { asset, case: c, direction, confidence, rationale, evidence };
}
