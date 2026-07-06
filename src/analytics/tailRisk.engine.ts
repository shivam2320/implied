import type { AssetMarketSet } from './types.js';
import { impliedBars, cdfBelow, barPercentile, type Bar } from './expectedPrice.engine.js';
import { clamp } from './math.js';

/**
 * Tail Risk Engine (V2)
 * ─────────────────────
 * Crash-probability + severity from the market-implied price distribution (the
 * same histogram behind expected price). We read the CDF at a horizon-aware
 * downside ladder, keep the intuitive 0..100 headline score, and add
 * institutional severity metrics:
 *
 *   • tailRiskScore        — headline 0..100, severity-weighted P(downside). (kept)
 *   • tailSeverity         — E[return | return ≤ 10th pct]: how bad the tail is.
 *   • var95 / ES95         — 5th-pct return (VaR) and the mean return inside it.
 *   • tailConcentration    — deepest÷shallowest downside prob: is risk in deep
 *                            crashes or shallow pullbacks?
 *
 * The ladder is horizon-aware so a "5% drop" stays meaningful across 7d vs 90d.
 * Pure & deterministic given the AssetMarketSet.
 */

// Horizon-aware downside ladders (% drops), shallow → deep.
const LADDERS: Record<string, number[]> = {
  '7d': [5, 10, 15, 20],
  '30d': [10, 20, 30, 40],
  '90d': [15, 30, 45, 60],
  '1y': [20, 40, 60, 80],
};
function ladderFor(horizon: string): number[] {
  const k = (horizon || '').toLowerCase();
  const exact = LADDERS[k];
  if (exact) return exact;
  if (k.includes('90')) return LADDERS['90d']!;
  if (k.includes('30')) return LADDERS['30d']!;
  if (k.includes('1y') || k.endsWith('y')) return LADDERS['1y']!;
  if (k.includes('7') || k.includes('1d') || k === 'all') return LADDERS['7d']!;
  return [5, 10, 20, 30]; // legacy fallback when horizon is unrecognized
}

export interface DownsideLevel {
  dropPct: number; // e.g. 10 means spot −10%
  level: number; // absolute price
  probability: number; // P(price ≤ level), 0..1
}

export interface TailRiskResult {
  asset: string;
  horizon: string;
  spot: number | null;
  downsideLevels: DownsideLevel[];
  tailRiskScore: number; // 0..100 — headline (kept intuitive)
  tailSeverity: number | null; // % — E[return | worst 10%]
  var95: number | null; // % — 5th-percentile return
  expectedShortfall95: number | null; // % — mean return in the worst 5%
  tailConcentration: number | null; // deepest ÷ shallowest downside probability
  confidence: number; // 0..1
}

/**
 * Mass and mean price of the implied distribution at-or-below `x`, treating each
 * bar's mass as uniform (so a level mid-bar contributes a proportional slice and
 * the mean of the partial bar is (lo+x)/2). Powers the conditional-tail metrics.
 */
function tailStats(bars: Bar[], x: number): { mass: number; meanPrice: number | null } {
  let mass = 0;
  let weightedPrice = 0;
  for (const b of bars) {
    let m: number;
    let mean: number;
    if (x >= b.hi) {
      m = b.weight;
      mean = b.mid;
    } else if (x <= b.lo) {
      continue;
    } else {
      const frac = b.hi > b.lo ? (x - b.lo) / (b.hi - b.lo) : 0;
      m = b.weight * frac;
      mean = (b.lo + x) / 2;
    }
    mass += m;
    weightedPrice += m * mean;
  }
  return { mass, meanPrice: mass > 0 ? weightedPrice / mass : null };
}

export function computeTailRisk(set: AssetMarketSet): TailRiskResult {
  const { bars } = impliedBars(set);
  const base = { asset: set.asset, horizon: set.horizon };

  if (set.spot == null || set.spot <= 0 || bars.length === 0) {
    return {
      ...base,
      spot: set.spot,
      downsideLevels: [],
      tailRiskScore: 0,
      tailSeverity: null,
      var95: null,
      expectedShortfall95: null,
      tailConcentration: null,
      confidence: 0,
    };
  }

  const spot = set.spot;
  const drops = ladderFor(set.horizon);

  const downsideLevels: DownsideLevel[] = drops.map((dropPct) => {
    const level = spot * (1 - dropPct / 100);
    return { dropPct, level: roundPrice(level), probability: round4(cdfBelow(bars, level)) };
  });

  // Headline score: severity-weighted average of the downside probabilities.
  // Weights scale with the ladder position (shallow→deep ⇒ 1..n), so deeper
  // crashes dominate regardless of the actual (horizon-dependent) percentages.
  let wAcc = 0;
  let pAcc = 0;
  downsideLevels.forEach((lvl, i) => {
    const w = i + 1;
    wAcc += w;
    pAcc += w * lvl.probability;
  });
  const tailRiskScore = wAcc > 0 ? round2((pAcc / wAcc) * 100) : 0;

  // Return-space severity metrics (negative % = loss).
  const retPct = (price: number | null): number | null => (price == null ? null : round1(((price - spot) / spot) * 100));
  const p10Price = barPercentile(bars, 0.1);
  const tailSeverity = p10Price == null ? null : retPct(tailStats(bars, p10Price).meanPrice);
  const var95Price = barPercentile(bars, 0.05);
  const var95 = retPct(var95Price);
  const expectedShortfall95 = var95Price == null ? null : retPct(tailStats(bars, var95Price).meanPrice);

  // Tail concentration: how much downside sits in the deepest vs the shallowest
  // rung. ~0 ⇒ mostly shallow pullbacks; →1 ⇒ skewed toward deep crashes.
  const shallow = downsideLevels[0]?.probability ?? 0;
  const deep = downsideLevels[downsideLevels.length - 1]?.probability ?? 0;
  const tailConcentration = shallow > 0 ? round3(deep / shallow) : 0;

  const confidence = round3(clamp(bars.length / 8, 0, 1));

  return {
    ...base,
    spot: roundPrice(spot),
    downsideLevels,
    tailRiskScore,
    tailSeverity,
    var95,
    expectedShortfall95,
    tailConcentration,
    confidence,
  };
}

function round4(x: number): number {
  return Math.round(x * 10_000) / 10_000;
}
function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
function round1(x: number): number {
  return Math.round(x * 10) / 10;
}
function roundPrice(x: number): number {
  const a = Math.abs(x);
  if (a >= 1000) return Math.round(x);
  if (a >= 1) return Math.round(x * 100) / 100;
  return Math.round(x * 1_000_000) / 1_000_000;
}
