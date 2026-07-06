import type { Prisma, Signal, SignalType, SignalStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { cached, hashParams } from '../../lib/cache.js';
import { cacheKey } from '../../lib/redis.js';
import {
  buildPerformanceIndex,
  buildRarityIndex,
  getSignalPerformance,
  getBacktest,
  getRegimePerformance,
  getCalibration,
  type SignalPerformance,
} from '../../signals/signal.performance.js';

export interface SignalFilter {
  asset?: string;
  type?: SignalType;
  status?: SignalStatus;
  minConfidence?: number;
  limit: number;
  offset: number;
}

/** Attach empirical performance stats (hit rate / avg return) to a signal,
 *  preferring asset-specific history and falling back to asset-agnostic. */
function performanceFor(
  s: Signal,
  index: Map<string, SignalPerformance>,
): { historical_hit_rate: number | null; avg_return_7d_pct: number | null; sample_size: number } {
  const specific = s.asset ? index.get(`${s.type}|${s.asset}`) : undefined;
  const generic = index.get(`${s.type}|*`);
  const p = specific ?? generic;
  return {
    historical_hit_rate: p?.historicalHitRate ?? null,
    avg_return_7d_pct: p?.avgReturn7dPct ?? null,
    sample_size: p?.sampleSize ?? 0,
  };
}

function toSignalDto(
  s: Signal & { markets?: { marketId: string }[] },
  index: Map<string, SignalPerformance>,
  rarityIndex: Map<SignalType, number>,
) {
  return {
    id: s.id,
    signal: s.type.toLowerCase(),
    type: s.type,
    status: s.status.toLowerCase(),
    asset: s.asset,
    assets: s.assets,
    confidence: s.confidence,
    // Signal quality stack: how strong, how rare, how confident.
    quality: {
      strength: Math.round(s.strength * 100),
      rarity: rarityIndex.get(s.type) ?? null,
      confidence: Math.round(s.confidence * 100),
    },
    strength: s.strength,
    reason: s.reason,
    evidence: s.evidence ?? null,
    // Empirical track record — what makes a signal investable, not just descriptive.
    performance: performanceFor(s, index),
    affected_markets: s.markets?.map((m) => m.marketId) ?? [],
    created_at: s.createdAt.toISOString(),
    expires_at: s.expiresAt?.toISOString() ?? null,
  };
}

export async function listSignals(filter: SignalFilter) {
  const key = cacheKey.signals(hashParams(filter as unknown as Record<string, unknown>));
  return cached(key, 3, async () => {
    const where: Prisma.SignalWhereInput = {};
    if (filter.asset) where.OR = [{ asset: filter.asset }, { assets: { has: filter.asset } }];
    if (filter.type) where.type = filter.type;
    where.status = filter.status ?? 'ACTIVE';
    if (filter.minConfidence != null) where.confidence = { gte: filter.minConfidence };

    const [items, total, index, rarityIndex] = await Promise.all([
      prisma.signal.findMany({
        where,
        orderBy: [{ confidence: 'desc' }, { createdAt: 'desc' }],
        take: filter.limit,
        skip: filter.offset,
        include: { markets: { select: { marketId: true } } },
      }),
      prisma.signal.count({ where }),
      buildPerformanceIndex(),
      buildRarityIndex(),
    ]);
    return { items: items.map((s) => toSignalDto(s, index, rarityIndex)), total };
  });
}

export async function getPerformance(filter: { type?: SignalType; asset?: string }) {
  return getSignalPerformance(filter);
}

export async function getBacktestStats(filter: { type?: SignalType; asset?: string }) {
  return getBacktest(filter);
}

export async function getRegimePerformanceStats(filter: { type?: SignalType }) {
  return getRegimePerformance(filter);
}

export async function getCalibrationStats(filter: { type?: SignalType }) {
  return getCalibration(filter);
}

export async function getSignal(id: string) {
  const [s, index, rarityIndex] = await Promise.all([
    prisma.signal.findUnique({
      where: { id },
      include: { markets: { select: { marketId: true } } },
    }),
    buildPerformanceIndex(),
    buildRarityIndex(),
  ]);
  return s ? toSignalDto(s, index, rarityIndex) : null;
}
