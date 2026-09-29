/**
 * Live data adapter — maps what the existing ingestion actually stores onto the
 * sentiment-core pipeline's inputs. Missing executable market data is excluded;
 * the canonical fitter never manufactures a book.
 *
 * Degradations (documented so they can be upgraded later):
 *   • YES-token best bid/ask and depth within one cent come from the live CLOB.
 *   • UP_DOWN markets are accepted only with their contract's official,
 *     persisted reference/open price; unsupported resolution feeds are excluded.
 *   • Favorite-longshot calibration accepts only an immutable snapshot captured
 *     at or before the fixed 24h pre-resolution cutoff.
 *
 * All functions here are pure (no DB/Redis), so they're unit-testable; the service
 * layer supplies the rows/ticks.
 */
import type { RawMarket } from './sources.js';
import type { YieldSample, ResolvedSample } from './debias.js';

const YEAR_MS = 365.25 * 24 * 3_600_000;
function clamp01(x: number): number {
  return Math.min(1, Math.max(0, x));
}

/** The subset of a persisted Market row this adapter reads. */
export interface MarketRow {
  id: string;
  title: string;
  description?: string | null;
  marketType: string;
  rawProbability: number | null;
  volumeUsd: number;
  liquidityUsd: number;
  bestBid: number | null;
  bestAsk: number | null;
  depthWithin1cUsd: number | null;
  bookUpdatedAt: Date | null;
  observationStartedAt?: Date | null;
  referencePrice?: number | null;
  referenceSource?: string | null;
  referenceWindowSeconds?: number | null;
  referenceObservedAt?: Date | null;
  barrierState?: string | null;
  barrierCheckedThrough?: Date | null;
  barrierExtremePrice?: number | null;
  barrierHitAt?: Date | null;
  expiresAt: Date | null;
  lastIngestedAt: Date;
  resolvedOutcome?: string | null;
  createdAt?: Date;
  calibrationProbability?: number | null;
  calibrationCapturedAt?: Date | null;
  calibrationTargetAt?: Date | null;
}

/**
 * Map one Market row to a pipeline `RawMarket`. Returns null when the row lacks a
 * complete two-sided CLOB quote, measured depth or expiry (unusable).
 */
export function marketRowToRaw(row: MarketRow, _spot: number, _nowMs?: number): RawMarket | null {
  if (row.expiresAt == null || row.bestBid == null || row.bestAsk == null ||
      row.depthWithin1cUsd == null || row.bookUpdatedAt == null) return null;
  if (!(row.bestBid > 0 && row.bestAsk < 1 && row.bestBid < row.bestAsk && row.depthWithin1cUsd > 0)) return null;
  return {
    marketId: row.id,
    title: row.title,
    description: row.description ?? null,
    expiryMs: row.expiresAt.getTime(),
    sessionOpenPrice:
      row.marketType === 'UP_DOWN' && row.referencePrice != null &&
      (row.referenceSource === 'binance_candle_open' || row.referenceSource === 'binance_1m_candle_close' ||
        row.referenceSource === 'polymarket_rtds_chainlink_twap')
        ? row.referencePrice
        : null,
    barrierState: row.barrierState === 'verified_not_hit' || row.barrierState === 'hit' ? row.barrierState : null,
    barrierCheckedThroughMs: row.barrierCheckedThrough?.getTime() ?? null,
    referenceSource: row.referenceSource ?? null,
    referenceObservedAtMs: row.referenceObservedAt?.getTime() ?? null,
    book: {
      bestBid: row.bestBid,
      bestAsk: row.bestAsk,
      depthWithin1cUsd: row.depthWithin1cUsd,
      lastUpdateMs: row.bookUpdatedAt.getTime(),
      // Polymarket volume is turnover, not open interest. Do not relabel it.
      oiUsd: 0,
    },
  };
}

export function marketRowsToRaw(rows: MarketRow[], spot: number, nowMs: number): RawMarket[] {
  const out: RawMarket[] = [];
  for (const r of rows) {
    const m = marketRowToRaw(r, spot, nowMs);
    if (m) out.push(m);
  }
  return out;
}

/**
 * Annualized realized vol from a trailing price series (the Deribit-IV fallback).
 * Standard estimator: √(Σ r² / total time in years) over the last `days`.
 */
export function realizedVolFromTicks(
  ticks: Array<{ at: Date; price: number }>,
  nowMs: number,
  days = 30,
): number | null {
  const cutoff = nowMs - days * 86_400_000;
  const pts = ticks.filter((t) => t.at.getTime() >= cutoff && t.price > 0).sort((a, b) => a.at.getTime() - b.at.getTime());
  if (pts.length < 3) return null;
  let sumSq = 0;
  for (let i = 1; i < pts.length; i++) {
    sumSq += Math.log(pts[i]!.price / pts[i - 1]!.price) ** 2;
  }
  const spanYears = (pts[pts.length - 1]!.at.getTime() - pts[0]!.at.getTime()) / YEAR_MS;
  if (spanYears <= 0) return null;
  return Math.sqrt(sumSq / spanYears);
}

/** Near-certainty markets (mid > 0.97) → bonding-yield samples. */
export function yieldSamplesFromRows(rows: MarketRow[], nowMs: number): YieldSample[] {
  const out: YieldSample[] = [];
  for (const r of rows) {
    if (r.rawProbability == null || r.expiresAt == null) continue;
    const tauYears = (r.expiresAt.getTime() - nowMs) / YEAR_MS;
    if (tauYears <= 0) continue;
    out.push({ tauYears, mid: clamp01(r.rawProbability) });
  }
  return out;
}

/**
 * Resolved markets → leakage-safe favorite-longshot samples. A market without a
 * snapshot at or before the fixed cutoff is excluded; the terminal quote is
 * never substituted.
 */
export function resolvedSamplesFromRows(rows: MarketRow[]): ResolvedSample[] {
  const out: ResolvedSample[] = [];
  for (const r of rows) {
    if (r.calibrationProbability == null || !r.resolvedOutcome || !r.calibrationCapturedAt || !r.calibrationTargetAt) continue;
    if (r.calibrationCapturedAt.getTime() > r.calibrationTargetAt.getTime()) continue;
    const o = r.resolvedOutcome.trim().toLowerCase();
    const outcome: 0 | 1 | null = /^yes$|^1$|^true$/.test(o) ? 1 : /^no$|^0$|^false$/.test(o) ? 0 : null;
    if (outcome == null) continue;
    const terminalAt = r.expiresAt ?? r.calibrationTargetAt;
    const tauYears = r.createdAt && terminalAt ? Math.max(0, terminalAt.getTime() - r.createdAt.getTime()) / YEAR_MS : undefined;
    out.push({ p: clamp01(r.calibrationProbability), outcome, tauYears, observedAtMs: r.calibrationCapturedAt.getTime(), resolvedAtMs: terminalAt.getTime() });
  }
  return out;
}
