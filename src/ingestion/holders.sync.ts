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
 * size/source cohort retained in the legacy `smart*` fields); "retail" =
 * shrimps. These are descriptive source classifications and do not establish
 * information advantage.
 */
export function distillHolderData(raw: MarketHolders): MarketHolderData | null {
  const find = (label: string) => Object.entries(raw.outcomes).find(([key]) => key.trim().toLowerCase() === label)?.[1].summary;
  const yes = find('yes');
  const no = find('no');
  if (!yes || !no) return null;
  if (typeof yes.aumUsd !== 'number' || !Number.isFinite(yes.aumUsd) || yes.aumUsd < 0) return null;
  if (typeof no.aumUsd !== 'number' || !Number.isFinite(no.aumUsd) || no.aumUsd < 0) return null;

  const smart = (s: NonNullable<typeof yes>): number => {
    const c = s.composition ?? {};
    return num(c.whales?.aumUsd) + num(c.dolphins?.aumUsd) + num(c.insiders?.aumUsd);
  };
  const retail = (s: NonNullable<typeof yes>): number => num(s.composition?.shrimps?.aumUsd);

  const yesAum = num(yes.aumUsd);
  const noAum = num(no.aumUsd);
  const captureTimes = [yes.capturedAt, no.capturedAt]
    .map((value) => value ? Date.parse(value) : NaN)
    .filter(Number.isFinite);
  // Use the oldest component timestamp: a two-sided snapshot is only as fresh
  // as its older outcome. A snapshot without both source timestamps cannot pass
  // the freshness gate and is not persisted as usable holder data.
  if (captureTimes.length !== 2) return null;
  const capturedAt = Math.min(...captureTimes);

  return {
    capturedAt,
    yesAumUsd: yesAum,
    noAumUsd: noAum,
    smartYesAumUsd: smart(yes),
    smartNoAumUsd: smart(no),
    retailYesAumUsd: retail(yes),
    retailNoAumUsd: retail(no),
    totalAumUsd: yesAum + noAum,
    holders: num(yes.holders) + num(no.holders),
    // The analytics engine consumes only the compact fields above. Retaining
    // the normalized source snapshot lets API reads expose composition and top
    // holders without making a synchronous upstream request.
    raw,
  };
}

interface StaleMarket {
  id: string;
  slug: string;
  externalId: string;
}

export function holderPayloadMatchesMarket(raw: MarketHolders, market: StaleMarket): boolean {
  const expectedCondition = market.externalId.trim().toLowerCase();
  const expectedSlug = market.slug.trim().toLowerCase();
  const returnedIds = [raw.market.conditionId, raw.market.id]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .map((value) => value.trim().toLowerCase());
  const returnedSlug = raw.market.slug?.trim().toLowerCase() ?? null;
  return returnedIds.includes(expectedCondition) || returnedSlug === expectedSlug;
}

/** Open markets whose holder data is missing or older than the TTL, oldest first. */
async function findStaleMarkets(limit: number): Promise<StaleMarket[]> {
  const cutoff = new Date(Date.now() - config.holders.ttlMs);
  const retryCutoff = new Date(Date.now() - config.holders.errorRetryMs);
  return prisma.market.findMany({
    where: {
      status: 'OPEN',
      AND: [
        { OR: [{ holderSyncedAt: null }, { holderSyncedAt: { lt: cutoff } }] },
        { OR: [{ holderSyncAttemptedAt: null }, { holderSyncAttemptedAt: { lt: retryCutoff } }] },
      ],
    },
    // Nulls-first, then oldest sync — nulls sort ahead under asc in Postgres.
    orderBy: { holderSyncedAt: { sort: 'asc', nulls: 'first' } },
    take: limit,
    select: { id: true, slug: true, externalId: true },
  });
}

async function syncOne(m: StaleMarket): Promise<'stored' | 'empty' | 'invalid' | 'error'> {
  const attemptedAt = new Date();
  try {
    const raw = await fetchMarketHolders({ slug: m.slug, conditionId: m.externalId });
    if (raw && !holderPayloadMatchesMarket(raw, m)) {
      throw new Error('holder payload identity does not match requested market');
    }
    const distilled = raw ? distillHolderData(raw) : null;
    const status = !raw ? 'EMPTY' : distilled ? 'AVAILABLE' : 'UNSUPPORTED_OUTCOMES';
    await prisma.market.update({
      where: { id: m.id },
      data: {
        ...(distilled ? {
          holderData: distilled as unknown as Prisma.InputJsonValue,
          holderDataCapturedAt: new Date(distilled.capturedAt),
        } : {}),
        holderSyncedAt: attemptedAt,
        holderSyncAttemptedAt: attemptedAt,
        holderSyncStatus: status,
        holderSyncError: null,
      },
    });
    // Bust the live-proxy cache so /markets/:id/holders reflects the fresh pull.
    await redis.del(cacheKey.holders(m.id)).catch(() => {});
    return distilled ? 'stored' : raw ? 'invalid' : 'empty';
  } catch (err) {
    logger.warn({ marketId: m.id, err: (err as Error).message }, 'holder sync failed for market');
    await prisma.market.update({
      where: { id: m.id },
      data: {
        holderSyncAttemptedAt: attemptedAt,
        holderSyncStatus: 'ERROR',
        holderSyncError: (err as Error).message.slice(0, 500),
      },
    }).catch((updateErr) => logger.warn({ marketId: m.id, err: (updateErr as Error).message }, 'failed to persist holder sync error'));
    return 'error';
  }
}

export interface HolderSyncStats {
  scanned: number;
  stored: number;
  empty: number;
  invalid: number;
  errors: number;
}

/**
 * Refresh one rolling batch of stale markets. Safe to call every ingestion
 * cycle; no-ops when disabled. Concurrency is bounded by `HOLDERS_SYNC_CONCURRENCY`.
 */
export async function syncHoldersBatch(): Promise<HolderSyncStats> {
  const stats: HolderSyncStats = { scanned: 0, stored: 0, empty: 0, invalid: 0, errors: 0 };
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
      else if (r === 'invalid') stats.invalid++;
      else stats.errors++;
    }
  }

  logger.info(stats, 'holder sync batch complete');
  return stats;
}
