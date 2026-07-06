import type { AssetMarketSet } from './types.js';
import { impliedBars, cdfBelow } from './expectedPrice.engine.js';

/**
 * Probability Skew Engine
 * ───────────────────────
 * The options-desk view of the implied distribution: are traders pricing
 * moonshots or crashes? We compare the probability mass in the upside tail vs
 * the downside tail (±10% from spot by default):
 *
 *   upsideTail   = P(price ≥ spot × 1.10) × 100
 *   downsideTail = P(price ≤ spot × 0.90) × 100
 *   skew         = upsideTail / downsideTail        (>1 = upside-skewed)
 *
 * Pure & deterministic.
 */

const TAIL_PCT = 0.1; // ±10%

export interface SkewResult {
  asset: string;
  horizon: string;
  upsideTail: number | null; // %
  downsideTail: number | null; // %
  skew: number | null; // ratio
  bias: 'UPSIDE' | 'DOWNSIDE' | 'BALANCED';
}

export function computeSkew(set: AssetMarketSet): SkewResult {
  const { bars } = impliedBars(set);
  if (set.spot == null || set.spot <= 0 || bars.length === 0) {
    return { asset: set.asset, horizon: set.horizon, upsideTail: null, downsideTail: null, skew: null, bias: 'BALANCED' };
  }

  const upsideTail = (1 - cdfBelow(bars, set.spot * (1 + TAIL_PCT))) * 100;
  const downsideTail = cdfBelow(bars, set.spot * (1 - TAIL_PCT)) * 100;

  // Guard the ratio against a ~zero denominator.
  const skew = downsideTail > 0.01 ? upsideTail / downsideTail : upsideTail > 0.01 ? 99 : 1;
  const bias = skew >= 1.25 ? 'UPSIDE' : skew <= 0.8 ? 'DOWNSIDE' : 'BALANCED';

  return {
    asset: set.asset,
    horizon: set.horizon,
    upsideTail: round2(upsideTail),
    downsideTail: round2(downsideTail),
    skew: round2(skew),
    bias,
  };
}

function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
