import type { MarketStatus } from '@prisma/client';
import type { NormalizedMarket } from '../types/domain.js';
import type { RawPolymarketMarket } from './polymarket.client.js';
import { classifyMarket } from './categorizer.js';
import { logger } from '../lib/logger.js';

/** Polymarket sometimes returns arrays as JSON-encoded strings. */
function asArray(v: string | string[] | undefined): string[] {
  if (Array.isArray(v)) return v;
  if (typeof v === 'string') {
    try {
      const parsed = JSON.parse(v);
      return Array.isArray(parsed) ? parsed.map(String) : [];
    } catch {
      return [];
    }
  }
  return [];
}

function num(v: string | number | undefined): number {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0;
  if (typeof v === 'string') {
    const n = parseFloat(v);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}

/**
 * Choose the end-date string that carries a time-of-day. Polymarket exposes both
 * `endDate` (usually a full "…T14:00:00Z" timestamp) and `endDateIso` (often
 * date-only, "2026-06-23"). Date-only would snap an hourly market to midnight and
 * read as expired — so prefer a value with an explicit time.
 */
function pickEndDate(...candidates: Array<string | undefined>): string | null {
  const present = candidates.filter((c): c is string => !!c);
  return present.find((c) => /T\d{2}:\d{2}/.test(c)) ?? present[0] ?? null;
}

/** Extract the YES probability from outcomes/prices, defaulting to the first leg. */
function extractYesProbability(raw: RawPolymarketMarket): number | null {
  const outcomes = asArray(raw.outcomes);
  const prices = asArray(raw.outcomePrices).map((p) => parseFloat(p));
  if (prices.length === 0) return null;

  const yesIdx = outcomes.findIndex((o) => /^yes$/i.test(o.trim()));
  const idx = yesIdx >= 0 ? yesIdx : 0;
  const p = prices[idx];
  if (p == null || !Number.isFinite(p)) return null;
  return Math.min(1, Math.max(0, p));
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

/**
 * Convert a raw upstream market into Implied's canonical `NormalizedMarket`.
 * Returns `null` for unusable rows (missing question/prices) so the caller can
 * skip them without throwing.
 */
export function normalizeMarket(raw: RawPolymarketMarket): NormalizedMarket | null {
  const question = raw.question?.trim();
  if (!question) return null;

  const externalId = raw.conditionId ?? raw.id;
  if (!externalId) return null;

  const probability = extractYesProbability(raw);
  const { category, marketType, asset, structure } = classifyMarket(question, raw.description);

  const status: MarketStatus = raw.closed ? 'CLOSED' : 'OPEN';
  // Prefer whichever end-date field carries a time-of-day. Polymarket's
  // `endDateIso` is often date-only ("2026-06-23"), which would collapse an
  // hourly market ("…10AM ET", real end 14:00Z) to midnight and make it look
  // already-expired. `endDate` usually has the full timestamp.
  const expiresAt = pickEndDate(raw.endDate, raw.endDateIso);

  const volumeUsd = raw.volumeNum ?? num(raw.volume);
  const liquidityUsd = raw.liquidityNum ?? num(raw.liquidity);

  return {
    externalId,
    source: 'polymarket',
    title: question,
    slug: raw.slug ? slugify(raw.slug) : slugify(`${externalId}-${question}`),
    question,
    description: raw.description ?? null,
    category,
    marketType,
    status,
    asset,
    structure,
    rawProbability: probability,
    volumeUsd,
    liquidityUsd,
    expiresAt: expiresAt ? new Date(expiresAt) : null,
    bestBid: raw.bestBid ?? null,
    bestAsk: raw.bestAsk ?? null,
  };
}

export function normalizeBatch(rows: RawPolymarketMarket[]): NormalizedMarket[] {
  const out: NormalizedMarket[] = [];
  for (const row of rows) {
    try {
      const n = normalizeMarket(row);
      if (n) out.push(n);
    } catch (err) {
      logger.warn({ err, id: row.id }, 'failed to normalize market');
    }
  }
  return out;
}
