import type { AssetMarketSet } from './types.js';
import { bullishProbability } from './sentiment.engine.js';
import { sum } from './math.js';

/**
 * Crowd Positioning Engine
 * ────────────────────────
 * The prediction-market analog of AAII sentiment / CFTC positioning / Fear &
 * Greed: what share of (volume-weighted) crowd activity is positioned bullish vs
 * bearish vs neutral. Many traders care more about *positioning* than a single
 * sentiment score — extremes are contrarian signals.
 *
 * Each directional market is bucketed by its bullish probability:
 *   ≥ 0.55 → bullish,  ≤ 0.45 → bearish,  else neutral
 * and weighted by its USD volume. Pure & deterministic.
 */

export interface CrowdPositioning {
  asset: string;
  horizon: string;
  bullish: number; // % of volume, 0..100
  bearish: number;
  neutral: number;
  marketCount: number;
}

export function computePositioning(set: AssetMarketSet): CrowdPositioning {
  let bullVol = 0;
  let bearVol = 0;
  let neutralVol = 0;
  let count = 0;

  for (const m of set.markets) {
    const bp = bullishProbability(m);
    if (bp == null) continue; // non-directional market
    const w = Math.max(1, m.volumeUsd);
    count += 1;
    if (bp >= 0.55) bullVol += w;
    else if (bp <= 0.45) bearVol += w;
    else neutralVol += w;
  }

  const total = sum([bullVol, bearVol, neutralVol]);
  if (total <= 0) {
    return { asset: set.asset, horizon: set.horizon, bullish: 0, bearish: 0, neutral: 0, marketCount: count };
  }

  return {
    asset: set.asset,
    horizon: set.horizon,
    bullish: pct(bullVol, total),
    bearish: pct(bearVol, total),
    neutral: pct(neutralVol, total),
    marketCount: count,
  };
}

function pct(x: number, total: number): number {
  return Math.round((x / total) * 1000) / 10; // one decimal %
}
