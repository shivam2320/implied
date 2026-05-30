import type { AssetMarketSet, MarketView } from './types.js';
import type { ExpectedPriceResult, DistributionPoint, PriceDistribution } from '../types/domain.js';
import { weightedMean, weightedStd, weightedPercentile, sum } from './math.js';

/**
 * Expected Price Engine
 * ─────────────────────
 * Reconstructs an implied price distribution for an asset from its
 * price-structured prediction markets, then derives the expected price, a
 * confidence interval and expected move.
 *
 * Two market shapes carry price information:
 *   • PRICE_RANGE markets give P(price ∈ [lower, upper]) directly — these form
 *     a (near) partition of the price axis, so we treat each as a histogram bar.
 *   • HIT_PRICE markets give a survival function P(price ≥ strike); differencing
 *     consecutive strikes yields the mass between them. Used as a fallback /
 *     supplement when ranges are sparse.
 *
 * Open-ended ranges (missing lower/upper) are closed off using a width-multiple
 * of the neighbouring bar so the tails contribute finite, sensible mass.
 */

interface Bar {
  lo: number;
  hi: number;
  mid: number;
  weight: number; // probability mass
}

function rangeBars(markets: MarketView[]): Bar[] {
  const ranges = markets.filter(
    (m) => m.marketType === 'PRICE_RANGE' && m.structure.kind === 'PRICE_RANGE',
  );
  if (ranges.length === 0) return [];

  // Estimate a typical bar width to close open-ended bounds.
  const widths = ranges
    .map((m) => (m.structure.kind === 'PRICE_RANGE' ? m.structure : null))
    .filter((s): s is { kind: 'PRICE_RANGE'; lower: number | null; upper: number | null } => !!s)
    .filter((s) => s.lower != null && s.upper != null)
    .map((s) => (s.upper as number) - (s.lower as number));
  const typicalWidth = widths.length ? sum(widths) / widths.length : 0;

  const bars: Bar[] = [];
  for (const m of ranges) {
    if (m.structure.kind !== 'PRICE_RANGE') continue;
    let { lower, upper } = m.structure;
    if (lower == null && upper == null) continue;
    if (lower == null) lower = (upper as number) - (typicalWidth || (upper as number) * 0.1);
    if (upper == null) upper = (lower as number) + (typicalWidth || (lower as number) * 0.1);
    bars.push({ lo: lower, hi: upper, mid: (lower + upper) / 2, weight: m.probability });
  }
  return bars;
}

/** Build histogram bars from HIT_PRICE survival probabilities. */
function hitBars(markets: MarketView[], spot: number | null): Bar[] {
  const hits = markets
    .filter((m) => m.marketType === 'HIT_PRICE' && m.structure.kind === 'HIT_PRICE')
    .map((m) => ({
      strike: m.structure.kind === 'HIT_PRICE' ? m.structure.strike : 0,
      comparator: m.structure.kind === 'HIT_PRICE' ? m.structure.comparator : 'gte',
      p: m.probability,
    }))
    // normalize everything to an upside survival function P(price ≥ strike)
    .map((h) => ({ strike: h.strike, survival: h.comparator === 'gte' ? h.p : 1 - h.p }))
    .sort((a, b) => a.strike - b.strike);

  if (hits.length === 0) return [];

  const bars: Bar[] = [];
  const anchor = spot ?? hits[0]!.strike * 0.8;
  // Mass below the lowest strike = 1 - S(lowest)
  const firstStrike = hits[0]!.strike;
  const belowMass = Math.max(0, 1 - hits[0]!.survival);
  if (belowMass > 0) {
    const lo = Math.min(anchor, firstStrike * 0.85);
    bars.push({ lo, hi: firstStrike, mid: (lo + firstStrike) / 2, weight: belowMass });
  }
  for (let i = 0; i < hits.length - 1; i++) {
    const mass = Math.max(0, hits[i]!.survival - hits[i + 1]!.survival);
    if (mass <= 0) continue;
    bars.push({
      lo: hits[i]!.strike,
      hi: hits[i + 1]!.strike,
      mid: (hits[i]!.strike + hits[i + 1]!.strike) / 2,
      weight: mass,
    });
  }
  // Upper tail above the highest strike
  const last = hits[hits.length - 1]!;
  if (last.survival > 0) {
    const hi = last.strike * 1.25;
    bars.push({ lo: last.strike, hi, mid: (last.strike + hi) / 2, weight: last.survival });
  }
  return bars;
}

function toDistribution(bars: Bar[], method: PriceDistribution['method']): PriceDistribution {
  const total = sum(bars.map((b) => b.weight));
  const sorted = [...bars].sort((a, b) => a.mid - b.mid);
  let cum = 0;
  const points: DistributionPoint[] = sorted.map((b) => {
    const probability = total > 0 ? b.weight / total : 0;
    cum += probability;
    return { price: Math.round(b.mid), probability: round4(probability), cumulative: round4(cum) };
  });
  return { method, points };
}

function round4(x: number): number {
  return Math.round(x * 10_000) / 10_000;
}

export function computeExpectedPrice(set: AssetMarketSet): ExpectedPriceResult {
  const ranges = rangeBars(set.markets);
  const hits = hitBars(set.markets, set.spot);

  // Prefer ranges (a cleaner partition); supplement/fallback with hit-implied.
  let bars: Bar[];
  let method: PriceDistribution['method'];
  if (ranges.length >= 2) {
    bars = ranges;
    method = hits.length ? 'mixture' : 'range-weighted';
    if (hits.length) {
      // Blend: average the two histograms on a shared midpoint basis by simply
      // concatenating with down-weighted hit bars (ranges dominate).
      bars = [...ranges, ...hits.map((b) => ({ ...b, weight: b.weight * 0.4 }))];
    }
  } else if (hits.length >= 1) {
    bars = hits;
    method = 'hit-implied';
  } else {
    return emptyResult(set);
  }

  const values = bars.map((b) => b.mid);
  const weights = bars.map((b) => b.weight);
  const expectedPrice = weightedMean(values, weights);
  // Dispersion (std) is consumed separately by the volatility engine via
  // `impliedDispersion()`; here we only need the central tendency + percentiles.

  const ciLow = weightedPercentile(
    bars.map((b) => ({ value: b.mid, weight: b.weight })),
    0.1,
  );
  const ciHigh = weightedPercentile(
    bars.map((b) => ({ value: b.mid, weight: b.weight })),
    0.9,
  );

  const reference = set.spot ?? expectedPrice;
  const expectedMovePct =
    expectedPrice != null && reference && reference > 0
      ? ((expectedPrice - reference) / reference) * 100
      : null;

  return {
    asset: set.asset,
    horizon: set.horizon,
    expectedPrice: expectedPrice != null ? Math.round(expectedPrice) : null,
    ciLow: ciLow != null ? Math.round(ciLow) : null,
    ciHigh: ciHigh != null ? Math.round(ciHigh) : null,
    expectedMovePct: expectedMovePct != null ? round4(expectedMovePct) : null,
    distribution: toDistribution(bars, method),
    marketCount: bars.length,
    // std is surfaced to the volatility engine via a side channel below
  };
}

/** Volatility engine needs the dispersion; expose a thin recompute to avoid coupling. */
export function impliedDispersion(set: AssetMarketSet): { std: number; mean: number | null } {
  const ranges = rangeBars(set.markets);
  const hits = hitBars(set.markets, set.spot);
  const bars = ranges.length >= 2 ? ranges : hits;
  if (bars.length === 0) return { std: 0, mean: null };
  const values = bars.map((b) => b.mid);
  const weights = bars.map((b) => b.weight);
  return { std: weightedStd(values, weights), mean: weightedMean(values, weights) };
}

function emptyResult(set: AssetMarketSet): ExpectedPriceResult {
  return {
    asset: set.asset,
    horizon: set.horizon,
    expectedPrice: null,
    ciLow: null,
    ciHigh: null,
    expectedMovePct: null,
    distribution: null,
    marketCount: 0,
  };
}
