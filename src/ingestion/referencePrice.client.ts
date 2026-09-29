import { config } from '../config/index.js';
import { logger } from '../lib/logger.js';
import type { NormalizedMarket } from '../types/domain.js';
import { prisma } from '../lib/prisma.js';

export interface OfficialReferencePrice {
  price: number;
  source: 'binance_candle_open' | 'binance_1m_candle_close';
  observedAt: Date;
}

const BINANCE_INTERVALS = new Map<number, string>([
  [1, '1m'], [3, '3m'], [5, '5m'], [15, '15m'], [30, '30m'],
  [60, '1h'], [120, '2h'], [240, '4h'], [360, '6h'], [480, '8h'],
  [720, '12h'], [1440, '1d'], [4320, '3d'], [10080, '1w'],
]);

interface ReferenceRequest { url: URL; valueIndex: 1 | 4 }

function referenceRequest(market: NormalizedMarket): ReferenceRequest | null {
  if (market.marketType !== 'UP_DOWN' || market.structure.kind !== 'UP_DOWN') return null;
  if ((market.referenceSource !== 'binance_candle_open' && market.referenceSource !== 'binance_1m_candle_close') ||
      !market.observationStartedAt || !market.asset) return null;
  const minutes = market.structure.windowMinutes ?? market.structure.windowHours * 60;
  const interval = market.referenceSource === 'binance_1m_candle_close' ? '1m' : BINANCE_INTERVALS.get(minutes);
  if (!interval) return null;
  const startMs = market.observationStartedAt.getTime();
  if (!Number.isFinite(startMs) || startMs > Date.now() + 5_000) return null;
  const url = new URL('/api/v3/klines', config.ingestion.binanceUrl);
  url.searchParams.set('symbol', `${market.asset.toUpperCase()}USDT`);
  url.searchParams.set('interval', interval);
  url.searchParams.set('startTime', String(startMs));
  url.searchParams.set('endTime', String(startMs + (market.referenceSource === 'binance_1m_candle_close' ? 60_000 : minutes * 60_000)));
  url.searchParams.set('limit', '1');
  return { url, valueIndex: market.referenceSource === 'binance_1m_candle_close' ? 4 : 1 };
}

/** Fetch exact Binance candle opens for contracts whose rules name Binance. */
export async function fetchOfficialReferencePrices(
  markets: NormalizedMarket[],
): Promise<Map<string, OfficialReferencePrice>> {
  const eligible = markets.map((market) => ({ market, request: referenceRequest(market) }))
    .filter((item): item is { market: NormalizedMarket; request: ReferenceRequest } => item.request != null);
  const out = new Map<string, OfficialReferencePrice>();
  const concurrency = 8;

  for (let i = 0; i < eligible.length; i += concurrency) {
    await Promise.all(eligible.slice(i, i + concurrency).map(async ({ market, request }) => {
      try {
        const res = await fetch(request.url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(8_000) });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const rows = await res.json() as unknown;
        if (!Array.isArray(rows) || !Array.isArray(rows[0])) throw new Error('invalid kline response');
        const openTime = Number(rows[0][0]);
        const price = Number(rows[0][request.valueIndex]);
        if (openTime !== market.observationStartedAt!.getTime() || !Number.isFinite(price) || price <= 0) {
          throw new Error('kline does not match contract observation start');
        }
        out.set(market.externalId, { price, source: market.referenceSource as OfficialReferencePrice['source'], observedAt: new Date() });
      } catch (err) {
        logger.warn({ marketId: market.externalId, err: (err as Error).message }, 'official reference price unavailable');
      }
    }));
  }
  return out;
}

/** Backfill exact boundary samples captured by the long-lived RTDS collector. */
export async function hydrateCapturedChainlinkReferences(markets: NormalizedMarket[]): Promise<void> {
  const eligible = markets.filter((m) =>
    m.referenceSource === 'polymarket_rtds_chainlink_twap' && m.referencePrice == null &&
    m.asset != null && m.observationStartedAt != null && m.referenceWindowSeconds != null,
  );
  if (eligible.length === 0) return;
  const ticks = await prisma.referencePriceTick.findMany({
    where: {
      source: 'polymarket_rtds_chainlink_twap',
      OR: eligible.map((m) => ({
        asset: m.asset!, windowSeconds: m.referenceWindowSeconds!, observedAt: m.observationStartedAt!,
      })),
    },
  });
  const byKey = new Map(ticks.map((t) => [`${t.asset}:${t.windowSeconds}:${t.observedAt.getTime()}`, t]));
  for (const market of eligible) {
    const tick = byKey.get(`${market.asset}:${market.referenceWindowSeconds}:${market.observationStartedAt!.getTime()}`);
    if (!tick) continue;
    market.referencePrice = tick.price;
    market.referenceObservedAt = tick.observedAt;
  }
}

interface BinanceCandle { openTime: number; high: number; low: number; closeTime: number; intervalMs: number }

async function fetchCandles(asset: string, startMs: number, endMs: number, interval: '1m' | '1h'): Promise<BinanceCandle[]> {
  const out: BinanceCandle[] = [];
  const intervalMs = interval === '1h' ? 3_600_000 : 60_000;
  let cursor = startMs;
  while (cursor <= endMs) {
    const url = new URL('/api/v3/klines', config.ingestion.binanceUrl);
    url.searchParams.set('symbol', `${asset.toUpperCase()}USDT`);
    url.searchParams.set('interval', interval);
    url.searchParams.set('startTime', String(cursor));
    url.searchParams.set('endTime', String(endMs));
    url.searchParams.set('limit', '1000');
    const res = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
    if (!res.ok) throw new Error(`Binance path HTTP ${res.status}`);
    const rows = await res.json() as unknown;
    if (!Array.isArray(rows) || rows.length === 0) break;
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      const candle = { openTime: Number(row[0]), high: Number(row[2]), low: Number(row[3]), closeTime: Number(row[6]), intervalMs };
      if (Number.isFinite(candle.openTime) && Number.isFinite(candle.high) && Number.isFinite(candle.low) &&
          Number.isFinite(candle.closeTime) && candle.closeTime <= endMs) out.push(candle);
    }
    const last = rows[rows.length - 1];
    const lastOpen = Array.isArray(last) ? Number(last[0]) : NaN;
    if (!Number.isFinite(lastOpen) || lastOpen < cursor) break;
    cursor = lastOpen + intervalMs;
    if (rows.length < 1000) break;
  }
  return out;
}

async function fetchBarrierPath(asset: string, startMs: number, endMs: number): Promise<BinanceCandle[]> {
  if (endMs - startMs <= 6 * 3_600_000) return fetchCandles(asset, startMs, endMs, '1m');
  const currentHourStart = Math.floor(endMs / 3_600_000) * 3_600_000;
  const hourlyEnd = currentHourStart - 1;
  const hourly = hourlyEnd >= startMs ? await fetchCandles(asset, startMs, hourlyEnd, '1h') : [];
  const tailStart = hourly.length ? hourly[hourly.length - 1]!.closeTime + 1 : startMs;
  const tail = tailStart <= endMs ? await fetchCandles(asset, tailStart, endMs, '1m') : [];
  return [...hourly, ...tail];
}

/** Verify touch-market path state against the contract's Binance 1m High/Low source. */
export async function hydrateBarrierPathStates(markets: NormalizedMarket[], nowMs = Date.now()): Promise<void> {
  const eligible = markets.filter((m) =>
    m.referenceSource === 'binance_1m_high_low' && m.asset && m.observationStartedAt &&
    m.structure.kind === 'HIT_PRICE' && m.structure.basis === 'touch',
  );
  if (eligible.length === 0) return;
  const existing = await prisma.market.findMany({
    where: { externalId: { in: eligible.map((m) => m.externalId) } },
    select: { externalId: true, barrierState: true, barrierCheckedThrough: true, barrierExtremePrice: true, barrierHitAt: true },
  });
  const prior = new Map(existing.map((m) => [m.externalId, m]));
  const groups = new Map<string, NormalizedMarket[]>();
  for (const market of eligible) {
    const key = `${market.asset}:${market.observationStartedAt!.getTime()}`;
    groups.set(key, [...(groups.get(key) ?? []), market]);
  }
  const entries = [...groups.values()];
  for (let i = 0; i < entries.length; i += 3) {
    await Promise.all(entries.slice(i, i + 3).map(async (group) => {
      const unresolved = group.filter((m) => prior.get(m.externalId)?.barrierState !== 'hit');
      for (const market of group) {
        const p = prior.get(market.externalId);
        if (p?.barrierState === 'hit') {
          market.barrierState = 'hit'; market.barrierCheckedThrough = p.barrierCheckedThrough;
          market.barrierExtremePrice = p.barrierExtremePrice; market.barrierHitAt = p.barrierHitAt;
        }
      }
      if (unresolved.length === 0) return;
      const startMs = Math.min(...unresolved.map((m) => {
        const checked = prior.get(m.externalId)?.barrierCheckedThrough?.getTime();
        return checked != null ? checked + 1 : m.observationStartedAt!.getTime();
      }));
      const endMs = Math.min(nowMs - 60_000, ...unresolved.map((m) => m.expiresAt?.getTime() ?? nowMs));
      if (endMs < startMs) return;
      try {
        const candles = await fetchBarrierPath(group[0]!.asset!, startMs, endMs);
        if (candles.length === 0) return;
        for (const market of unresolved) {
          if (market.structure.kind !== 'HIT_PRICE') continue;
          const p = prior.get(market.externalId);
          const isDown = market.structure.comparator === 'lte';
          const strike = market.structure.strike;
          let extreme = p?.barrierExtremePrice ?? (isDown ? Infinity : -Infinity);
          let hitAt = p?.barrierHitAt ?? null;
          let hitCandle: BinanceCandle | null = null;
          for (const candle of candles) {
            extreme = isDown ? Math.min(extreme, candle.low) : Math.max(extreme, candle.high);
            if (!hitAt && (isDown ? candle.low <= strike : candle.high >= strike)) {
              hitCandle = candle;
              hitAt = new Date(candle.openTime);
            }
          }
          // Hourly extrema are exact for hit/no-hit detection. If the first hit
          // was located in an hourly aggregate, refine its timestamp to the
          // actual one-minute candle named by the contract rules.
          if (hitCandle?.intervalMs === 3_600_000) {
            const minute = await fetchCandles(group[0]!.asset!, hitCandle.openTime, hitCandle.closeTime, '1m');
            const exact = minute.find((c) => isDown ? c.low <= strike : c.high >= strike);
            if (exact) hitAt = new Date(exact.openTime);
          }
          market.barrierExtremePrice = Number.isFinite(extreme) ? extreme : null;
          market.barrierCheckedThrough = new Date(candles[candles.length - 1]!.closeTime);
          market.barrierHitAt = hitAt;
          market.barrierState = hitAt ? 'hit' : 'verified_not_hit';
        }
      } catch (err) {
        logger.warn({ asset: group[0]!.asset, err: (err as Error).message }, 'barrier path verification unavailable');
      }
    }));
  }
}
