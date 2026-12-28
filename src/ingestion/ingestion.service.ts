import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { invalidate } from '../lib/cache.js';
import { publishEvent } from '../realtime/eventBus.js';
import { RealtimeEvents, type NormalizedMarket } from '../types/domain.js';
import { getMarketSource } from './polymarket.client.js';
import { fetchClobBooks } from './clob.client.js';
import { normalizeBatch } from './normalizer.js';
import { fetchSpotPrices } from './price.client.js';
import { syncHoldersBatch } from './holders.sync.js';
import { fetchOfficialReferencePrices, hydrateBarrierPathStates, hydrateCapturedChainlinkReferences } from './referencePrice.client.js';
import { config } from '../config/index.js';

// Only snapshot when probability moved materially — keeps the time-series dense
// with signal and sparse with noise. (Volume is not a snapshot gate: low-volume
// hourly/weekly ladders barely move on volume.)
const PROB_EPSILON = 0.002; // 0.2 percentage points

export interface IngestionStats {
  fetched: number;
  upserted: number;
  snapshotsWritten: number;
  quoteObservationsWritten: number;
  expiredClosed: number;
  changedMarkets: string[];
  durationMs: number;
}

/**
 * One ingestion cycle: fetch → normalize → upsert markets → conditionally write
 * snapshots → emit realtime updates → record reference spot prices.
 */
export async function runIngestionCycle(): Promise<IngestionStats> {
  const startedAt = Date.now();
  const source = getMarketSource();

  const raw = await source.fetchMarkets();
  // BTC research uses terminal ladders only; barrier/reference collectors and
  // unrelated assets must not incur book requests or database writes.
  const normalized = normalizeBatch(raw).filter(m => !config.researchOnly ||
    m.asset === 'BTC' && (m.structure.kind === 'PRICE_RANGE' ||
      m.structure.kind === 'HIT_PRICE' && m.structure.basis === 'terminal'));
  const clobBooks = await fetchClobBooks(normalized);
  for (const market of normalized) {
    const book = market.clobTokenId ? clobBooks.get(market.clobTokenId) : null;
    if (!book) continue;
    market.bestBid = book.bestBid;
    market.bestAsk = book.bestAsk;
    market.depthWithin1cUsd = book.depthWithin1cUsd;
    market.bidDepthWithin1cUsd = book.bidDepthWithin1cUsd;
    market.askDepthWithin1cUsd = book.askDepthWithin1cUsd;
    market.bookUpdatedAt = book.updatedAt;
    market.bookReceivedAt = book.receivedAt;
    market.bookObservedAtSource = book.observedAtSource;
  }
  const referencePrices = await fetchOfficialReferencePrices(normalized);
  for (const market of normalized) {
    const reference = referencePrices.get(market.externalId);
    if (!reference) continue;
    market.referencePrice = reference.price;
    market.referenceSource = reference.source;
    market.referenceObservedAt = reference.observedAt;
  }
  await hydrateCapturedChainlinkReferences(normalized);
  await hydrateBarrierPathStates(normalized);

  let upserted = 0;
  let snapshotsWritten = 0;
  let quoteObservationsWritten = 0;
  const changedMarkets: string[] = [];

  // Process sequentially-ish in chunks to bound DB concurrency. Markets are
  // independent, so we batch with Promise.all over slices.
  const CHUNK = config.researchOnly ? 4 : 25;
  for (let i = 0; i < normalized.length; i += CHUNK) {
    const slice = normalized.slice(i, i + CHUNK);
    const results = await Promise.all(slice.map((m) => upsertOne(m)));
    for (const r of results) {
      if (r.upserted) upserted += 1;
      if (r.snapshotWritten) snapshotsWritten += 1;
      if (r.quoteObservationWritten) quoteObservationsWritten += 1;
      if (r.changed && r.marketId) {
        changedMarkets.push(r.marketId);
        await publishEvent(RealtimeEvents.MarketUpdated, {
          id: r.marketId,
          externalId: r.externalId,
          asset: r.asset,
          probability: r.probability,
        });
      }
      if (r.marketId && Math.abs(r.surpriseDelta) >= SURPRISE_THRESHOLD) {
        await publishEvent(RealtimeEvents.SurpriseDetected, {
          id: r.marketId,
          asset: r.asset,
          probability: r.probability,
          delta: Math.round(r.surpriseDelta * 1000) / 1000,
        });
      }
    }
  }

  const assets = [...new Set(normalized.map((m) => m.asset).filter((a): a is string => !!a))];
  await recordSpotPrices(assets);

  // Lifecycle: expired markets that have dropped out of the upstream feed are
  // never seen again, so their status stays OPEN forever and they pollute every
  // analytic that runs over the live (OPEN) set. Close anything past its expiry.
  const expired = await expireStaleMarkets();

  // Refresh a rolling batch of per-market holder data (real whale/retail AUM)
  // that feeds smart-money + confidence. Isolated so a holders-service hiccup
  // never fails an ingestion cycle.
  try {
    if (!config.researchOnly)
    await syncHoldersBatch();
  } catch (err) {
    logger.warn({ err: (err as Error).message }, 'holder sync batch failed');
  }

  if (changedMarkets.length > 0) {
    // Hot lists are now stale.
    await Promise.allSettled([invalidate('cache:markets:'), invalidate('cache:asset:')]);
  }

  const stats: IngestionStats = {
    fetched: raw.length,
    upserted,
    snapshotsWritten,
    quoteObservationsWritten,
    expiredClosed: expired,
    changedMarkets,
    durationMs: Date.now() - startedAt,
  };
  logger.info(stats, 'ingestion cycle complete');
  return stats;
}

/**
 * Mark OPEN markets whose expiry has passed as CLOSED. Analytics run over the
 * OPEN set, so leaving expired markets OPEN pollutes sentiment/positioning/etc.
 * with stale, frozen probabilities. Returns how many were closed.
 */
async function expireStaleMarkets(): Promise<number> {
  const res = await prisma.market.updateMany({
    where: { status: 'OPEN', expiresAt: { lt: new Date() } },
    data: { status: 'CLOSED' },
  });
  return res.count;
}

interface UpsertResult {
  upserted: boolean;
  snapshotWritten: boolean;
  quoteObservationWritten: boolean;
  changed: boolean;
  marketId?: string;
  externalId: string;
  asset: string | null;
  probability: number | null;
  surpriseDelta: number; // signed probability change this cycle
}

// A single-cycle probability jump this large is "new information entering".
const SURPRISE_THRESHOLD = 0.08;

async function upsertOne(m: NormalizedMarket): Promise<UpsertResult> {
  const existing = await prisma.market.findUnique({
    where: { externalId: m.externalId },
    select: { id: true, rawProbability: true, volumeUsd: true, bestBid: true, bestAsk: true, depthWithin1cUsd: true },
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
    clobTokenId: m.clobTokenId,
    bestBid: m.bestBid,
    bestAsk: m.bestAsk,
    depthWithin1cUsd: m.depthWithin1cUsd,
    bookUpdatedAt: m.bookUpdatedAt,
    bookReceivedAt: m.bookReceivedAt,
    observationStartedAt: m.observationStartedAt,
    referencePrice: m.referencePrice,
    referenceSource: m.referenceSource,
    referenceWindowSeconds: m.referenceWindowSeconds,
    referenceObservedAt: m.referenceObservedAt,
    barrierState: m.barrierState,
    barrierCheckedThrough: m.barrierCheckedThrough,
    barrierExtremePrice: m.barrierExtremePrice,
    barrierHitAt: m.barrierHitAt,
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
      clobTokenId: data.clobTokenId,
      bestBid: data.bestBid,
      bestAsk: data.bestAsk,
      depthWithin1cUsd: data.depthWithin1cUsd,
      bookUpdatedAt: data.bookUpdatedAt,
      bookReceivedAt: data.bookReceivedAt,
      observationStartedAt: data.observationStartedAt,
      // Once captured, an official fixing is immutable. A temporary upstream
      // failure must not erase it on the next ingestion cycle.
      referencePrice: m.referencePrice ?? undefined,
      referenceSource: data.referenceSource,
      referenceWindowSeconds: data.referenceWindowSeconds,
      referenceObservedAt: m.referenceObservedAt ?? undefined,
      barrierState: m.barrierState ?? undefined,
      barrierCheckedThrough: m.barrierCheckedThrough ?? undefined,
      barrierExtremePrice: m.barrierExtremePrice ?? undefined,
      barrierHitAt: m.barrierHitAt ?? undefined,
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
  const quoteMoved =
    m.bestBid != null && m.bestAsk != null &&
    (existing?.bestBid == null || existing.bestAsk == null ||
      Math.abs(m.bestBid - existing.bestBid) >= 0.001 ||
      Math.abs(m.bestAsk - existing.bestAsk) >= 0.001 ||
      Math.abs((m.depthWithin1cUsd ?? 0) - (existing.depthWithin1cUsd ?? 0)) >= 100);

  let snapshotWritten = false;
  if (!config.researchOnly && m.rawProbability != null && (probMoved || quoteMoved || existing == null)) {
    await prisma.marketSnapshot.create({
      data: {
        marketId: market.id,
        probability: m.rawProbability,
        volumeUsd: m.volumeUsd,
        liquidityUsd: m.liquidityUsd,
        bestBid: m.bestBid,
        bestAsk: m.bestAsk,
        depthWithin1cUsd: m.depthWithin1cUsd,
      },
    });
    snapshotWritten = true;
  }

  // Shadow research capture: every distinct source book timestamp is retained,
  // independently of the sparse MarketSnapshot movement gate.
  let quoteObservationWritten = false;
  if (
    !config.researchOnly && m.clobTokenId && m.bestBid != null && m.bestAsk != null && m.bestBid < m.bestAsk &&
    m.bookUpdatedAt && m.bookReceivedAt && m.bookObservedAtSource &&
    m.bidDepthWithin1cUsd != null && m.askDepthWithin1cUsd != null && m.depthWithin1cUsd != null
  ) {
    const inserted = await prisma.clobQuoteObservation.createMany({
      data: [{
        marketId: market.id,
        tokenId: m.clobTokenId,
        bestBid: m.bestBid,
        bestAsk: m.bestAsk,
        midpoint: (m.bestBid + m.bestAsk) / 2,
        spread: m.bestAsk - m.bestBid,
        bidDepthWithin1cUsd: m.bidDepthWithin1cUsd,
        askDepthWithin1cUsd: m.askDepthWithin1cUsd,
        depthWithin1cUsd: m.depthWithin1cUsd,
        observedAt: m.bookUpdatedAt,
        receivedAt: m.bookReceivedAt,
        observedAtSource: m.bookObservedAtSource,
      }],
      skipDuplicates: true,
    });
    quoteObservationWritten = inserted.count > 0;
  }

  const surpriseDelta =
    m.rawProbability != null && existing?.rawProbability != null
      ? m.rawProbability - existing.rawProbability
      : 0;

  return {
    upserted: existing == null,
    snapshotWritten,
    quoteObservationWritten,
    changed: probMoved || existing == null,
    marketId: market.id,
    externalId: m.externalId,
    asset: m.asset,
    probability: m.rawProbability,
    surpriseDelta,
  };
}

/**
 * Record reference spot prices used by the divergence + expected-move engines —
 * live Coinbase spot for the assets seen this cycle.
 */
async function recordSpotPrices(assets: string[]): Promise<void> {
  if (assets.length === 0) return;
  const prices = await fetchSpotPrices(assets);
  if (prices.length === 0) {
    logger.warn('no spot prices fetched this cycle');
    return;
  }
  await prisma.priceTick.createMany({
    data: prices.map((p) => ({ asset: p.asset, price: p.price, source: 'coinbase', at: p.receivedAt })),
  });
  logger.info({ assets: prices.map((p) => p.asset) }, 'recorded live spot prices');
}
