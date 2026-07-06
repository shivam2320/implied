import type { AssetMarketSet, MarketView } from './types.js';
import type { ExpectedPriceResult, DistributionPoint, PriceDistribution } from '../types/domain.js';
import { weightedMean, weightedStd, sum, clamp } from './math.js';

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

export interface Bar {
  lo: number;
  hi: number;
  mid: number;
  weight: number; // probability mass
}

/** A normalized point on the upside survival function P(price ≥ strike). */
export interface SurvivalPoint {
  strike: number;
  survival: number; // P(price ≥ strike), in [0,1]
  volumeUsd: number;
}

// Strikes/ranges implausibly far from spot are almost always mis-parsed or
// non-price markets (market caps, $1M moonshots). Keep bars within this band of
// spot so a single tiny-probability outlier can't dominate the expected value.
const BAND_LOW = 0.15;
const BAND_HIGH = 6;

export function inBand(mid: number, spot: number | null): boolean {
  if (spot == null || spot <= 0) return true;
  return mid >= spot * BAND_LOW && mid <= spot * BAND_HIGH;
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

/**
 * Normalize HIT_PRICE markets into an upside survival curve P(price ≥ strike),
 * sorted ascending by strike and band-filtered around spot. Shared by the
 * surface and cliff engines so the "strike → probability" mapping is defined in
 * exactly one place.
 */
export function survivalCurve(set: AssetMarketSet): SurvivalPoint[] {
  return set.markets
    .filter((m) => m.marketType === 'HIT_PRICE' && m.structure.kind === 'HIT_PRICE')
    .map((m) => {
      const s = m.structure as Extract<MarketView['structure'], { kind: 'HIT_PRICE' }>;
      return {
        strike: s.strike,
        survival: s.comparator === 'gte' ? m.probability : 1 - m.probability,
        volumeUsd: m.volumeUsd,
      };
    })
    .filter((h) => inBand(h.strike, set.spot))
    .sort((a, b) => a.strike - b.strike);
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
    return { price: roundPrice(b.mid), probability: round4(probability), cumulative: round4(cum) };
  });
  return { method, points };
}

function round4(x: number): number {
  return Math.round(x * 10_000) / 10_000;
}

/** Round a price to a sensible precision for its magnitude (BTC vs DOGE). */
function roundPrice(x: number): number {
  const a = Math.abs(x);
  if (a >= 1000) return Math.round(x);
  if (a >= 1) return Math.round(x * 100) / 100;
  return Math.round(x * 1_000_000) / 1_000_000;
}

/**
 * Select and combine the implied histogram bars for an asset — the single source
 * of truth for "the implied price distribution". Reused by the tail-risk engine
 * (via {@link cdfBelow}) so it sees the exact same distribution as expected price.
 */
export function impliedBars(set: AssetMarketSet): { bars: Bar[]; method: PriceDistribution['method'] } {
  const ranges = rangeBars(set.markets).filter((b) => inBand(b.mid, set.spot));
  const hits = hitBars(set.markets, set.spot).filter((b) => inBand(b.mid, set.spot));

  // Prefer ranges (a cleaner partition); supplement/fallback with hit-implied.
  if (ranges.length >= 2) {
    if (hits.length) {
      // Blend: concatenate with down-weighted hit bars (ranges dominate).
      return { bars: [...ranges, ...hits.map((b) => ({ ...b, weight: b.weight * 0.4 }))], method: 'mixture' };
    }
    return { bars: ranges, method: 'range-weighted' };
  }
  if (hits.length >= 1) return { bars: hits, method: 'hit-implied' };
  return { bars: [], method: 'range-weighted' };
}

/**
 * Inverse CDF: the price at weighted percentile `q`, treating mass within each
 * bar as **uniform** (consistent with {@link cdfBelow}). This is more accurate
 * than interpolating between bar midpoints — percentiles stay inside real strike
 * ranges instead of being dragged out by distant synthetic-tail midpoints, which
 * keeps the confidence interval honest. Used for median + CI + forecast.
 */
export function barPercentile(bars: Bar[], q: number): number | null {
  const total = sum(bars.map((b) => b.weight));
  if (total <= 0) return null;
  const sorted = [...bars].sort((a, b) => a.lo - b.lo);
  const target = clamp(q, 0, 1) * total;
  let cum = 0;
  for (const b of sorted) {
    if (cum + b.weight >= target) {
      const frac = b.weight > 0 ? (target - cum) / b.weight : 0;
      return b.lo + frac * (b.hi - b.lo);
    }
    cum += b.weight;
  }
  return sorted[sorted.length - 1]!.hi;
}

/**
 * Cumulative implied probability P(price ≤ x) from the histogram, treating mass
 * within each bar as uniform. Powers the tail-risk engine's downside levels.
 */
export function cdfBelow(bars: Bar[], x: number): number {
  const total = sum(bars.map((b) => b.weight));
  if (total <= 0) return 0;
  let below = 0;
  for (const b of bars) {
    if (x >= b.hi) below += b.weight;
    else if (x <= b.lo) continue;
    else below += b.weight * ((x - b.lo) / (b.hi - b.lo)); // partial bar
  }
  return clamp(below / total, 0, 1);
}

export function computeExpectedPrice(set: AssetMarketSet): ExpectedPriceResult {
  const { bars, method } = impliedBars(set);
  if (bars.length === 0) return emptyResult(set);

  // Central estimate = MEDIAN (50th percentile of the piecewise-uniform implied
  // distribution). We deliberately do NOT surface the mean: with the fat upside
  // tails typical of crypto prediction markets the mean drifts above spot even
  // when the bulk of the distribution is bearish, which misreads as bullish. The
  // median tracks where the mass is. CI = 10th/90th of the same distribution.
  const medianPrice = barPercentile(bars, 0.5);
  const ciLow = barPercentile(bars, 0.1);
  const ciHigh = barPercentile(bars, 0.9);

  const reference = set.spot ?? medianPrice;
  const medianMovePct =
    medianPrice != null && reference && reference > 0
      ? ((medianPrice - reference) / reference) * 100
      : null;

  return {
    asset: set.asset,
    horizon: set.horizon,
    medianPrice: medianPrice != null ? roundPrice(medianPrice) : null,
    ciLow: ciLow != null ? roundPrice(ciLow) : null,
    ciHigh: ciHigh != null ? roundPrice(ciHigh) : null,
    medianMovePct: medianMovePct != null ? round4(medianMovePct) : null,
    distribution: toDistribution(bars, method),
    marketCount: bars.length,
  };
}

/** Volatility engine needs the dispersion; expose a thin recompute to avoid coupling. */
export function impliedDispersion(set: AssetMarketSet): { std: number; mean: number | null } {
  const ranges = rangeBars(set.markets).filter((b) => inBand(b.mid, set.spot));
  const hits = hitBars(set.markets, set.spot).filter((b) => inBand(b.mid, set.spot));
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
    medianPrice: null,
    ciLow: null,
    ciHigh: null,
    medianMovePct: null,
    distribution: null,
    marketCount: 0,
  };
}
