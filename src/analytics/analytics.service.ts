import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { invalidate } from '../lib/cache.js';
import { publishEvent } from '../realtime/eventBus.js';
import { RealtimeEvents } from '../types/domain.js';
import type { AssetMarketSet, MarketView, SeriesPoint } from './types.js';
import type { MarketStructure } from '../types/domain.js';
import { computeExpectedPrice } from './expectedPrice.engine.js';
import { computeVolatility } from './volatility.engine.js';
import { computeSentiment, computeBreakout } from './sentiment.engine.js';
import { detectDivergences, type DivergenceFinding } from './divergence.engine.js';

const DEFAULT_HORIZON = '30d';
// How far back to pull snapshots for momentum/volatility series.
const WINDOW_MS = 24 * 3_600_000;
const MAX_SERIES_POINTS = 120;

export interface AssetAnalyticsBundle {
  asset: string;
  horizon: string;
  expectedPrice: ReturnType<typeof computeExpectedPrice>;
  volatility: ReturnType<typeof computeVolatility>;
  sentiment: ReturnType<typeof computeSentiment>;
  breakout: ReturnType<typeof computeBreakout>;
  divergences: DivergenceFinding[];
}

/** Distinct assets that currently have open, price-relevant markets. */
export async function listTrackedAssets(): Promise<string[]> {
  const rows = await prisma.market.findMany({
    where: { asset: { not: null }, status: 'OPEN' },
    distinct: ['asset'],
    select: { asset: true },
  });
  return rows.map((r) => r.asset!).filter(Boolean);
}

/** Assemble the pure analytics input for one asset from the DB. */
export async function loadAssetMarketSet(
  asset: string,
  horizon = DEFAULT_HORIZON,
): Promise<AssetMarketSet> {
  const since = new Date(Date.now() - WINDOW_MS);

  const markets = await prisma.market.findMany({
    where: { asset, status: 'OPEN' },
    select: {
      id: true,
      title: true,
      marketType: true,
      structure: true,
      rawProbability: true,
      volumeUsd: true,
      snapshots: {
        where: { capturedAt: { gte: since } },
        orderBy: { capturedAt: 'asc' },
        select: { probability: true, capturedAt: true },
        take: MAX_SERIES_POINTS,
      },
    },
  });

  const views: MarketView[] = markets
    .filter((m) => m.rawProbability != null)
    .map((m) => {
      const series: SeriesPoint[] = m.snapshots.map((s) => ({
        t: s.capturedAt.getTime(),
        p: s.probability,
      }));
      return {
        id: m.id,
        title: m.title,
        marketType: m.marketType,
        structure: (m.structure as unknown as MarketStructure) ?? { kind: 'UNKNOWN' },
        probability: m.rawProbability!,
        volumeUsd: m.volumeUsd,
        series,
      };
    });

  const spotTicks = await prisma.priceTick.findMany({
    where: { asset, at: { gte: since } },
    orderBy: { at: 'asc' },
    select: { price: true, at: true },
    take: MAX_SERIES_POINTS,
  });
  const spotSeries = spotTicks.map((t) => ({ t: t.at.getTime(), price: t.price }));
  const spot = spotSeries.length ? spotSeries[spotSeries.length - 1]!.price : null;

  return { asset, horizon, spot, spotSeries, markets: views };
}

/** Run every engine for one asset and persist the rolled-up analytics row. */
export async function runAssetAnalytics(asset: string): Promise<AssetAnalyticsBundle> {
  const set = await loadAssetMarketSet(asset);

  const expectedPrice = computeExpectedPrice(set);
  const volatility = computeVolatility(set);
  const sentiment = computeSentiment(set);
  const breakout = computeBreakout(set);
  const divergences = detectDivergences(set, sentiment, volatility);

  const prev = await prisma.assetAnalytics.findUnique({
    where: { asset_horizon: { asset, horizon: set.horizon } },
    select: { volatilityRegime: true },
  });

  const data: Prisma.AssetAnalyticsUncheckedCreateInput = {
    asset,
    horizon: set.horizon,
    expectedPrice: expectedPrice.expectedPrice,
    ciLow: expectedPrice.ciLow,
    ciHigh: expectedPrice.ciHigh,
    expectedMovePct: expectedPrice.expectedMovePct,
    volatilityScore: volatility.volatilityScore,
    volatilityRegime: volatility.regime,
    sentimentScore: sentiment.score,
    sentimentLabel: sentiment.label,
    momentum: sentiment.momentum,
    acceleration: sentiment.acceleration,
    conviction: sentiment.conviction,
    breakoutProbability: breakout.breakoutProbability,
    distribution: (expectedPrice.distribution as unknown as Prisma.InputJsonValue) ?? Prisma.JsonNull,
    marketCount: set.markets.length,
    computedAt: new Date(),
  };

  await prisma.assetAnalytics.upsert({
    where: { asset_horizon: { asset, horizon: set.horizon } },
    create: data,
    update: data,
  });

  // Emit a volatility.changed event when the regime flips.
  if (prev && prev.volatilityRegime !== volatility.regime) {
    await publishEvent(RealtimeEvents.VolatilityChanged, {
      asset,
      from: prev.volatilityRegime,
      to: volatility.regime,
      volatilityScore: volatility.volatilityScore,
    });
  }

  return { asset, horizon: set.horizon, expectedPrice, volatility, sentiment, breakout, divergences };
}

/** Run analytics for all tracked assets; returns bundles for signal generation. */
export async function runAllAnalytics(): Promise<AssetAnalyticsBundle[]> {
  const assets = await listTrackedAssets();
  const bundles: AssetAnalyticsBundle[] = [];
  for (const asset of assets) {
    try {
      bundles.push(await runAssetAnalytics(asset));
    } catch (err) {
      logger.error({ err, asset }, 'asset analytics failed');
    }
  }
  await invalidate('cache:asset:');
  await invalidate('cache:volatility:');
  logger.info({ assets: assets.length }, 'analytics cycle complete');
  return bundles;
}
