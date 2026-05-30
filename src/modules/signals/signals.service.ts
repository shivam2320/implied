import type { Prisma, Signal, SignalType, SignalStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { cached, hashParams } from '../../lib/cache.js';
import { cacheKey } from '../../lib/redis.js';

export interface SignalFilter {
  asset?: string;
  type?: SignalType;
  status?: SignalStatus;
  minConfidence?: number;
  limit: number;
  offset: number;
}

function toSignalDto(s: Signal & { markets?: { marketId: string }[] }) {
  return {
    id: s.id,
    signal: s.type.toLowerCase(),
    type: s.type,
    status: s.status.toLowerCase(),
    asset: s.asset,
    assets: s.assets,
    confidence: s.confidence,
    strength: s.strength,
    reason: s.reason,
    evidence: s.evidence ?? null,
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

    const [items, total] = await Promise.all([
      prisma.signal.findMany({
        where,
        orderBy: [{ confidence: 'desc' }, { createdAt: 'desc' }],
        take: filter.limit,
        skip: filter.offset,
        include: { markets: { select: { marketId: true } } },
      }),
      prisma.signal.count({ where }),
    ]);
    return { items: items.map(toSignalDto), total };
  });
}

export async function getSignal(id: string) {
  const s = await prisma.signal.findUnique({
    where: { id },
    include: { markets: { select: { marketId: true } } },
  });
  return s ? toSignalDto(s) : null;
}
