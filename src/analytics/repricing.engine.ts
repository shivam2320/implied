import type { SeriesPoint } from './types.js';

/**
 * Repricing Engine
 * ────────────────
 * Surfaces the markets undergoing the largest *conviction-weighted* probability
 * moves — where the crowd is actively changing its mind with real money behind
 * it. A 20pt swing on a $5k market is noise; the same swing on a $5M market is a
 * signal. We capture that with:
 *
 *     repricingScore = |Δprobability_24h| × ln(volumeUsd + 1)
 *
 * Probability changes are measured over 1h / 4h / 24h / 7d from each market's
 * snapshot series.
 *
 * Pure & deterministic given (markets, now).
 */

export interface RepricingInput {
  id: string;
  title: string;
  asset: string | null;
  probability: number; // current probability
  volumeUsd: number; // lifetime cumulative volume (last-resort weight only)
  volume24h?: number | null; // recent 24h volume — preferred capital weight
  liquidity?: number | null; // current order-book depth — fallback capital weight
  expiresAt?: string | null;
  marketType?: string | null;
  structure?: unknown;
  series: SeriesPoint[]; // chronological snapshots (epoch ms)
}

/**
 * Capital weight behind a repricing move. We deliberately avoid lifetime volume
 * (which lets old, now-quiet markets dominate forever) and prefer *recent*
 * participation: 24h volume when available, else current liquidity (depth), with
 * lifetime volume only as a last resort so a market is never zero-weighted.
 */
export function capitalWeight(i: Pick<RepricingInput, 'volume24h' | 'liquidity' | 'volumeUsd'>): number {
  const recent =
    i.volume24h != null && i.volume24h > 0 ? i.volume24h
    : i.liquidity != null && i.liquidity > 0 ? i.liquidity
    : i.volumeUsd;
  return Math.log(Math.max(0, recent) + 1);
}

export interface RepricingRow {
  marketId: string;
  title: string;
  asset: string | null;
  probability: number;
  change1h: number | null;
  change4h: number | null;
  change24h: number | null;
  change7d: number | null;
  volumeUsd: number;
  repricingScore: number;
  expiresAt: string | null;
  marketType: string | null;
  structure: unknown;
}

const HOUR = 3_600_000;
const WINDOWS = { h1: HOUR, h4: 4 * HOUR, h24: 24 * HOUR, d7: 7 * 24 * HOUR } as const;

/** Probability at-or-before `targetT`; null if the series doesn't reach that far back. */
export function valueAt(series: SeriesPoint[], targetT: number): number | null {
  if (series.length === 0) return null;
  // series is chronological; find the last point with t <= targetT.
  let found: number | null = null;
  for (const pt of series) {
    if (pt.t <= targetT) found = pt.p;
    else break;
  }
  // If the earliest snapshot is already newer than targetT, we have no baseline.
  return found;
}

function changeOver(series: SeriesPoint[], current: number, now: number, windowMs: number): number | null {
  const base = valueAt(series, now - windowMs);
  return base == null ? null : round4(current - base);
}

export function computeRepricing(markets: RepricingInput[], now: number): RepricingRow[] {
  const rows = markets.map((m) => {
    const change24h = changeOver(m.series, m.probability, now, WINDOWS.h24);
    const repricingScore = change24h == null ? 0 : round4(Math.abs(change24h) * capitalWeight(m));
    return {
      marketId: m.id,
      title: m.title,
      asset: m.asset,
      probability: round4(m.probability),
      change1h: changeOver(m.series, m.probability, now, WINDOWS.h1),
      change4h: changeOver(m.series, m.probability, now, WINDOWS.h4),
      change24h,
      change7d: changeOver(m.series, m.probability, now, WINDOWS.d7),
      volumeUsd: Math.round(m.volumeUsd),
      repricingScore,
      expiresAt: m.expiresAt ?? null,
      marketType: m.marketType ?? null,
      structure: m.structure ?? null,
    } satisfies RepricingRow;
  });

  return rows.sort((a, b) => b.repricingScore - a.repricingScore);
}

function round4(x: number): number {
  return Math.round(x * 10_000) / 10_000;
}
