import type { SentimentLabel } from '@prisma/client';
import type { AssetMarketSet, MarketView } from './types.js';
import type { SentimentResult, BreakoutResult } from '../types/domain.js';
import { clamp, ratePerHour, tanhScale, weightedMean } from './math.js';

/**
 * Sentiment Engine
 * ────────────────
 * Converts directional prediction markets into a bounded bullish/bearish score
 * plus its first and second derivatives (momentum, acceleration) and a
 * conviction measure.
 *
 *   • Bias       — volume-weighted bullish probability across directional and
 *                  upside markets, recentered to [-1, 1].
 *   • Momentum   — volume-weighted OLS slope of each market's probability series
 *                  (per hour), sign-aligned to "bullish".
 *   • Acceleration — change in momentum between the older and newer half of the
 *                  window (second derivative proxy).
 *   • Conviction — blend of log-scaled volume and cross-market agreement.
 */

/** A market's contribution to "bullish probability" in [0,1], or null if N/A. */
function bullishProbability(m: MarketView, spot: number | null): number | null {
  switch (m.marketType) {
    case 'UP_DOWN':
      return m.structure.kind === 'UP_DOWN' && m.structure.direction === 'down'
        ? 1 - m.probability
        : m.probability;
    case 'HIT_PRICE': {
      if (m.structure.kind !== 'HIT_PRICE') return m.probability;
      const upside =
        spot == null ? m.structure.comparator === 'gte' : m.structure.strike >= spot;
      // Probability of an *upside* outcome is bullish; downside hit is bearish.
      if (m.structure.comparator === 'gte') return upside ? m.probability : 1 - m.probability;
      return upside ? 1 - m.probability : m.probability;
    }
    default:
      return null;
  }
}

export function computeSentiment(set: AssetMarketSet): SentimentResult {
  const contributing = set.markets
    .map((m) => ({ m, bull: bullishProbability(m, set.spot) }))
    .filter((x): x is { m: MarketView; bull: number } => x.bull != null);

  if (contributing.length === 0) {
    return {
      asset: set.asset,
      score: 0,
      label: 'NEUTRAL',
      momentum: 0,
      acceleration: 0,
      conviction: 0,
    };
  }

  const weights = contributing.map((c) => Math.max(1, c.m.volumeUsd));
  const bullProbs = contributing.map((c) => c.bull);
  const meanBull = weightedMean(bullProbs, weights) ?? 0.5;
  const bias = (meanBull - 0.5) * 2; // [-1, 1]

  // Momentum: volume-weighted slope of each market's bullish-prob series.
  const slopes: number[] = [];
  const accelParts: number[] = [];
  for (const c of contributing) {
    const s = c.m.series;
    if (s.length < 3) {
      slopes.push(0);
      accelParts.push(0);
      continue;
    }
    // Re-orient the series to "bullish probability" for down-markets.
    const flip = c.m.marketType === 'UP_DOWN' && c.m.structure.kind === 'UP_DOWN' && c.m.structure.direction === 'down';
    const oriented = s.map((pt) => ({ t: pt.t, p: flip ? 1 - pt.p : pt.p }));
    const slope = ratePerHour(oriented);
    slopes.push(slope);

    const mid = Math.floor(oriented.length / 2);
    const slopeOld = ratePerHour(oriented.slice(0, mid + 1));
    const slopeNew = ratePerHour(oriented.slice(mid));
    accelParts.push(slopeNew - slopeOld);
  }

  const momentum = weightedMean(slopes, weights) ?? 0;
  const acceleration = weightedMean(accelParts, weights) ?? 0;

  // Conviction: volume scale × agreement (inverse dispersion of bullish probs).
  const totalVol = weights.reduce((a, b) => a + b, 0);
  const volScale = clamp(Math.log10(totalVol + 1) / 7, 0, 1); // ~10M volume ⇒ ~1
  const spread =
    bullProbs.reduce((acc, p) => acc + Math.abs(p - meanBull), 0) / bullProbs.length;
  const agreement = clamp(1 - spread / 0.5, 0, 1);
  const conviction = clamp(0.6 * volScale + 0.4 * agreement, 0, 1);

  // Score blends static bias with momentum (momentum scaled up since slopes are small).
  const score = clamp(tanhScale(0.7 * bias + 12 * momentum), -1, 1);

  return {
    asset: set.asset,
    score: Math.round(score * 1000) / 1000,
    label: labelFor(score),
    momentum: Math.round(momentum * 1e6) / 1e6,
    acceleration: Math.round(acceleration * 1e6) / 1e6,
    conviction: Math.round(conviction * 1000) / 1000,
  };
}

function labelFor(score: number): SentimentLabel {
  if (score <= -0.5) return 'STRONGLY_BEARISH';
  if (score <= -0.15) return 'BEARISH';
  if (score < 0.15) return 'NEUTRAL';
  if (score < 0.5) return 'BULLISH';
  return 'STRONGLY_BULLISH';
}

/**
 * Breakout probability: how likely the asset is to break a key upside level
 * soon. Driven by upside HIT_PRICE markets near/above spot, weighted by volume,
 * and boosted when those probabilities are themselves rising.
 */
export function computeBreakout(set: AssetMarketSet): BreakoutResult {
  const upsideHits = set.markets.filter(
    (m) =>
      m.marketType === 'HIT_PRICE' &&
      m.structure.kind === 'HIT_PRICE' &&
      m.structure.comparator === 'gte' &&
      (set.spot == null || m.structure.strike >= set.spot),
  );

  if (upsideHits.length === 0) {
    return { asset: set.asset, breakoutProbability: 0 };
  }

  const weights = upsideHits.map((m) => Math.max(1, m.volumeUsd));
  const base = weightedMean(
    upsideHits.map((m) => m.probability),
    weights,
  ) ?? 0;

  // Momentum boost: bounded contribution from how fast these odds are rising.
  const slopes = upsideHits.map((m) => (m.series.length < 3 ? 0 : ratePerHour(m.series)));
  const momentum = weightedMean(slopes, weights) ?? 0;
  const boosted = clamp(base + 0.2 * Math.tanh(Math.max(0, momentum) * 6), 0, 1);

  return { asset: set.asset, breakoutProbability: Math.round(boosted * 1000) / 1000 };
}
