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

/** Match the YES outcome to its CLOB token; outcome and token arrays are parallel. */
function extractYesTokenId(raw: RawPolymarketMarket): string | null {
  const outcomes = asArray(raw.outcomes);
  const tokenIds = asArray(raw.clobTokenIds);
  if (tokenIds.length === 0) return null;
  const yesIdx = outcomes.findIndex((o) => /^yes$/i.test(o.trim()));
  const token = tokenIds[yesIdx >= 0 ? yesIdx : 0]?.trim();
  return token || null;
}

function slugify(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
}

function resolutionSource(raw: RawPolymarketMarket, structure: NormalizedMarket['structure']): string | null {
  const rules = `${raw.description ?? ''} ${raw.resolutionSource ?? ''}`;
  if (/chainlink/i.test(rules)) return 'polymarket_rtds_chainlink_twap';
  if (/binance/i.test(rules)) {
    if (structure.kind === 'UP_DOWN') {
      // Daily legacy contracts compare the Close of two explicitly named
      // Binance 1m candles. Their baseline is not the open of a 1d candle.
      if (/close.{0,80}(?:1\s*minute|1m)\s+candle/is.test(rules)) return 'binance_1m_candle_close';
      return 'binance_candle_open';
    }
    if (structure.kind === 'HIT_PRICE' && structure.basis === 'touch') return 'binance_1m_high_low';
    return 'binance_candle_close';
  }
  return null;
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/** Convert a wall-clock time in an IANA zone to UTC without assuming DST. */
function zonedDateTimeUtc(year: number, month: number, day: number, hour: number, minute: number, timeZone: string): Date {
  const guess = Date.UTC(year, month, day, hour, minute);
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(guess));
  const get = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
  const represented = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return new Date(guess - (represented - guess));
}

export function parseBarrierObservationStart(title: string, slug?: string, description?: string, createdAt?: string): Date | null {
  const explicit = description?.toLowerCase().match(
    new RegExp(`\\bbetween\\s+(${MONTHS.join('|')})\\s+(\\d{1,2}),?\\s+(20\\d{2}),?\\s+(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)?\\b`),
  );
  if (explicit) {
    const month = MONTHS.indexOf(explicit[1]!);
    const day = Number(explicit[2]);
    const year = Number(explicit[3]);
    let hour = Number(explicit[4]);
    const minute = Number(explicit[5] ?? 0);
    if (explicit[6]) {
      hour %= 12;
      if (explicit[6] === 'pm') hour += 12;
    }
    return zonedDateTimeUtc(year, month, day, hour, minute, 'America/New_York');
  }
  const monthly = title.toLowerCase().match(new RegExp(`\\bin\\s+(${MONTHS.join('|')})\\b`));
  const slugYear = slug?.match(/-(20\d{2})(?:-|$)/)?.[1] ?? title.match(/\b(20\d{2})\b/)?.[1];
  if (monthly && slugYear) {
    return zonedDateTimeUtc(Number(slugYear), MONTHS.indexOf(monthly[1]!), 1, 0, 0, 'America/New_York');
  }
  if (createdAt && (/creation of this market|market's creation|market’s creation/i.test(description ?? '') || /\bby\b/i.test(title))) {
    const parsed = new Date(createdAt);
    if (Number.isFinite(parsed.getTime())) return parsed;
  }
  const match = title.toLowerCase().match(new RegExp(`\\b(${MONTHS.join('|')})\\s+(\\d{1,2})\\s*[-–—]\\s*\\d{1,2}\\b`));
  const yearMatch = slug?.match(/-(\d{4})$/) ?? title.match(/\b(20\d{2})\b/);
  if (!match || !yearMatch) return null;
  const month = MONTHS.indexOf(match[1]!);
  const day = Number(match[2]);
  const year = Number(yearMatch[1]);
  if (month < 0 || day < 1 || day > 31) return null;
  return zonedDateTimeUtc(year, month, day, 0, 0, 'America/New_York');
}

function observationStart(raw: RawPolymarketMarket, expiresAt: Date | null, structure: NormalizedMarket['structure']): Date | null {
  if (structure.kind === 'HIT_PRICE' && structure.basis === 'touch') {
    return parseBarrierObservationStart(
      raw.question ?? '', raw.slug, raw.description,
      pickEndDate(raw.createdAt, raw.creationDate, raw.startDate, raw.startDateIso) ?? undefined,
    );
  }
  if (structure.kind !== 'UP_DOWN' || expiresAt == null) return null;
  // Current short-duration crypto slugs end in the interval's UNIX start.
  const epoch = raw.slug?.match(/-(\d{10})$/)?.[1];
  if (epoch) {
    const fromSlug = new Date(Number(epoch) * 1000);
    if (Number.isFinite(fromSlug.getTime()) && fromSlug < expiresAt) return fromSlug;
  }
  const minutes = structure.windowMinutes ?? structure.windowHours * 60;
  return new Date(expiresAt.getTime() - minutes * 60_000);
}

function chainlinkWindowSeconds(start: Date | null, structure: NormalizedMarket['structure'], source: string | null): number | null {
  if (source !== 'polymarket_rtds_chainlink_twap' || start == null || structure.kind !== 'UP_DOWN') return null;
  const explicit = structure.windowMinutes != null ? structure.windowMinutes : structure.windowHours * 60;
  // Polymarket's published resolution schedule: 15m/4h moved to 60s on Aug 7;
  // 5m used 30s Aug 7-13 and 60s from Aug 14 onward.
  const aug7 = Date.UTC(2026, 7, 7);
  const aug14 = Date.UTC(2026, 7, 14);
  if (explicit === 5 && start.getTime() >= aug14) return 60;
  if (explicit === 5 && start.getTime() >= aug7) return 30;
  if ((explicit === 15 || explicit === 240) && start.getTime() >= aug7) return 60;
  return null;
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
  const expiresAtRaw = pickEndDate(raw.endDate, raw.endDateIso);
  const expiresAt = expiresAtRaw ? new Date(expiresAtRaw) : null;
  const observationStartedAt = observationStart(raw, expiresAt, structure);
  const referenceSource = resolutionSource(raw, structure);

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
    clobTokenId: extractYesTokenId(raw),
    observationStartedAt,
    referencePrice: null,
    referenceSource,
    referenceWindowSeconds: chainlinkWindowSeconds(observationStartedAt, structure, referenceSource),
    referenceObservedAt: null,
    barrierState: null,
    barrierCheckedThrough: null,
    barrierExtremePrice: null,
    barrierHitAt: null,
    expiresAt,
    bestBid: raw.bestBid ?? null,
    bestAsk: raw.bestAsk ?? null,
    depthWithin1cUsd: null,
    bidDepthWithin1cUsd: null,
    askDepthWithin1cUsd: null,
    bookUpdatedAt: null,
    bookReceivedAt: null,
    bookObservedAtSource: null,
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
