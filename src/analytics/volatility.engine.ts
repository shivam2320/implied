import type { VolatilityRegime } from '@prisma/client';
import type { AssetMarketSet, MarketView } from './types.js';
import type { OutcomeUncertaintyResult } from '../types/domain.js';
import { impliedDispersion } from './expectedPrice.engine.js';
import { clamp, normalizedEntropy } from './math.js';

/**
 * Outcome Uncertainty Engine (formerly the structural Volatility engine)
 * ──────────────────────────────────────────────────────────────────────
 * Measures how dispersed vs concentrated market beliefs are — the *shape* of the
 * implied distribution. This is repositioned as "outcome uncertainty", NOT a
 * volatility/expected-move metric (active repricing lives in the Volatility-Flow
 * engine). Three orthogonal signals are blended:
 *
 *   1. Dispersion (CV) — coefficient of variation of the implied price
 *      distribution. Wider distribution ⇒ more uncertainty.
 *   2. Distribution entropy — how spread the probability mass is across range
 *      bars. A single dominant bar ⇒ low vol; uniform mass ⇒ high vol.
 *   3. Directional indecision — how close up/down markets sit to 50/50. A
 *      coin-flip market prices in a large two-sided move.
 *
 * The blend is mapped to a 0..1 score and bucketed into a regime.
 */

const REGIME_THRESHOLDS: Array<{ max: number; regime: VolatilityRegime }> = [
  { max: 0.2, regime: 'LOW' },
  { max: 0.4, regime: 'NORMAL' },
  { max: 0.6, regime: 'ELEVATED' },
  { max: 0.8, regime: 'HIGH' },
  { max: Infinity, regime: 'EXTREME' },
];

function regimeFor(score: number): VolatilityRegime {
  return REGIME_THRESHOLDS.find((t) => score <= t.max)!.regime;
}

function rangeProbabilities(markets: MarketView[]): number[] {
  return markets.filter((m) => m.marketType === 'PRICE_RANGE').map((m) => m.probability);
}

function directionalIndecision(markets: MarketView[]): number {
  const dirs = markets.filter((m) => m.marketType === 'UP_DOWN').map((m) => m.probability);
  if (dirs.length === 0) return 0;
  // 1 when all markets are exactly 50/50, 0 when fully one-sided.
  const avgDistanceFromHalf =
    dirs.reduce((acc, p) => acc + Math.abs(p - 0.5), 0) / dirs.length;
  return clamp(1 - avgDistanceFromHalf / 0.5, 0, 1);
}

export function computeOutcomeUncertainty(set: AssetMarketSet): OutcomeUncertaintyResult {
  const { std, mean } = impliedDispersion(set);
  const cv = mean && mean > 0 ? std / mean : 0;

  // CV typically lands in ~0..0.25 for these markets; scale so 0.20 ≈ "high".
  const cvComponent = clamp(cv / 0.25, 0, 1);
  const entropyComponent = normalizedEntropy(rangeProbabilities(set.markets));
  const indecisionComponent = directionalIndecision(set.markets);

  // Weighted blend — dispersion is the primary driver. (Formula unchanged.)
  const score = clamp(
    0.55 * cvComponent + 0.25 * entropyComponent + 0.2 * indecisionComponent,
    0,
    1,
  );

  return {
    asset: set.asset,
    score: Math.round(score * 1000) / 1000,
    regime: regimeFor(score),
    dispersion: Math.round(cvComponent * 1000) / 1000,
    entropy: Math.round(entropyComponent * 1000) / 1000,
    directionalIndecision: Math.round(indecisionComponent * 1000) / 1000,
  };
}
