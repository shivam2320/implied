import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { invalidate } from '../lib/cache.js';
import { redis } from '../lib/redis.js';
import { publishEvent } from '../realtime/eventBus.js';
import { computeRegime } from './regime.engine.js';
import { RealtimeEvents } from '../types/domain.js';
import type { AssetMarketSet, MarketView, SeriesPoint, MarketHolderData } from './types.js';
import type { MarketStructure } from '../types/domain.js';
import { computeExpectedPrice } from './expectedPrice.engine.js';
import { computeOutcomeUncertainty } from './volatility.engine.js';
import { computeSentiment, computeBreakout, computeSentimentWindows } from './sentiment.engine.js';
import { detectDivergences, type DivergenceFinding } from './divergence.engine.js';
import { computeTailRisk } from './tailRisk.engine.js';
import { computeConvictionScore } from './conviction.engine.js';
import { computeConfidenceScore } from './confidence.engine.js';
import { computeFlow } from './flow.engine.js';
import { computeVolatilityFlow, computeVolatilityMomentum } from './volatilityFlow.engine.js';
import type { RepricingInput } from './repricing.engine.js';
import { computeDistributionShift } from './distributionShift.engine.js';
import { computeSmartMoney, computeSmartMoneyMomentum } from './smartMoney.engine.js';
import { isIntradayCandle } from './marketFilters.js';

// How far back to pull snapshots for momentum/volatility series.
const WINDOW_MS = 24 * 3_600_000;
const MAX_SERIES_POINTS = 120;

/**
 * Expiry-based horizon buckets. Live prediction markets span wildly different
 * expiries (a 1-day "in May" market vs a "by Dec 2026" market). Mixing them in
 * one implied distribution is meaningless, so we bucket markets by days-to-expiry
 * and compute a coherent expected price per horizon.
 */
const HORIZONS: Array<{ label: string; minDays: number; maxDays: number }> = [
  { label: '7d', minDays: 0, maxDays: 14 },
  { label: '30d', minDays: 14, maxDays: 60 },
  { label: '90d', minDays: 60, maxDays: 150 },
  { label: '1y', minDays: 150, maxDays: 600 },
];

export interface AssetAnalyticsBundle {
  asset: string;
  horizon: string;
  expectedPrice: ReturnType<typeof computeExpectedPrice>;
  flowVolatility: ReturnType<typeof computeVolatilityFlow>;
  outcomeUncertainty: ReturnType<typeof computeOutcomeUncertainty>;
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

/** Assemble the full pure analytics input for one asset from the DB. */
export async function loadAssetMarketSet(asset: string): Promise<AssetMarketSet> {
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
      liquidityUsd: true,
      holderData: true,
      expiresAt: true,
      snapshots: {
        where: { capturedAt: { gte: since } },
        orderBy: { capturedAt: 'asc' },
        select: { probability: true, capturedAt: true },
        take: MAX_SERIES_POINTS,
      },
    },
  });

  const views: MarketView[] = markets
    .filter((m) => m.rawProbability != null && !isIntradayCandle(m.title))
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
        liquidityUsd: m.liquidityUsd,
        expiresAt: m.expiresAt?.getTime() ?? null,
        series,
        holders: (m.holderData as unknown as MarketHolderData | null) ?? null,
      };
    });

  const spotTicks = await prisma.priceTick.findMany({
    where: { asset, at: { gte: since } },
    orderBy: { at: 'asc' },
    select: { price: true, at: true },
    take: MAX_SERIES_POINTS,
  });
  const spotSeries = spotTicks.map((t) => ({ t: t.at.getTime(), price: t.price }));
  let spot = spotSeries.length ? spotSeries[spotSeries.length - 1]!.price : null;
  // Fall back to the latest tick regardless of age so spot-dependent engines
  // (skew, tail risk, levels) still work when no ingestion happened in the window.
  if (spot == null) {
    const latest = await prisma.priceTick.findFirst({
      where: { asset },
      orderBy: { at: 'desc' },
      select: { price: true },
    });
    spot = latest?.price ?? null;
  }

  return { asset, horizon: 'all', spot, spotSeries, markets: views };
}

/** Price-structured markets (the only ones that carry price information). */
function priceMarkets(markets: MarketView[]): MarketView[] {
  return markets.filter((m) => m.marketType === 'PRICE_RANGE' || m.marketType === 'HIT_PRICE');
}

/** Bucket price markets by days-to-expiry into the horizon that has the most. */
function horizonBuckets(set: AssetMarketSet): Array<{ label: string; markets: MarketView[] }> {
  const now = Date.now();
  const priced = priceMarkets(set.markets).filter((m) => m.expiresAt != null);

  const buckets = HORIZONS.map((h) => ({
    label: h.label,
    markets: priced.filter((m) => {
      const days = (m.expiresAt! - now) / 86_400_000;
      return days >= h.minDays && days < h.maxDays;
    }),
  })).filter((b) => b.markets.length >= 3);

  // Fallback: if no bucket has enough coherent markets, expose one 'all' horizon
  // so the asset still has queryable sentiment/volatility.
  if (buckets.length === 0) return [{ label: 'all', markets: priceMarkets(set.markets) }];
  return buckets;
}

export interface ResolvedHorizonSet {
  /** Market set restricted to the chosen horizon bucket (price markets). */
  set: AssetMarketSet;
  /** The complete, unbucketed asset set (for direction/sentiment metrics). */
  full: AssetMarketSet;
  horizonServed: string;
  available: string[];
}

/**
 * Resolve a horizon-bucketed market set for on-demand endpoints. If the
 * requested horizon is missing (or omitted) we serve the most data-rich bucket,
 * mirroring the worker's persistence logic so live and stored values agree.
 */
export async function loadHorizonSet(
  asset: string,
  horizon?: string,
): Promise<ResolvedHorizonSet | null> {
  const full = await loadAssetMarketSet(asset);
  if (full.markets.length === 0) return null;

  const buckets = horizonBuckets(full);
  const available = buckets.map((b) => b.label);
  let chosen = horizon ? buckets.find((b) => b.label === horizon) : undefined;
  if (!chosen) {
    chosen = buckets.reduce((a, b) => (b.markets.length > a.markets.length ? b : a), buckets[0]!);
  }

  return {
    set: { ...full, horizon: chosen.label, markets: chosen.markets },
    full,
    horizonServed: chosen.label,
    available,
  };
}

/** Live distribution-shift for an asset+horizon (sources history from the DB). */
export async function getDistributionShiftLive(asset: string, horizon?: string) {
  const resolved = await loadHorizonSet(asset, horizon);
  if (!resolved) return null;
  const median = computeExpectedPrice(resolved.set).medianPrice;
  const prevRow = await prisma.assetAnalytics.findUnique({
    where: { asset_horizon: { asset, horizon: resolved.horizonServed } },
    select: { distShiftVelocity: true },
  });
  const result = await computeShiftFor(asset, resolved.horizonServed, median, new Date(), prevRow?.distShiftVelocity ?? null);
  return { asset, horizon: resolved.horizonServed, available_horizons: resolved.available, ...result };
}

/** Run every engine for one asset across all populated horizons; persist rows. */
export async function runAssetAnalytics(asset: string): Promise<AssetAnalyticsBundle> {
  const cycleStart = new Date();
  const full = await loadAssetMarketSet(asset);

  // Direction/momentum-based metrics are computed on the full market set (they
  // aggregate directional + upside markets regardless of a single expiry).
  const smartMoney = computeSmartMoney(full); // asset-global; replicated per horizon
  // Smart-money lean sharpens sentiment conviction (alignment term) — only when
  // holder-backed; the depth proxy would be circular with volume.
  const smartLean = smartMoney.proxy === 'holders' ? smartMoney.smartMoneySentiment : null;
  const sentiment = computeSentiment(full, { smartLean });
  const breakout = computeBreakout(full);
  const divergences = detectDivergences(full, sentiment);
  const flowVolatility = computeVolatilityFlow(full, cycleStart.getTime()); // repricing-intensity vol

  // Real-capital input for the confidence score: total holder AUM across the
  // asset's markets + how strongly large money leans (agreement). Only when the
  // smart-money read is actually holder-backed; otherwise confidence falls back
  // to the volume-based conviction.
  const holderAum = full.markets.reduce((a, m) => a + (m.holders?.totalAumUsd ?? 0), 0);
  const holderCapital =
    smartMoney.proxy === 'holders' && smartMoney.smartMoneySentiment != null && holderAum > 0
      ? { aumUsd: holderAum, agreement: Math.abs(2 * smartMoney.smartMoneySentiment - 1) }
      : null;

  // Sentiment deltas (asset-global): read history *before* writing this cycle's
  // snapshot, then append it for the next cycle.
  const sentWindows = await computeSentimentWindowsFor(asset, sentiment.score, cycleStart);
  await prisma.sentimentSnapshot.create({
    data: { asset, score: sentiment.score, conviction: sentiment.conviction },
  });

  // Information flow is asset-global (across all the asset's markets); the
  // per-asset aggregate is replicated onto each horizon row.
  const flowInputs: RepricingInput[] = full.markets.map((m) => ({
    id: m.id,
    title: m.title,
    asset,
    probability: m.probability,
    volumeUsd: m.volumeUsd,
    // No per-snapshot volume series here, so capital weight falls back to current
    // liquidity (depth) rather than stale lifetime volume.
    liquidity: m.liquidityUsd,
    series: m.series,
  }));
  const assetFlow = computeFlow(flowInputs, cycleStart.getTime()).byAsset.find((a) => a.asset === asset);

  // Smart-money momentum/accumulation (asset-global): compare to ~24h history,
  // then append this cycle's reading.
  let smartMomentum: ReturnType<typeof computeSmartMoneyMomentum> = { momentum: null, accumulation: false };
  if (smartMoney.smartMoneySentiment != null && smartMoney.gap != null) {
    const smHistory = await prisma.smartMoneySnapshot.findMany({
      where: { asset, capturedAt: { gte: new Date(cycleStart.getTime() - 25 * 3_600_000) } },
      orderBy: { capturedAt: 'asc' },
      select: { smart: true, gap: true, capturedAt: true },
    });
    smartMomentum = computeSmartMoneyMomentum(
      smartMoney.smartMoneySentiment,
      smartMoney.gap,
      cycleStart.getTime(),
      smHistory.map((s) => ({ t: s.capturedAt.getTime(), smart: s.smart, gap: s.gap })),
    );
    await prisma.smartMoneySnapshot.create({
      data: { asset, smart: smartMoney.smartMoneySentiment, retail: smartMoney.retailSentiment ?? 0, gap: smartMoney.gap },
    });
  }

  // Volatility momentum (asset-global): 1h/4h/24h change in the flow-vol score.
  const volHistory = await prisma.volatilitySnapshot.findMany({
    where: { asset, capturedAt: { gte: new Date(cycleStart.getTime() - 25 * 3_600_000) } },
    orderBy: { capturedAt: 'asc' },
    select: { score: true, capturedAt: true },
  });
  const volMomentum = computeVolatilityMomentum(
    flowVolatility.score,
    cycleStart.getTime(),
    volHistory.map((v) => ({ t: v.capturedAt.getTime(), score: v.score })),
  );
  await prisma.volatilitySnapshot.create({ data: { asset, score: flowVolatility.score } });

  const buckets = horizonBuckets(full);

  let primary: { horizon: string; expectedPrice: ReturnType<typeof computeExpectedPrice>; uncertainty: ReturnType<typeof computeOutcomeUncertainty> } | null =
    null;

  for (const bucket of buckets) {
    const subset: AssetMarketSet = { ...full, horizon: bucket.label, markets: bucket.markets };
    const expectedPrice = computeExpectedPrice(subset);
    const uncertainty = computeOutcomeUncertainty(subset);

    const prev = await prisma.assetAnalytics.findUnique({
      where: { asset_horizon: { asset, horizon: bucket.label } },
      select: { volatilityRegime: true, distShiftVelocity: true },
    });

    // ── Trading-intelligence metrics (horizon-aware) ──
    const tailRisk = computeTailRisk(subset);
    const conviction = computeConvictionScore({
      sentiment: sentiment.score,
      momentum: sentiment.momentum,
      acceleration: sentiment.acceleration,
      conviction: sentiment.conviction,
    });
    const confidence = computeConfidenceScore({
      ciLow: expectedPrice.ciLow,
      ciHigh: expectedPrice.ciHigh,
      median: expectedPrice.medianPrice,
      conviction: sentiment.conviction,
      marketCount: bucket.markets.length,
      capital: holderCapital,
    });
    const shift = await computeShiftFor(asset, bucket.label, expectedPrice.medianPrice, cycleStart, prev?.distShiftVelocity ?? null);

    const data: Prisma.AssetAnalyticsUncheckedCreateInput = {
      asset,
      horizon: bucket.label,
      medianPrice: expectedPrice.medianPrice,
      ciLow: expectedPrice.ciLow,
      ciHigh: expectedPrice.ciHigh,
      medianMovePct: expectedPrice.medianMovePct,
      // Outcome Uncertainty (formerly structural volatility): score + components.
      volatilityScore: uncertainty.score,
      volatilityRegime: uncertainty.regime,
      ucDispersion: uncertainty.dispersion,
      ucEntropy: uncertainty.entropy,
      ucDirectionalIndecision: uncertainty.directionalIndecision,
      // Volatility-Flow (asset-global; replicated per horizon).
      volFlowScore: flowVolatility.score,
      volFlowRegime: flowVolatility.regime,
      volProbVelocity: flowVolatility.probabilityVelocity,
      volProbAcceleration: flowVolatility.probabilityAcceleration,
      volRepricingDensity: flowVolatility.repricingDensity,
      volDisagreement: flowVolatility.crossMarketDisagreement,
      volDistributionDrift: flowVolatility.distributionDrift,
      volCapitalScore: flowVolatility.capitalScore,
      volSignal: flowVolatility.signal,
      volMomentum1h: volMomentum.change1h,
      volMomentum4h: volMomentum.change4h,
      volMomentum24h: volMomentum.change24h,
      // Sentiment/breakout are asset-global; replicated onto each horizon row.
      sentimentScore: sentiment.score,
      sentimentLabel: sentiment.label,
      momentum: sentiment.momentum,
      acceleration: sentiment.acceleration,
      conviction: sentiment.conviction,
      sentimentChange1h: sentWindows.change1h,
      sentimentChange4h: sentWindows.change4h,
      sentimentChange24h: sentWindows.change24h,
      trendStrength: sentWindows.trendStrength,
      confidenceScore: confidence.score,
      beliefFlow: assetFlow?.netBeliefFlow ?? null,
      informationVelocity: assetFlow?.informationVelocity ?? null,
      breakoutProbability: breakout.breakoutProbability,
      tailRiskScore: tailRisk.tailRiskScore,
      convictionScore: conviction.score,
      convictionLabel: conviction.label,
      distShiftPct: shift.shiftPct,
      distShiftVelocity: shift.velocity,
      distShiftSignal: shift.signal,
      smartMoneySentiment: smartMoney.smartMoneySentiment,
      retailSentiment: smartMoney.retailSentiment,
      smartMoneyGap: smartMoney.gap,
      smartMoneyMomentum: smartMomentum.momentum,
      smartMoneyAccumulation: smartMomentum.accumulation,
      distribution: (expectedPrice.distribution as unknown as Prisma.InputJsonValue) ?? Prisma.JsonNull,
      marketCount: bucket.markets.length,
      computedAt: new Date(),
    };

    await prisma.assetAnalytics.upsert({
      where: { asset_horizon: { asset, horizon: bucket.label } },
      create: data,
      update: data,
    });

    // Append an immutable median snapshot for the shift engine + charts.
    if (expectedPrice.medianPrice != null) {
      await prisma.expectedPriceSnapshot.create({
        data: { asset, horizon: bucket.label, medianPrice: expectedPrice.medianPrice, spot: full.spot },
      });
    }

    // Durable distribution snapshot — the proprietary historical record that
    // powers backtesting and distribution-evolution analytics (retained long-term).
    if (expectedPrice.distribution) {
      await prisma.distributionSnapshot.create({
        data: {
          asset,
          horizon: bucket.label,
          median: expectedPrice.medianPrice,
          spot: full.spot,
          distribution: expectedPrice.distribution as unknown as Prisma.InputJsonValue,
        },
      });
    }

    if (prev && prev.volatilityRegime !== uncertainty.regime) {
      await publishEvent(RealtimeEvents.VolatilityChanged, {
        asset,
        horizon: bucket.label,
        from: prev.volatilityRegime,
        to: uncertainty.regime,
        volatilityScore: uncertainty.score,
      });
    }

    if (shift.signal !== 'NEUTRAL') {
      await publishEvent(RealtimeEvents.DistributionShifted, {
        asset,
        horizon: bucket.label,
        signal: shift.signal,
        shiftPct: shift.shiftPct,
        velocity: shift.velocity,
      });
    }

    // Primary = the horizon with the most markets (drives signals + default view).
    if (!primary || bucket.markets.length > (buckets.find((b) => b.label === primary!.horizon)?.markets.length ?? 0)) {
      primary = { horizon: bucket.label, expectedPrice, uncertainty };
    }
  }

  // Drop horizon rows that were not refreshed this cycle (expiry buckets shift
  // over time), so stale horizons don't linger in query results.
  await prisma.assetAnalytics.deleteMany({
    where: { asset, computedAt: { lt: cycleStart } },
  });

  return {
    asset,
    horizon: primary?.horizon ?? 'all',
    expectedPrice: primary?.expectedPrice ?? computeExpectedPrice(full),
    outcomeUncertainty: primary?.uncertainty ?? computeOutcomeUncertainty(full),
    flowVolatility,
    sentiment,
    breakout,
    divergences,
  };
}

/**
 * Compute the distribution-shift metrics for one asset+horizon by comparing the
 * current expected price to the snapshot nearest ~24h ago. Pure math lives in
 * the engine; this wrapper only sources the historical value from the DB.
 */
async function computeShiftFor(
  asset: string,
  horizon: string,
  medianNow: number | null,
  cycleStart: Date,
  priorVelocity: number | null,
) {
  const dayAgo = new Date(cycleStart.getTime() - 24 * 3_600_000);
  const past = await prisma.expectedPriceSnapshot.findFirst({
    where: { asset, horizon, capturedAt: { lte: dayAgo } },
    orderBy: { capturedAt: 'desc' },
    select: { medianPrice: true, capturedAt: true },
  });
  return computeDistributionShift({
    medianNow,
    tNow: cycleStart.getTime(),
    medianPast: past?.medianPrice ?? null,
    tPast: past?.capturedAt.getTime() ?? null,
    priorVelocity,
  });
}

/**
 * Compute the 1h/4h/24h sentiment deltas + trend strength for one asset by
 * comparing the current score to its recent snapshot history. Pure math lives in
 * the engine; this wrapper only sources the history from the DB.
 */
async function computeSentimentWindowsFor(asset: string, scoreNow: number, cycleStart: Date) {
  const since = new Date(cycleStart.getTime() - 25 * 3_600_000);
  const snaps = await prisma.sentimentSnapshot.findMany({
    where: { asset, capturedAt: { gte: since } },
    orderBy: { capturedAt: 'asc' },
    select: { score: true, capturedAt: true },
  });
  return computeSentimentWindows(
    scoreNow,
    cycleStart.getTime(),
    snaps.map((s) => ({ t: s.capturedAt.getTime(), score: s.score })),
  );
}

/**
 * Compute the cross-market regime and emit `regime.changed` when the label flips
 * vs the last cycle (state kept in Redis). Call after narratives are refreshed.
 */
export async function publishRegimeIfChanged() {
  const [sentRows, narrs] = await Promise.all([
    prisma.assetAnalytics.findMany({
      where: { sentimentScore: { not: null } },
      distinct: ['asset'],
      orderBy: [{ asset: 'asc' }, { marketCount: 'desc' }],
      select: { asset: true, sentimentScore: true },
    }),
    prisma.narrative.findMany({ select: { key: true, aggregateProbability: true } }),
  ]);
  const regime = computeRegime({
    assetSentiments: sentRows.map((r) => ({ asset: r.asset, score: r.sentimentScore ?? 0 })),
    narratives: narrs.map((n) => ({ key: n.key, aggregateProbability: n.aggregateProbability })),
  });

  let prev: string | null = null;
  try {
    prev = await redis.get('state:regime');
  } catch {
    /* ignore */
  }
  if (prev !== regime.regime) {
    await publishEvent(RealtimeEvents.RegimeChanged, {
      regime: regime.regime,
      riskOnScore: regime.riskOnScore,
      riskOffScore: regime.riskOffScore,
      from: prev,
    });
    try {
      await redis.set('state:regime', regime.regime);
    } catch {
      /* ignore */
    }
  }
  return regime;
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
  // Bound the snapshot history (used only for ~24h shift/windows + recent charts).
  const cutoff = new Date(Date.now() - 7 * 24 * 3_600_000);
  await prisma.expectedPriceSnapshot.deleteMany({ where: { capturedAt: { lt: cutoff } } });
  await prisma.sentimentSnapshot.deleteMany({ where: { capturedAt: { lt: cutoff } } });
  await prisma.smartMoneySnapshot.deleteMany({ where: { capturedAt: { lt: cutoff } } });
  await prisma.volatilitySnapshot.deleteMany({ where: { capturedAt: { lt: cutoff } } });

  await invalidate('cache:asset:');
  await invalidate('cache:volatility:');
  logger.info({ assets: assets.length }, 'analytics cycle complete');
  return bundles;
}
