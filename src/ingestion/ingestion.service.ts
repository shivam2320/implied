import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { invalidate } from '../lib/cache.js';
import { publishEvent } from '../realtime/eventBus.js';
import { RealtimeEvents, type NormalizedMarket } from '../types/domain.js';
import { getMarketSource } from './polymarket.client.js';
import { normalizeBatch } from './normalizer.js';
import { generateMockSpotPrices } from './mock/mockData.js';
import { config } from '../config/index.js';

// Only snapshot when something materially moved — keeps the time-series dense
// with signal and sparse with noise.
const PROB_EPSILON = 0.002; // 0.2 percentage points
const VOLUME_EPSILON_PCT = 0.01; // 1% volume change

export interface IngestionStats {
  fetched: number;
  upserted: number;
  snapshotsWritten: number;
  changedMarkets: string[];
  durationMs: number;
}

let mockTick = 0;

/**
 * One ingestion cycle: fetch → normalize → upsert markets → conditionally write
 * snapshots → emit realtime updates → record reference spot prices.
 */
export async function runIngestionCycle(): Promise<IngestionStats> {
  const startedAt = Date.now();
  const source = getMarketSource();

  const raw = await source.fetchMarkets();
  const normalized = normalizeBatch(raw);

  let upserted = 0;
  let snapshotsWritten = 0;
  const changedMarkets: string[] = [];

  // Process sequentially-ish in chunks to bound DB concurrency. Markets are
  // independent, so we batch with Promise.all over slices.
  const CHUNK = 25;
  for (let i = 0; i < normalized.length; i += CHUNK) {
    const slice = normalized.slice(i, i + CHUNK);
    const results = await Promise.all(slice.map((m) => upsertOne(m)));
    for (const r of results) {
      if (r.upserted) upserted += 1;
      if (r.snapshotWritten) snapshotsWritten += 1;
      if (r.changed && r.marketId) {
        changedMarkets.push(r.marketId);
        await publishEvent(RealtimeEvents.MarketUpdated, {
          id: r.marketId,
          externalId: r.externalId,
          asset: r.asset,
          probability: r.probability,
        });
      }
    }
  }

  await recordSpotPrices();

  if (changedMarkets.length > 0) {
    // Hot lists are now stale.
    await Promise.allSettled([invalidate('cache:markets:'), invalidate('cache:asset:')]);
  }

  const stats: IngestionStats = {
    fetched: raw.length,
    upserted,
    snapshotsWritten,
    changedMarkets,
    durationMs: Date.now() - startedAt,
  };
  logger.info(stats, 'ingestion cycle complete');
  return stats;
}

interface UpsertResult {
  upserted: boolean;
  snapshotWritten: boolean;
  changed: boolean;
  marketId?: string;
  externalId: string;
  asset: string | null;
  probability: number | null;
}

async function upsertOne(m: NormalizedMarket): Promise<UpsertResult> {
  const existing = await prisma.market.findUnique({
    where: { externalId: m.externalId },
    select: { id: true, rawProbability: true, volumeUsd: true },
  });

  const data: Prisma.MarketUncheckedCreateInput = {
    externalId: m.externalId,
    source: m.source,
    title: m.title,
    slug: m.slug,
    question: m.question,
    description: m.description,
    category: m.category,
    marketType: m.marketType,
    status: m.status,
    asset: m.asset,
    structure: m.structure as unknown as Prisma.InputJsonValue,
    rawProbability: m.rawProbability,
    volumeUsd: m.volumeUsd,
    liquidityUsd: m.liquidityUsd,
    expiresAt: m.expiresAt,
    lastIngestedAt: new Date(),
  };

  const market = await prisma.market.upsert({
    where: { externalId: m.externalId },
    create: data,
    update: {
      title: data.title,
      status: data.status,
      category: data.category,
      marketType: data.marketType,
      asset: data.asset,
      structure: data.structure,
      rawProbability: data.rawProbability,
      volumeUsd: data.volumeUsd,
      liquidityUsd: data.liquidityUsd,
      expiresAt: data.expiresAt,
      lastIngestedAt: data.lastIngestedAt,
    },
    select: { id: true },
  });

  // Decide whether this constitutes a meaningful change worth snapshotting.
  const probMoved =
    m.rawProbability != null &&
    (existing?.rawProbability == null ||
      Math.abs(m.rawProbability - existing.rawProbability) >= PROB_EPSILON);
  const volMoved =
    existing == null ||
    (existing.volumeUsd > 0 &&
      Math.abs(m.volumeUsd - existing.volumeUsd) / existing.volumeUsd >= VOLUME_EPSILON_PCT);

  let snapshotWritten = false;
  if (m.rawProbability != null && (probMoved || volMoved || existing == null)) {
    await prisma.marketSnapshot.create({
      data: {
        marketId: market.id,
        probability: m.rawProbability,
        volumeUsd: m.volumeUsd,
        liquidityUsd: m.liquidityUsd,
        bestBid: m.bestBid,
        bestAsk: m.bestAsk,
      },
    });
    snapshotWritten = true;
  }

  return {
    upserted: existing == null,
    snapshotWritten,
    changed: probMoved || existing == null,
    marketId: market.id,
    externalId: m.externalId,
    asset: m.asset,
    probability: m.rawProbability,
  };
}

/**
 * Record reference spot prices used by the divergence engine. With the mock
 * source these are synthetic and deliberately lag the prediction markets; with
 * a real source you would wire an exchange/index feed here.
 */
async function recordSpotPrices(): Promise<void> {
  if (config.ingestion.source !== 'mock') return; // real spot feed wired elsewhere
  mockTick += 1;
  const ticks = generateMockSpotPrices(mockTick);
  await prisma.priceTick.createMany({
    data: ticks.map((t) => ({ asset: t.asset, price: t.price, source: 'mock-reference' })),
  });
}
