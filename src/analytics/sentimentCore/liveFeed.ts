/**
 * Live data adapter — maps what the existing ingestion actually stores onto the
 * sentiment-core pipeline's inputs, degrading gracefully where the richer data the
 * engine would prefer isn't available yet.
 *
 * Degradations (documented so they can be upgraded later):
 *   • No L2 order book → we synthesize a tight book around the stored YES prob
 *     (`rawProbability`); depth is proxied by `liquidityUsd`, open interest by
 *     `volumeUsd`, and book-age by `lastIngestedAt`.
 *   • No session-open price for UP_DOWN markets → we approximate S_open with the
 *     current spot (so the market reads as "prob. of finishing above spot").
 *   • No stored "24h-before-resolution" price for the favorite-longshot map → we
 *     proxy it with the last known `rawProbability`.
 *
 * All functions here are pure (no DB/Redis), so they're unit-testable; the service
 * layer supplies the rows/ticks.
 */
import type { RawMarket } from './sources.js';
import type { YieldSample, ResolvedSample } from './debias.js';

const YEAR_MS = 365.25 * 24 * 3_600_000;
// Half-width of the synthetic book we place around the stored mid (prob units).
const SYNTH_HALF_SPREAD = 0.005;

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
  expiresAt: Date | null;
  lastIngestedAt: Date;
  resolvedOutcome?: string | null;
}

/**
 * Map one Market row to a pipeline `RawMarket`. Returns null when the row lacks a
 * price or expiry (unusable). `spot` supplies the UP_DOWN session-open proxy.
 */
export function marketRowToRaw(row: MarketRow, spot: number, _nowMs?: number): RawMarket | null {
  if (row.rawProbability == null || row.expiresAt == null) return null;
  const p = clamp01(row.rawProbability);
  const bestBid = clamp01(p - SYNTH_HALF_SPREAD);
  const bestAsk = clamp01(p + SYNTH_HALF_SPREAD);
  return {
    marketId: row.id,
    title: row.title,
    description: row.description ?? null,
    expiryMs: row.expiresAt.getTime(),
    sessionOpenPrice: row.marketType === 'UP_DOWN' ? spot : null,
    book: {
      bestBid,
      bestAsk,
      depthWithin1cUsd: Math.max(0, row.liquidityUsd),
      lastUpdateMs: row.lastIngestedAt.getTime(),
      oiUsd: Math.max(0, row.volumeUsd),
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
 * Resolved markets → favorite-longshot samples. Uses the last known prob as a
 * proxy for the 24h-before-resolution price (a documented degradation). Only
 * yes/no-resolvable markets are included.
 */
export function resolvedSamplesFromRows(rows: MarketRow[]): ResolvedSample[] {
  const out: ResolvedSample[] = [];
  for (const r of rows) {
    if (r.rawProbability == null || !r.resolvedOutcome) continue;
    const o = r.resolvedOutcome.trim().toLowerCase();
    const outcome: 0 | 1 | null = /^yes$|^1$|^true$/.test(o) ? 1 : /^no$|^0$|^false$/.test(o) ? 0 : null;
    if (outcome == null) continue;
    out.push({ p: clamp01(r.rawProbability), outcome });
  }
  return out;
}
