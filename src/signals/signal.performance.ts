import type { SignalType } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';

/**
 * Signal Performance / Backtesting plumbing
 * ─────────────────────────────────────────
 * Records each signal's forward return so signal quality (hit rate, average
 * return) can be measured empirically. This is the data layer that turns a
 * descriptive signal into an *investable* one.
 *
 * Methodology (stated explicitly so consumers can trust the numbers):
 *   • entry  = spot price at signal fire time
 *   • return = (spot_after − entry) / entry × 100, at +1d and +7d horizons
 *   • hit    = directionally correct outcome:
 *       BULLISH_DIVERGENCE / BREAKOUT_MOMENTUM → return > 0
 *       BEARISH_DIVERGENCE                     → return < 0
 *       VOLATILITY_EXPANSION                   → |return| ≥ move threshold
 *       VOLATILITY_COMPRESSION                 → |return| <  move threshold
 *       NARRATIVE_ACCELERATION                 → not directional (hit = null)
 */

const DAY_MS = 24 * 3_600_000;
const MOVE_THRESHOLD_7D = 5; // % move that counts as a "vol expansion" hit
const MOVE_THRESHOLD_1D = 2;

/** Directional hit verdict for a signal type given a forward return %. */
function hitFor(type: SignalType, returnPct: number, moveThreshold: number): boolean | null {
  switch (type) {
    case 'BULLISH_DIVERGENCE':
    case 'BREAKOUT_MOMENTUM':
      return returnPct > 0;
    case 'BEARISH_DIVERGENCE':
      return returnPct < 0;
    case 'VOLATILITY_EXPANSION':
      return Math.abs(returnPct) >= moveThreshold;
    case 'VOLATILITY_COMPRESSION':
      return Math.abs(returnPct) < moveThreshold;
    default:
      return null; // NARRATIVE_ACCELERATION — no generic direction
  }
}

async function latestSpot(asset: string): Promise<number | null> {
  const tick = await prisma.priceTick.findFirst({
    where: { asset },
    orderBy: { at: 'desc' },
    select: { price: true },
  });
  return tick?.price ?? null;
}

/**
 * Evaluate matured signal outcomes: fill in the +1d and +7d forward returns for
 * any outcome whose horizon has elapsed and isn't yet evaluated. Cheap, runs each
 * analytics cycle.
 */
export async function evaluateSignalOutcomes(now = Date.now()): Promise<{ evaluated1d: number; evaluated7d: number }> {
  let e1 = 0;
  let e7 = 0;

  // Cache spot per asset for this pass.
  const spotCache = new Map<string, number | null>();
  const spotOf = async (asset: string) => {
    if (!spotCache.has(asset)) spotCache.set(asset, await latestSpot(asset));
    return spotCache.get(asset)!;
  };

  // ── 1d horizon ──
  const due1d = await prisma.signalOutcome.findMany({
    where: { evaluated1d: false, firedAt: { lte: new Date(now - DAY_MS) } },
    select: { id: true, type: true, asset: true, entrySpot: true },
    take: 500,
  });
  for (const o of due1d) {
    const spot = await spotOf(o.asset);
    if (spot == null || o.entrySpot <= 0) continue;
    const ret = ((spot - o.entrySpot) / o.entrySpot) * 100;
    await prisma.signalOutcome.update({
      where: { id: o.id },
      data: { spot1d: spot, return1dPct: round3(ret), hit1d: hitFor(o.type, ret, MOVE_THRESHOLD_1D), evaluated1d: true },
    });
    e1 += 1;
  }

  // ── 7d horizon ──
  const due7d = await prisma.signalOutcome.findMany({
    where: { evaluated7d: false, firedAt: { lte: new Date(now - 7 * DAY_MS) } },
    select: { id: true, type: true, asset: true, entrySpot: true },
    take: 500,
  });
  for (const o of due7d) {
    const spot = await spotOf(o.asset);
    if (spot == null || o.entrySpot <= 0) continue;
    const ret = ((spot - o.entrySpot) / o.entrySpot) * 100;
    await prisma.signalOutcome.update({
      where: { id: o.id },
      data: { spot7d: spot, return7dPct: round3(ret), hit7d: hitFor(o.type, ret, MOVE_THRESHOLD_7D), evaluated7d: true },
    });
    e7 += 1;
  }

  if (e1 || e7) logger.info({ evaluated1d: e1, evaluated7d: e7 }, 'signal outcomes evaluated');
  return { evaluated1d: e1, evaluated7d: e7 };
}

// Minimum matured outcomes before stats are considered statistically meaningful.
export const MIN_SAMPLE = 5;

const CONFIDENCE_BUCKETS = [
  { label: '0.5–0.6', lo: 0.5, hi: 0.6 },
  { label: '0.6–0.7', lo: 0.6, hi: 0.7 },
  { label: '0.7–0.8', lo: 0.7, hi: 0.8 },
  { label: '0.8–0.9', lo: 0.8, hi: 0.9 },
  { label: '0.9–1.0', lo: 0.9, hi: 1.01 },
];

/** 95% Wilson score interval for a binomial proportion (robust at small n). */
function wilson(hits: number, n: number): { low: number; high: number } | null {
  if (n === 0) return null;
  const z = 1.96;
  const p = hits / n;
  const denom = 1 + (z * z) / n;
  const centre = (p + (z * z) / (2 * n)) / denom;
  const margin = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / denom;
  return { low: round1(Math.max(0, centre - margin) * 100), high: round1(Math.min(1, centre + margin) * 100) };
}

export interface ConfidenceBucketStat {
  range: string;
  sampleSize: number;
  hitRate: number | null;
}

export interface BacktestResult {
  type: SignalType;
  asset: string | null;
  sampleSize: number;
  sufficient: boolean; // sampleSize ≥ MIN_SAMPLE
  hitRate: number | null; // %
  hitRateCi: { low: number; high: number } | null; // 95% Wilson
  avgReturn1dPct: number | null;
  avgReturn7dPct: number | null;
  sharpe7d: number | null; // mean / std of 7d returns (per-trade Sharpe)
  confidenceBuckets: ConfidenceBucketStat[];
}

export interface SignalPerformance {
  type: SignalType;
  asset: string | null; // null = aggregated across assets
  sampleSize: number; // evaluated 7d outcomes
  historicalHitRate: number | null; // 0..100
  avgReturn1dPct: number | null;
  avgReturn7dPct: number | null;
}

/** Build performance stats, optionally filtered, grouped by type (and asset). */
export async function getSignalPerformance(filter: { type?: SignalType; asset?: string } = {}): Promise<SignalPerformance[]> {
  const rows = await prisma.signalOutcome.findMany({
    where: {
      evaluated7d: true,
      ...(filter.type ? { type: filter.type } : {}),
      ...(filter.asset ? { asset: filter.asset } : {}),
    },
    select: { type: true, asset: true, hit7d: true, return1dPct: true, return7dPct: true },
  });
  return aggregate(rows, true);
}

/**
 * A lookup index for enriching live signals: keyed by `type|asset` and `type|*`
 * so a signal can fall back from asset-specific to asset-agnostic stats.
 */
export async function buildPerformanceIndex(): Promise<Map<string, SignalPerformance>> {
  const rows = await prisma.signalOutcome.findMany({
    where: { evaluated7d: true },
    select: { type: true, asset: true, hit7d: true, return1dPct: true, return7dPct: true },
  });
  const index = new Map<string, SignalPerformance>();
  for (const p of aggregate(rows, true)) index.set(`${p.type}|${p.asset}`, p);
  for (const p of aggregate(rows, false)) index.set(`${p.type}|*`, p);
  return index;
}

/**
 * Rarity index: how rare each signal type is relative to the overall signal
 * population over the trailing window. A type that makes up a small share of all
 * fires scores high (rare = often more valuable); a dominant type scores low.
 *
 *   rarity(type) = round(100 × (1 − count_type / total))
 */
export async function buildRarityIndex(windowDays = 30): Promise<Map<SignalType, number>> {
  const since = new Date(Date.now() - windowDays * 24 * 3_600_000);
  const grouped = await prisma.signal.groupBy({
    by: ['type'],
    where: { createdAt: { gte: since } },
    _count: { _all: true },
  });
  const total = grouped.reduce((a, g) => a + g._count._all, 0);
  const index = new Map<SignalType, number>();
  if (total === 0) return index;
  for (const g of grouped) {
    index.set(g.type, Math.round((1 - g._count._all / total) * 100));
  }
  return index;
}

/**
 * Full backtest: per-signal-type hit rate with a 95% confidence interval,
 * sample-size gating, and a breakdown by the confidence bucket the signal fired
 * in (do higher-confidence signals actually perform better?).
 */
export async function getBacktest(filter: { type?: SignalType; asset?: string } = {}): Promise<BacktestResult[]> {
  const rows = await prisma.signalOutcome.findMany({
    where: {
      evaluated7d: true,
      ...(filter.type ? { type: filter.type } : {}),
      ...(filter.asset ? { asset: filter.asset } : {}),
    },
    select: { type: true, hit7d: true, confidence: true, return1dPct: true, return7dPct: true },
  });

  const byType = new Map<SignalType, typeof rows>();
  for (const r of rows) (byType.get(r.type) ?? byType.set(r.type, []).get(r.type)!).push(r);

  const out: BacktestResult[] = [];
  for (const [type, group] of byType) {
    const hits = group.map((g) => g.hit7d).filter((h): h is boolean => h != null);
    const hitCount = hits.filter(Boolean).length;
    const r1 = group.map((g) => g.return1dPct).filter((v): v is number => v != null);
    const r7 = group.map((g) => g.return7dPct).filter((v): v is number => v != null);

    const confidenceBuckets: ConfidenceBucketStat[] = CONFIDENCE_BUCKETS.map((b) => {
      const inBucket = group.filter((g) => g.confidence >= b.lo && g.confidence < b.hi && g.hit7d != null);
      const bh = inBucket.filter((g) => g.hit7d).length;
      return {
        range: b.label,
        sampleSize: inBucket.length,
        hitRate: inBucket.length ? round1((bh / inBucket.length) * 100) : null,
      };
    });

    out.push({
      type,
      asset: filter.asset ?? null,
      sampleSize: group.length,
      sufficient: group.length >= MIN_SAMPLE,
      hitRate: hits.length ? round1((hitCount / hits.length) * 100) : null,
      hitRateCi: wilson(hitCount, hits.length),
      avgReturn1dPct: r1.length ? round3(avg(r1)) : null,
      avgReturn7dPct: r7.length ? round3(avg(r7)) : null,
      sharpe7d: sharpe(r7),
      confidenceBuckets,
    });
  }
  return out.sort((a, b) => b.sampleSize - a.sampleSize);
}

export interface RegimePerformance {
  regime: string;
  sampleSize: number;
  sufficient: boolean;
  hitRate: number | null; // %
  avgReturn7dPct: number | null;
  sharpe7d: number | null;
}

/**
 * Regime performance: how signals have done conditioned on the market regime
 * they fired in — answers "which environments do my signals actually work in?".
 */
export async function getRegimePerformance(filter: { type?: SignalType } = {}): Promise<RegimePerformance[]> {
  const rows = await prisma.signalOutcome.findMany({
    where: { evaluated7d: true, regime: { not: null }, ...(filter.type ? { type: filter.type } : {}) },
    select: { regime: true, hit7d: true, return7dPct: true },
  });
  const groups = new Map<string, typeof rows>();
  for (const r of rows) (groups.get(r.regime!) ?? groups.set(r.regime!, []).get(r.regime!)!).push(r);

  const out: RegimePerformance[] = [];
  for (const [regime, g] of groups) {
    const hits = g.map((x) => x.hit7d).filter((h): h is boolean => h != null);
    const r7 = g.map((x) => x.return7dPct).filter((v): v is number => v != null);
    out.push({
      regime,
      sampleSize: g.length,
      sufficient: g.length >= MIN_SAMPLE,
      hitRate: hits.length ? round1((hits.filter(Boolean).length / hits.length) * 100) : null,
      avgReturn7dPct: r7.length ? round3(avg(r7)) : null,
      sharpe7d: sharpe(r7),
    });
  }
  return out.sort((a, b) => b.sampleSize - a.sampleSize);
}

export interface CalibrationCell {
  type: SignalType;
  regime: string;
  confidenceRange: string;
  sampleSize: number;
  sufficient: boolean;
  hitRate: number | null;
  /** Empirical edge = historical mean 7d forward return for this cell, %. */
  expectedEdgePct: number | null;
}

/**
 * Confidence calibration: the empirical edge for each (signal type, regime,
 * fired-confidence bucket) cell — the lookup that turns a live signal's stated
 * confidence into an expected, regime-aware return based on history.
 */
export async function getCalibration(filter: { type?: SignalType } = {}): Promise<CalibrationCell[]> {
  const rows = await prisma.signalOutcome.findMany({
    where: { evaluated7d: true, regime: { not: null }, ...(filter.type ? { type: filter.type } : {}) },
    select: { type: true, regime: true, confidence: true, hit7d: true, return7dPct: true },
  });
  const bucketOf = (c: number) => CONFIDENCE_BUCKETS.find((b) => c >= b.lo && c < b.hi)?.label ?? null;
  const groups = new Map<string, typeof rows>();
  for (const r of rows) {
    const b = bucketOf(r.confidence);
    if (!b) continue;
    const k = `${r.type}|${r.regime}|${b}`;
    (groups.get(k) ?? groups.set(k, []).get(k)!).push(r);
  }

  const out: CalibrationCell[] = [];
  for (const [k, g] of groups) {
    const [type, regime, confidenceRange] = k.split('|') as [SignalType, string, string];
    const hits = g.map((x) => x.hit7d).filter((h): h is boolean => h != null);
    const r7 = g.map((x) => x.return7dPct).filter((v): v is number => v != null);
    out.push({
      type,
      regime,
      confidenceRange,
      sampleSize: g.length,
      sufficient: g.length >= MIN_SAMPLE,
      hitRate: hits.length ? round1((hits.filter(Boolean).length / hits.length) * 100) : null,
      expectedEdgePct: r7.length ? round3(avg(r7)) : null,
    });
  }
  return out.sort((a, b) => b.sampleSize - a.sampleSize);
}

type OutcomeRow = { type: SignalType; asset: string; hit7d: boolean | null; return1dPct: number | null; return7dPct: number | null };

function aggregate(rows: OutcomeRow[], byAsset: boolean): SignalPerformance[] {
  const groups = new Map<string, OutcomeRow[]>();
  for (const r of rows) {
    const key = byAsset ? `${r.type}|${r.asset}` : `${r.type}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(r);
  }

  const out: SignalPerformance[] = [];
  for (const [, group] of groups) {
    const hits = group.map((g) => g.hit7d).filter((h): h is boolean => h != null);
    const r1 = group.map((g) => g.return1dPct).filter((v): v is number => v != null);
    const r7 = group.map((g) => g.return7dPct).filter((v): v is number => v != null);
    out.push({
      type: group[0]!.type,
      asset: byAsset ? group[0]!.asset : null,
      sampleSize: group.length,
      historicalHitRate: hits.length ? round1((hits.filter(Boolean).length / hits.length) * 100) : null,
      avgReturn1dPct: r1.length ? round3(avg(r1)) : null,
      avgReturn7dPct: r7.length ? round3(avg(r7)) : null,
    });
  }
  return out.sort((a, b) => b.sampleSize - a.sampleSize);
}

function avg(xs: number[]): number {
  return xs.reduce((a, b) => a + b, 0) / xs.length;
}
/** Per-trade Sharpe: mean / sample-std of returns; null below 2 points or zero variance. */
function sharpe(xs: number[]): number | null {
  if (xs.length < 2) return null;
  const m = avg(xs);
  const sd = Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / (xs.length - 1));
  return sd > 0 ? round3(m / sd) : null;
}
function round1(x: number): number {
  return Math.round(x * 10) / 10;
}
function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
