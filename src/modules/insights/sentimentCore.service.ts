/**
 * Live sentiment-core service — runs the distribution-fitted pipeline over the
 * data we actually ingest, persists its state in Redis, and serves the latest
 * per-asset outputs.
 *
 * The worker calls `runSentimentCoreCycle()` each analytics cycle (advancing the
 * momentum/fit state and caching outputs); the API reads the cached outputs, or
 * computes a read-only snapshot on a cache miss. This runs alongside — not in place
 * of — the existing sentiment engine, so it can be evaluated before any cutover.
 *
 * NOTE: it consumes live CLOB books, with realized-vol instead of an external
 * forward-vol surface and proxied favorite-longshot history — see `liveFeed.ts`.
 */
import { prisma } from '../../lib/prisma.js';
import { Prisma } from '@prisma/client';
import { redis } from '../../lib/redis.js';
import { logger } from '../../lib/logger.js';
import { runAsset, updateDebias } from '../../analytics/sentimentCore/pipeline.js';
import {
  emptyState,
  normalizeSentimentCoreState,
  type SentimentCoreState,
} from '../../analytics/sentimentCore/persistence.js';
import type { SpotReader, VolReader, RealizedVolReader } from '../../analytics/sentimentCore/sources.js';
import type { SentimentCoreOutput } from '../../analytics/sentimentCore/score.js';
import type { VolatilityOutput } from '../../analytics/sentimentCore/volatility.js';
import type { LevelsOutput } from '../../analytics/sentimentCore/levels.js';
import {
  marketRowsToRaw,
  realizedVolFromTicks,
  yieldSamplesFromRows,
  resolvedSamplesFromRows,
  type MarketRow,
} from '../../analytics/sentimentCore/liveFeed.js';
import { calibrateDebiasWithReport, rollingFlbValidation } from '../../analytics/sentimentCore/debias.js';
import { captureModelFits, captureLevelEvals } from './modelHealth.service.js';
import { persistImpliedDistributions } from './impliedDistribution.service.js';
import { publishEvent } from '../../realtime/eventBus.js';
import { RealtimeEvents } from '../../types/domain.js';
import { IMPLIED_MODEL_VERSION } from '../../analytics/sentimentCore/config.js';

const STATE_KEY = 'sentcore:state';
const OUT_TTL_SEC = 600;
const REALIZED_VOL_DAYS = 30;
const RESOLVED_HISTORY_LIMIT = 5000;

const MARKET_SELECT = {
  id: true,
  title: true,
  description: true,
  marketType: true,
  rawProbability: true,
  volumeUsd: true,
  liquidityUsd: true,
  bestBid: true,
  bestAsk: true,
  depthWithin1cUsd: true,
  bookUpdatedAt: true,
  observationStartedAt: true,
  referencePrice: true,
  referenceSource: true,
  referenceWindowSeconds: true,
  referenceObservedAt: true,
  barrierState: true,
  barrierCheckedThrough: true,
  barrierExtremePrice: true,
  barrierHitAt: true,
  expiresAt: true,
  lastIngestedAt: true,
  resolvedOutcome: true,
  createdAt: true,
} as const;

const outKey = (asset: string) => `sentcore:out:${asset}`;

export interface SentimentCoreSnapshot {
  asset: string;
  headline: SentimentCoreOutput | null;
  buckets: SentimentCoreOutput[];
  series: SentimentCoreOutput[]; // every exact-settlement fit, including thin-series diagnostics
  volatility: VolatilityOutput[]; // per-bucket volatility (Flow + Uncertainty)
  levels: LevelsOutput[]; // per-bucket support/resistance
  series_levels: LevelsOutput[]; // one per exact settlement
  spot: number | null; // spot anchor for the implied-distribution curve (x-axis + markers)
  spot_provenance?: { source: string; observed_at: string; price: number } | null;
  ts: string;
  source: 'live-clob-realized-vol';
  debias_calibration?: SentimentCoreState['debiasMeta'];
}

async function loadResolvedCalibrationRows(limit = RESOLVED_HISTORY_LIMIT): Promise<MarketRow[]> {
  return prisma.$queryRaw<MarketRow[]>(Prisma.sql`
    SELECT m."id", m."title", m."description", m."marketType", m."rawProbability",
      m."volumeUsd", m."liquidityUsd", m."bestBid", m."bestAsk", m."depthWithin1cUsd",
      m."bookUpdatedAt", m."observationStartedAt", m."referencePrice", m."referenceSource",
      m."referenceWindowSeconds", m."referenceObservedAt", m."barrierState", m."barrierCheckedThrough",
      m."barrierExtremePrice", m."barrierHitAt", m."expiresAt", m."lastIngestedAt",
      m."resolvedOutcome", m."createdAt", s."probability" AS "calibrationProbability",
      s."capturedAt" AS "calibrationCapturedAt",
      COALESCE(m."resolvedAt", m."expiresAt") - INTERVAL '24 hours' AS "calibrationTargetAt"
    FROM "Market" m
    JOIN LATERAL (
      SELECT ms."probability", ms."capturedAt"
      FROM "MarketSnapshot" ms
      WHERE ms."marketId" = m."id"
        AND ms."capturedAt" <= COALESCE(m."resolvedAt", m."expiresAt") - INTERVAL '24 hours'
      ORDER BY ms."capturedAt" DESC
      LIMIT 1
    ) s ON TRUE
    WHERE m."resolvedOutcome" IS NOT NULL
      AND COALESCE(m."resolvedAt", m."expiresAt") IS NOT NULL
    ORDER BY COALESCE(m."resolvedAt", m."expiresAt") DESC
    LIMIT ${limit}
  `);
}

async function loadState(): Promise<SentimentCoreState> {
  try {
    const raw = await redis.get(STATE_KEY);
    return raw ? normalizeSentimentCoreState(JSON.parse(raw)) : emptyState();
  } catch (err) {
    logger.warn({ err }, 'sentiment-core: failed to load state, cold-starting');
    return emptyState();
  }
}

async function saveState(state: SentimentCoreState): Promise<void> {
  await redis.set(STATE_KEY, JSON.stringify(state));
}

/** Readers backed by an in-memory spot map + trailing tick series (per cycle). */
function buildReaders(
  spotByAsset: Map<string, number>,
  ticksByAsset: Map<string, Array<{ at: Date; price: number }>>,
): { spotReader: SpotReader; volReader: VolReader; realizedVolReader: RealizedVolReader } {
  return {
    spotReader: { spotAt: (asset) => spotByAsset.get(asset) ?? null },
    // Deribit IV not wired yet → always null so the realized-vol fallback is used.
    volReader: { atmIv: () => null },
    realizedVolReader: {
      realizedVol: (asset, atMs) => realizedVolFromTicks(ticksByAsset.get(asset) ?? [], atMs, REALIZED_VOL_DAYS),
    },
  };
}

/**
 * Run one full cycle: refresh debias models, then advance every tracked asset's
 * fit + momentum and cache outputs. Never throws into the caller — logs and
 * continues per asset so one bad asset can't stall the worker.
 */
export async function runSentimentCoreCycle(): Promise<{ assets: number }> {
  const nowMs = Date.now();
  const assetsRows = await prisma.market.findMany({
    where: { asset: { not: null }, status: 'OPEN' },
    distinct: ['asset'],
    select: { asset: true },
  });
  const assets = assetsRows.map((r) => r.asset!).filter(Boolean);
  if (assets.length === 0) return { assets: 0 };

  // Open markets (for fits + yield curve) and resolved markets (for the FLB map).
  const [openRows, resolvedRows] = await Promise.all([
    prisma.market.findMany({ where: { asset: { in: assets }, status: 'OPEN' }, select: { ...MARKET_SELECT, asset: true } }),
    loadResolvedCalibrationRows(),
  ]);

  // Spot + trailing ticks per asset.
  const since = new Date(nowMs - REALIZED_VOL_DAYS * 86_400_000);
  const ticks = await prisma.priceTick.findMany({
    where: { asset: { in: assets }, at: { gte: since } },
    orderBy: { at: 'asc' },
    select: { asset: true, price: true, source: true, at: true },
  });
  const ticksByAsset = new Map<string, Array<{ at: Date; price: number }>>();
  const spotByAsset = new Map<string, number>();
  const latestSpotByAsset = new Map<string, { source: string; observedAt: Date; price: number }>();
  for (const t of ticks) {
    const arr = ticksByAsset.get(t.asset) ?? [];
    arr.push({ at: t.at, price: t.price });
    ticksByAsset.set(t.asset, arr);
    spotByAsset.set(t.asset, t.price); // ascending → last wins = latest
    latestSpotByAsset.set(t.asset, { source: t.source, observedAt: t.at, price: t.price });
  }

  const openByAsset = new Map<string, MarketRow[]>();
  for (const r of openRows) {
    const asset = (r as { asset: string | null }).asset;
    if (!asset) continue;
    const arr = openByAsset.get(asset) ?? [];
    arr.push(r as MarketRow);
    openByAsset.set(asset, arr);
  }

  let state = await loadState();
  // One calibration for the single log-odds debias: β1 from near-certainty open
  // markets, α/β0 from resolved history.
  state = updateDebias(
    state,
    yieldSamplesFromRows(openRows as MarketRow[], nowMs),
    resolvedSamplesFromRows(resolvedRows as MarketRow[]),
  );

  const { spotReader, volReader, realizedVolReader } = buildReaders(spotByAsset, ticksByAsset);

  let processed = 0;
  for (const asset of assets) {
    try {
      const spot = spotByAsset.get(asset);
      if (spot == null) continue;
      const rawMarkets = marketRowsToRaw(openByAsset.get(asset) ?? [], spot, nowMs);
      const res = runAsset({ asset, rawMarkets, nowMs, spotReader, volReader, realizedVolReader, state });
      state = res.state;
      const snapshot: SentimentCoreSnapshot = {
        asset,
        headline: res.headline,
        buckets: res.outputs,
        series: res.seriesOutputs,
        volatility: res.volatility,
        levels: res.levels,
        series_levels: res.seriesLevels,
        spot: res.spot,
        spot_provenance: latestSpotByAsset.has(asset) ? {
          source: latestSpotByAsset.get(asset)!.source,
          observed_at: latestSpotByAsset.get(asset)!.observedAt.toISOString(),
          price: latestSpotByAsset.get(asset)!.price,
        } : null,
        ts: new Date(nowMs).toISOString(),
        source: 'live-clob-realized-vol',
        debias_calibration: state.debiasMeta,
      };
      // The fitted distribution is the canonical durable measurement. Cache and
      // downstream interpretation are allowed only after this write succeeds.
      await persistImpliedDistributions(snapshot, nowMs);
      await redis.set(outKey(asset), JSON.stringify(snapshot), 'EX', OUT_TTL_SEC);
      // Durably capture each fit + declared levels for the live monitor (non-fatal).
      try { await captureModelFits(snapshot, nowMs); await captureLevelEvals(snapshot, nowMs); } catch (err) { logger.warn({ err, asset }, 'model-health capture failed'); }
      // Realtime is an invalidation hint, never a parallel metric payload. Emit
      // only after the canonical durable fit and cache are both available.
      await publishEvent(RealtimeEvents.MeasurementsUpdated, {
        asset,
        observedAt: snapshot.ts,
        modelVersion: IMPLIED_MODEL_VERSION,
        seriesIds: snapshot.series.map((series) => series.series_id).filter((id): id is string => id != null),
        reason: 'canonical_cycle_completed',
      });
      processed += 1;
    } catch (err) {
      logger.error({ err, asset }, 'sentiment-core: asset cycle failed');
    }
  }

  await saveState(state);
  logger.info({ assets: processed }, 'sentiment-core cycle complete');
  return { assets: processed };
}

export async function getDebiasHealth(): Promise<unknown> {
  const nowMs = Date.now();
  const [resolvedRows, openRows] = await Promise.all([
    loadResolvedCalibrationRows(),
    prisma.market.findMany({ where: { status: 'OPEN' }, select: MARKET_SELECT }),
  ]);
  const resolved = resolvedSamplesFromRows(resolvedRows);
  const near = yieldSamplesFromRows(openRows as MarketRow[], nowMs);
  const report = calibrateDebiasWithReport(near, resolved);
  return {
    ...report,
    methodology: 'fixed snapshot at-or-before 24h pre-resolution; expanding-window validation; no terminal quote substitution',
    out_of_sample: rollingFlbValidation(resolved),
    recommendation: null,
  };
}

/** Read the latest cached outputs; compute a read-only snapshot on a cache miss. */
export async function getSentimentCore(asset: string, seriesId?: string): Promise<SentimentCoreSnapshot | null> {
  try {
    const cached = await redis.get(outKey(asset));
    if (cached) return selectSeries(JSON.parse(cached) as SentimentCoreSnapshot, seriesId);
  } catch (err) {
    logger.warn({ err, asset }, 'sentiment-core: cache read failed, computing live');
  }
  return selectSeries(await computeReadOnly(asset), seriesId);
}

function selectSeries(snapshot: SentimentCoreSnapshot | null, seriesId?: string): SentimentCoreSnapshot | null {
  if (!snapshot || !seriesId) return snapshot;
  const selected = snapshot.series.find((row) => row.series_id === seriesId);
  if (!selected) return { ...snapshot, headline: null, buckets: [], levels: [], series_levels: [] };
  const selectedLevels = (snapshot.series_levels ?? snapshot.levels).filter((row) => row.series_id === seriesId || row.expiry_date === selected.expires_at);
  return { ...snapshot, headline: selected, buckets: [selected], series: [selected], levels: selectedLevels, series_levels: selectedLevels };
}

/** One-shot snapshot with empty state (no momentum history, not persisted). */
async function computeReadOnly(asset: string): Promise<SentimentCoreSnapshot | null> {
  const nowMs = Date.now();
  const [rows, latestTick, ticks] = await Promise.all([
    prisma.market.findMany({ where: { asset, status: 'OPEN' }, select: MARKET_SELECT }),
    prisma.priceTick.findFirst({ where: { asset }, orderBy: { at: 'desc' }, select: { price: true, source: true, at: true } }),
    prisma.priceTick.findMany({
      where: { asset, at: { gte: new Date(nowMs - REALIZED_VOL_DAYS * 86_400_000) } },
      orderBy: { at: 'asc' },
      select: { at: true, price: true },
    }),
  ]);
  const spot = latestTick?.price;
  if (spot == null) return null;

  const spotByAsset = new Map([[asset, spot]]);
  const ticksByAsset = new Map([[asset, ticks]]);
  const { spotReader, volReader, realizedVolReader } = buildReaders(spotByAsset, ticksByAsset);
  const rawMarkets = marketRowsToRaw(rows as MarketRow[], spot, nowMs);
  const res = runAsset({ asset, rawMarkets, nowMs, spotReader, volReader, realizedVolReader, state: emptyState() });
  return {
    asset, headline: res.headline, buckets: res.outputs, series: res.seriesOutputs,
    volatility: res.volatility, levels: res.levels, series_levels: res.seriesLevels,
    spot: res.spot,
    spot_provenance: latestTick ? { source: latestTick.source, observed_at: latestTick.at.toISOString(), price: latestTick.price } : null,
    ts: new Date(nowMs).toISOString(), source: 'live-clob-realized-vol',
  };
}
