import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { config } from '../config/index.js';
import { redis, cacheKey } from '../lib/redis.js';
import { fetchMarketHolders, type MarketHolders } from './holders.client.js';
import type { MarketHolderData } from '../analytics/types.js';

/**
 * Holder-data sync.
 *
 * The analytics engines (smart money, confidence) run as pure functions over an
 * assembled market set, so real holder capital has to be *stored* on the market
 * ahead of time rather than fetched inside the engine. This step refreshes a
 * rolling, staleness-ordered batch of open markets each ingestion cycle: it
 * calls the holders service, distills the per-outcome AUM into `MarketHolderData`
 * and writes it onto `Market.holderData` (+ `holderSyncedAt`).
 *
 * Coverage is deliberately capped per cycle (`HOLDERS_SYNC_BATCH`) so we spread
 * load across cycles instead of hammering the upstream. Markets the service
 * doesn't track still get their `holderSyncedAt` stamped so they aren't retried
 * until the TTL lapses.
 */

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/**
 * Distill the raw holders payload into the compact per-outcome shape the engines
 * consume. Returns null unless the market has a binary yes/no book (the only
 * shape with a well-defined directional smart-vs-retail split).
 *
 * Wallet classes partition AUM as whales + dolphins + shrimps + insiders (the
 * `newWallets` class is a cross-cutting overlay and is intentionally ignored to
 * avoid double-counting). "Smart" = whales + dolphins + insiders (large/informed
 * capital); "retail" = shrimps.
 */
export function distillHolderData(raw: MarketHolders): MarketHolderData | null {
  const yes = raw.outcomes['yes']?.summary;
  const no = raw.outcomes['no']?.summary;
  if (!yes || !no) return null;

  const smart = (s: NonNullable<typeof yes>): number => {
    const c = s.composition ?? {};
    return num(c.whales?.aumUsd) + num(c.dolphins?.aumUsd) + num(c.insiders?.aumUsd);
  };
  const retail = (s: NonNullable<typeof yes>): number => num(s.composition?.shrimps?.aumUsd);

  const yesAum = num(yes.aumUsd);
  const noAum = num(no.aumUsd);
  const capturedAt = yes.capturedAt ? Date.parse(yes.capturedAt) : Date.now();

  return {
    capturedAt: Number.isFinite(capturedAt) ? capturedAt : Date.now(),
    yesAumUsd: yesAum,
    noAumUsd: noAum,
    smartYesAumUsd: smart(yes),
    smartNoAumUsd: smart(no),
    retailYesAumUsd: retail(yes),
    retailNoAumUsd: retail(no),
    totalAumUsd: yesAum + noAum,
    holders: num(yes.holders) + num(no.holders),
  };
}

interface StaleMarket {
  id: string;
  slug: string;
  externalId: string;
}

/** Open markets whose holder data is missing or older than the TTL, oldest first. */
async function findStaleMarkets(limit: number): Promise<StaleMarket[]> {
  const cutoff = new Date(Date.now() - config.holders.ttlMs);
  return prisma.market.findMany({
    where: {
      status: 'OPEN',
      OR: [{ holderSyncedAt: null }, { holderSyncedAt: { lt: cutoff } }],
    },
    // Nulls-first, then oldest sync — nulls sort ahead under asc in Postgres.
    orderBy: { holderSyncedAt: { sort: 'asc', nulls: 'first' } },
    take: limit,
    select: { id: true, slug: true, externalId: true },
  });
}

async function syncOne(m: StaleMarket): Promise<'stored' | 'empty' | 'error'> {
  try {
    const raw = await fetchMarketHolders({ slug: m.slug, conditionId: m.externalId });
    const distilled = raw ? distillHolderData(raw) : null;
    await prisma.market.update({
      where: { id: m.id },
      data: {
        holderData: (distilled ?? Prisma.JsonNull) as Prisma.InputJsonValue | typeof Prisma.JsonNull,
        holderSyncedAt: new Date(),
      },
    });
    // Bust the live-proxy cache so /markets/:id/holders reflects the fresh pull.
    if (distilled) await redis.del(cacheKey.holders(m.id)).catch(() => {});
    return distilled ? 'stored' : 'empty';
  } catch (err) {
    logger.warn({ marketId: m.id, err: (err as Error).message }, 'holder sync failed for market');
    return 'error';
  }
}

export interface HolderSyncStats {
  scanned: number;
  stored: number;
  empty: number;
  errors: number;
}

/**
 * Refresh one rolling batch of stale markets. Safe to call every ingestion
 * cycle; no-ops when disabled. Concurrency is bounded by `HOLDERS_SYNC_CONCURRENCY`.
 */
export async function syncHoldersBatch(): Promise<HolderSyncStats> {
  const stats: HolderSyncStats = { scanned: 0, stored: 0, empty: 0, errors: 0 };
  if (!config.holders.syncEnabled) return stats;

  const stale = await findStaleMarkets(config.holders.syncBatch);
  stats.scanned = stale.length;
  if (stale.length === 0) return stats;

  const conc = config.holders.syncConcurrency;
  for (let i = 0; i < stale.length; i += conc) {
    const slice = stale.slice(i, i + conc);
    const results = await Promise.all(slice.map(syncOne));
    for (const r of results) {
      if (r === 'stored') stats.stored++;
      else if (r === 'empty') stats.empty++;
      else stats.errors++;
    }
  }

  logger.info(stats, 'holder sync batch complete');
  return stats;
}
