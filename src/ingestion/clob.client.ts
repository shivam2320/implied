import { config } from '../config/index.js';
import { logger } from '../lib/logger.js';
import type { NormalizedMarket } from '../types/domain.js';

interface RawLevel {
  price?: string | number;
  size?: string | number;
}

interface RawBook {
  asset_id?: string;
  timestamp?: string | number;
  bids?: RawLevel[];
  asks?: RawLevel[];
}

export interface ClobBook {
  tokenId: string;
  bestBid: number;
  bestAsk: number;
  depthWithin1cUsd: number;
  bidDepthWithin1cUsd: number;
  askDepthWithin1cUsd: number;
  updatedAt: Date;
  receivedAt: Date;
  observedAtSource: 'exchange' | 'received_fallback';
}

const DEPTH_BAND = 0.01;
const CONCURRENCY = 12;

function finiteNumber(value: string | number | undefined): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) ? n : null;
}

function timestampDate(
  value: string | number | undefined,
  fallbackMs: number,
): { at: Date; source: ClobBook['observedAtSource'] } {
  const numeric = finiteNumber(value);
  const parsedMs = numeric != null && numeric > 0
    ? (numeric < 1e12 ? numeric * 1000 : numeric)
    : typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(parsedMs) || parsedMs <= 0 || parsedMs > fallbackMs + 5 * 60_000) {
    return { at: new Date(fallbackMs), source: 'received_fallback' };
  }
  return { at: new Date(parsedMs), source: 'exchange' };
}

/** Parse and validate one YES-token book. Exported for deterministic unit tests. */
export function parseClobBook(raw: RawBook, tokenId: string, receivedAtMs = Date.now()): ClobBook | null {
  const bids = (raw.bids ?? [])
    .map((l) => ({ price: finiteNumber(l.price), size: finiteNumber(l.size) }))
    .filter((l): l is { price: number; size: number } => l.price != null && l.size != null && l.price > 0 && l.price < 1 && l.size > 0);
  const asks = (raw.asks ?? [])
    .map((l) => ({ price: finiteNumber(l.price), size: finiteNumber(l.size) }))
    .filter((l): l is { price: number; size: number } => l.price != null && l.size != null && l.price > 0 && l.price < 1 && l.size > 0);
  if (!bids.length || !asks.length) return null;

  const bestBid = Math.max(...bids.map((l) => l.price));
  const bestAsk = Math.min(...asks.map((l) => l.price));
  if (!(bestBid < bestAsk)) return null;

  // Dollar notional executable within one probability cent of either touch.
  const bidDepth = bids
    .filter((l) => l.price >= bestBid - DEPTH_BAND - 1e-12)
    .reduce((sum, l) => sum + l.price * l.size, 0);
  const askDepth = asks
    .filter((l) => l.price <= bestAsk + DEPTH_BAND + 1e-12)
    .reduce((sum, l) => sum + l.price * l.size, 0);
  const observed = timestampDate(raw.timestamp, receivedAtMs);

  return {
    tokenId,
    bestBid,
    bestAsk,
    depthWithin1cUsd: bidDepth + askDepth,
    bidDepthWithin1cUsd: bidDepth,
    askDepthWithin1cUsd: askDepth,
    updatedAt: observed.at,
    receivedAt: new Date(receivedAtMs),
    observedAtSource: observed.source,
  };
}

async function fetchOne(tokenId: string): Promise<ClobBook | null> {
  const url = new URL('/book', config.ingestion.clobUrl);
  url.searchParams.set('token_id', tokenId);
  try {
    const receivedAt = Date.now();
    const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8_000) });
    if (!res.ok) {
      logger.debug({ tokenId, status: res.status }, 'CLOB book unavailable');
      return null;
    }
    return parseClobBook((await res.json()) as RawBook, tokenId, receivedAt);
  } catch (err) {
    logger.debug({ tokenId, err: (err as Error).message }, 'CLOB book fetch failed');
    return null;
  }
}

/**
 * Fetch live YES-token books for price markets only. Failures are isolated and
 * omitted: the canonical fitter must prefer missing data over a fabricated book.
 */
export async function fetchClobBooks(markets: NormalizedMarket[]): Promise<Map<string, ClobBook>> {
  const tokenIds = [...new Set(markets
    .filter((m) => m.asset && m.marketType !== 'EVENT' && m.marketType !== 'UNKNOWN')
    .map((m) => m.clobTokenId)
    .filter((id): id is string => !!id))];
  const books = new Map<string, ClobBook>();
  for (let i = 0; i < tokenIds.length; i += CONCURRENCY) {
    const batch = await Promise.all(tokenIds.slice(i, i + CONCURRENCY).map(fetchOne));
    for (const book of batch) if (book) books.set(book.tokenId, book);
  }
  logger.info({ requested: tokenIds.length, available: books.size }, 'fetched Polymarket CLOB books');
  return books;
}
