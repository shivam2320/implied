import type { Prisma, MarketCategory, MarketType, MarketStatus } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';

/** Data-access layer for markets. No business logic — just typed DB queries. */

export interface MarketFilter {
  asset?: string;
  category?: MarketCategory;
  marketType?: MarketType;
  status?: MarketStatus;
  search?: string;
  limit: number;
  offset: number;
}

export function buildWhere(filter: MarketFilter): Prisma.MarketWhereInput {
  const where: Prisma.MarketWhereInput = {};
  if (filter.asset) where.asset = filter.asset;
  if (filter.category) where.category = filter.category;
  if (filter.marketType) where.marketType = filter.marketType;
  if (filter.status) where.status = filter.status;
  if (filter.search) {
    where.OR = [
      { title: { contains: filter.search, mode: 'insensitive' } },
      { question: { contains: filter.search, mode: 'insensitive' } },
    ];
  }
  return where;
}

export async function findMarkets(filter: MarketFilter) {
  const where = buildWhere(filter);
  const [items, total] = await Promise.all([
    prisma.market.findMany({
      where,
      orderBy: { volumeUsd: 'desc' },
      take: filter.limit,
      skip: filter.offset,
    }),
    prisma.market.count({ where }),
  ]);
  return { items, total };
}

export async function findMarketById(idOrSlug: string) {
  return prisma.market.findFirst({
    where: { OR: [{ id: idOrSlug }, { slug: idOrSlug }, { externalId: idOrSlug }] },
  });
}

export async function findSnapshots(marketId: string, limit: number) {
  return prisma.marketSnapshot.findMany({
    where: { marketId },
    orderBy: { capturedAt: 'desc' },
    take: limit,
  });
}

export async function listCategories() {
  return prisma.market.groupBy({
    by: ['category'],
    _count: { _all: true },
    where: { status: 'OPEN' },
  });
}
