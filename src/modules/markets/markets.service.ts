import type { Market, MarketSnapshot } from '@prisma/client';
import { NotFoundError } from '../../lib/errors.js';
import { cached, hashParams } from '../../lib/cache.js';
import { cacheKey } from '../../lib/redis.js';
import { ratePerHour } from '../../analytics/math.js';
import * as repo from './markets.repository.js';
import type { MarketFilter } from './markets.repository.js';

/** Serialize a Market row to its API DTO (dates → ISO, JSON passthrough). */
export function toMarketDto(m: Market) {
  return {
    id: m.id,
    external_id: m.externalId,
    source: m.source,
    title: m.title,
    slug: m.slug,
    question: m.question,
    category: m.category,
    market_type: m.marketType,
    status: m.status,
    asset: m.asset,
    structure: m.structure ?? null,
    probability: m.rawProbability,
    volume_usd: m.volumeUsd,
    liquidity_usd: m.liquidityUsd,
    expires_at: m.expiresAt?.toISOString() ?? null,
    updated_at: m.updatedAt.toISOString(),
    created_at: m.createdAt.toISOString(),
  };
}

function toSnapshotDto(s: MarketSnapshot) {
  return {
    probability: s.probability,
    volume_usd: s.volumeUsd,
    liquidity_usd: s.liquidityUsd,
    best_bid: s.bestBid,
    best_ask: s.bestAsk,
    captured_at: s.capturedAt.toISOString(),
  };
}

/** Compute simple momentum metrics from a probability series. */
function momentumFrom(snapshots: MarketSnapshot[]) {
  if (snapshots.length < 2) return { slope_per_hour: 0, change_24h: 0, samples: snapshots.length };
  const chrono = [...snapshots].reverse(); // repo returns desc
  const slope = ratePerHour(chrono.map((s) => ({ t: s.capturedAt.getTime(), p: s.probability })));
  const change = chrono[chrono.length - 1]!.probability - chrono[0]!.probability;
  return {
    slope_per_hour: Math.round(slope * 1e6) / 1e6,
    change_24h: Math.round(change * 1e4) / 1e4,
    samples: snapshots.length,
  };
}

export async function listMarkets(filter: MarketFilter) {
  const key = cacheKey.marketsList(hashParams(filter as unknown as Record<string, unknown>));
  return cached(key, 5, async () => {
    const { items, total } = await repo.findMarkets(filter);
    return { items: items.map(toMarketDto), total };
  });
}

export async function getMarketDetail(idOrSlug: string, snapshotLimit = 100) {
  const market = await repo.findMarketById(idOrSlug);
  if (!market) throw new NotFoundError('Market', idOrSlug);

  const snapshots = await repo.findSnapshots(market.id, snapshotLimit);
  return {
    ...toMarketDto(market),
    momentum: momentumFrom(snapshots),
    snapshots: snapshots.map(toSnapshotDto),
  };
}

export async function getCategories() {
  const rows = await repo.listCategories();
  return rows.map((r) => ({ category: r.category, market_count: r._count._all }));
}
