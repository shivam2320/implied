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
 * NOTE: it consumes degraded inputs (synthetic book, realized-vol instead of
 * Deribit IV, proxied favorite-longshot history) — see `liveFeed.ts`.
 */
import { prisma } from '../../lib/prisma.js';
import { redis } from '../../lib/redis.js';
import { logger } from '../../lib/logger.js';
import { runAsset, updateDebias } from '../../analytics/sentimentCore/pipeline.js';
import { emptyState, type SentimentCoreState } from '../../analytics/sentimentCore/persistence.js';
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
import { captureModelFits, captureLevelEvals } from './modelHealth.service.js';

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
  expiresAt: true,
  lastIngestedAt: true,
  resolvedOutcome: true,
} as const;

const outKey = (asset: string) => `sentcore:out:${asset}`;

export interface SentimentCoreSnapshot {
  asset: string;
  headline: SentimentCoreOutput | null;
  buckets: SentimentCoreOutput[];
  volatility: VolatilityOutput[]; // per-bucket volatility (Flow + Uncertainty)
  levels: LevelsOutput[]; // per-bucket support/resistance
  spot: number | null; // spot anchor for the implied-distribution curve (x-axis + markers)
  legacy_flow: number | null; // classic engine's Flow score, for parallel comparison (temporary)
  ts: string;
  source: 'live-degraded';
}

/** Classic-engine Flow score (0-100) for an asset — for the migration comparison. */
async function legacyFlow(asset: string): Promise<number | null> {
  const row = await prisma.assetAnalytics.findFirst({
    where: { asset, volFlowScore: { not: null } },
    orderBy: { marketCount: 'desc' },
    select: { volFlowScore: true },
  });
  return row?.volFlowScore ?? null;
}

async function loadState(): Promise<SentimentCoreState> {
  try {
    const raw = await redis.get(STATE_KEY);
    return raw ? (JSON.parse(raw) as SentimentCoreState) : emptyState();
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
    prisma.market.findMany({
      where: { resolvedOutcome: { not: null } },
      orderBy: { resolvedAt: 'desc' },
      take: RESOLVED_HISTORY_LIMIT,
      select: MARKET_SELECT,
    }),
  ]);

  // Spot + trailing ticks per asset.
  const since = new Date(nowMs - REALIZED_VOL_DAYS * 86_400_000);
  const ticks = await prisma.priceTick.findMany({
    where: { asset: { in: assets }, at: { gte: since } },
    orderBy: { at: 'asc' },
    select: { asset: true, price: true, at: true },
  });
  const ticksByAsset = new Map<string, Array<{ at: Date; price: number }>>();
  const spotByAsset = new Map<string, number>();
  for (const t of ticks) {
    const arr = ticksByAsset.get(t.asset) ?? [];
    arr.push({ at: t.at, price: t.price });
    ticksByAsset.set(t.asset, arr);
    spotByAsset.set(t.asset, t.price); // ascending → last wins = latest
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
        volatility: res.volatility,
        levels: res.levels,
        spot: res.spot,
        legacy_flow: await legacyFlow(asset),
        ts: new Date(nowMs).toISOString(),
        source: 'live-degraded',
      };
      await redis.set(outKey(asset), JSON.stringify(snapshot), 'EX', OUT_TTL_SEC);
      // Durably capture each fit + declared levels for the live monitor (non-fatal).
      try { await captureModelFits(snapshot, nowMs); await captureLevelEvals(snapshot, nowMs); } catch (err) { logger.warn({ err, asset }, 'model-health capture failed'); }
      processed += 1;
    } catch (err) {
      logger.error({ err, asset }, 'sentiment-core: asset cycle failed');
    }
  }

  await saveState(state);
  logger.info({ assets: processed }, 'sentiment-core cycle complete');
  return { assets: processed };
}

/** Read the latest cached outputs; compute a read-only snapshot on a cache miss. */
export async function getSentimentCore(asset: string): Promise<SentimentCoreSnapshot | null> {
  try {
    const cached = await redis.get(outKey(asset));
    if (cached) return JSON.parse(cached) as SentimentCoreSnapshot;
  } catch (err) {
    logger.warn({ err, asset }, 'sentiment-core: cache read failed, computing live');
  }
  return computeReadOnly(asset);
}

/** One-shot snapshot with empty state (no momentum history, not persisted). */
async function computeReadOnly(asset: string): Promise<SentimentCoreSnapshot | null> {
  const nowMs = Date.now();
  const [rows, latestTick, ticks] = await Promise.all([
    prisma.market.findMany({ where: { asset, status: 'OPEN' }, select: MARKET_SELECT }),
    prisma.priceTick.findFirst({ where: { asset }, orderBy: { at: 'desc' }, select: { price: true } }),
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
  return { asset, headline: res.headline, buckets: res.outputs, volatility: res.volatility, levels: res.levels, spot: res.spot, legacy_flow: await legacyFlow(asset), ts: new Date(nowMs).toISOString(), source: 'live-degraded' };
}
