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
 * forward-vol surface. Debiasing uses Sozu's immutable lookup table.
 */
import { prisma } from '../../lib/prisma.js';
import { redis } from '../../lib/redis.js';
import { logger } from '../../lib/logger.js';
import { runAsset } from '../../analytics/sentimentCore/pipeline.js';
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
  type MarketRow,
} from '../../analytics/sentimentCore/liveFeed.js';
import { debias } from '../../analytics/sentimentCore/debias.js';
import { captureModelFits, captureLevelEvals } from './modelHealth.service.js';
import { persistImpliedDistributions } from './impliedDistribution.service.js';
import { publishEvent } from '../../realtime/eventBus.js';
import { RealtimeEvents } from '../../types/domain.js';
import { IMPLIED_MODEL_VERSION } from '../../analytics/sentimentCore/config.js';
import { isFreshObservation } from './freshness.js';
import { config } from '../../config/index.js';

const STATE_KEY = 'sentcore:state';
const OUT_TTL_SEC = 600;
const REALIZED_VOL_DAYS = 30;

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
 * Run one full cycle: advance every tracked asset's fit + momentum and cache
 * outputs. Never throws into the caller — logs and
 * continues per asset so one bad asset can't stall the worker.
 */
export async function runSentimentCoreCycle(): Promise<{ assets: number }> {
  const nowMs = Date.now();
  const assetsRows = await prisma.market.findMany({
    where: { asset: config.researchOnly ? 'BTC' : { not: null }, status: 'OPEN' },
    distinct: ['asset'],
    select: { asset: true },
  });
  const assets = assetsRows.map((r) => r.asset!).filter(Boolean);
  if (assets.length === 0) return { assets: 0 };

  const openRows = await prisma.market.findMany({
    where: { asset: { in: assets }, status: 'OPEN' },
    select: { ...MARKET_SELECT, asset: true },
  });

  // Spot + trailing ticks per asset.
  const since = new Date(nowMs - REALIZED_VOL_DAYS * 86_400_000);
  const ticks = await prisma.priceTick.findMany({
    where: { asset: { in: assets }, at: { gte: since, lte: new Date(nowMs) } },
    orderBy: { at: config.researchOnly ? 'desc' : 'asc' },
    ...(config.researchOnly ? { take: 1 } : {}),
    select: { asset: true, price: true, source: true, at: true },
  });
  const ticksByAsset = new Map<string, Array<{ at: Date; price: number }>>();
  const spotByAsset = new Map<string, number>();
  const latestSpotByAsset = new Map<string, { source: string; observedAt: Date; price: number }>();
  for (const t of ticks) {
    const arr = ticksByAsset.get(t.asset) ?? [];
    arr.push({ at: t.at, price: t.price });
    ticksByAsset.set(t.asset, arr);
    if (Number.isFinite(t.price) && t.price > 0 && isFreshObservation(t.at, nowMs)) {
      spotByAsset.set(t.asset, t.price); // ascending → last fresh tick wins
      latestSpotByAsset.set(t.asset, { source: t.source, observedAt: t.at, price: t.price });
    }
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
  if (config.researchOnly) state = { ...state, assets: state.assets.BTC ? { BTC: state.assets.BTC } : {} };

  const { spotReader, volReader, realizedVolReader } = buildReaders(spotByAsset, ticksByAsset);
  if (config.researchOnly) {
    // Same sum of squared adjacent log returns as realizedVolFromTicks, computed
    // in Postgres instead of transferring/sorting a month of ticks every cycle.
    const volatility = await realizedVolFromStoredTicks('BTC', new Date(nowMs));
    realizedVolReader.realizedVol = () => volatility;
  }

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
      };
      // The fitted distribution is the canonical durable measurement. Cache and
      // downstream interpretation are allowed only after this write succeeds.
      await persistImpliedDistributions(snapshot, nowMs);
      await redis.set(outKey(asset), JSON.stringify(snapshot), 'EX', OUT_TTL_SEC);
      // Durably capture each fit + declared levels for the live monitor (non-fatal).
      if (!config.researchOnly) {
        try { await captureModelFits(snapshot, nowMs); await captureLevelEvals(snapshot, nowMs); } catch (err) { logger.warn({ err, asset }, 'model-health capture failed'); }
      }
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

export async function realizedVolFromStoredTicks(asset: string, asOf: Date): Promise<number | null> {
  const since = new Date(asOf.getTime() - REALIZED_VOL_DAYS * 86_400_000);
  const [rv] = await prisma.$queryRaw<{ volatility: number | null }[]>`
    WITH prices AS (
      SELECT "at", "price", lag("price") OVER (ORDER BY "at") AS previous
      FROM "PriceTick" WHERE "asset" = ${asset} AND "price" > 0
        AND "at" >= ${since} AND "at" <= ${asOf}
    )
    SELECT CASE WHEN count(*) >= 3 AND max("at") > min("at")
      THEN sqrt(sum(power(ln("price" / previous), 2)) /
        (extract(epoch FROM max("at") - min("at")) / 31557600.0))
      ELSE NULL END::double precision AS volatility FROM prices`;
  return rv?.volatility ?? null;
}

export async function getDebiasHealth(): Promise<unknown> {
  const probes = [0.5, 2, 4, 9, 18, 36, 96, 336, 2160];
  return {
    model: 'calibrated:polymarket:crypto',
    methodology: 'Sozu beta-only log-odds lookup; alpha fixed at zero; tenor bins are half-open',
    cells: probes.map((tauHours) => ({ tauHours, ...debias({ platform: 'polymarket', category: 'crypto', pMarket: 0.75, tauHours }) })),
    recommendation: null,
  };
}

/** Read the latest cached outputs; compute a read-only snapshot on a cache miss. */
export async function getSentimentCore(asset: string, seriesId?: string): Promise<SentimentCoreSnapshot | null> {
  try {
    const cached = await redis.get(outKey(asset));
    if (cached) {
      const snapshot = JSON.parse(cached) as SentimentCoreSnapshot;
      const nowMs = Date.now();
      if (isFreshObservation(snapshot.ts, nowMs) && isFreshObservation(snapshot.spot_provenance?.observed_at, nowMs)) return selectSeries(snapshot, seriesId);
    }
  } catch (err) {
    logger.warn({ err, asset }, 'sentiment-core: cache read failed, computing live');
  }
  // Request bursts must never trigger fitting on the small API instance.
  if (config.researchOnly) return null;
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
    prisma.priceTick.findFirst({ where: { asset, at: { lte: new Date(nowMs) } }, orderBy: { at: 'desc' }, select: { price: true, source: true, at: true } }),
    prisma.priceTick.findMany({
      where: { asset, at: { gte: new Date(nowMs - REALIZED_VOL_DAYS * 86_400_000), lte: new Date(nowMs) } },
      orderBy: { at: 'asc' },
      select: { at: true, price: true },
    }),
  ]);
  const spot = latestTick?.price;
  if (spot == null || !Number.isFinite(spot) || spot <= 0 || !isFreshObservation(latestTick?.at, nowMs)) return null;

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
