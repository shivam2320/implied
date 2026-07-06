import type { Prisma, SignalType } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { invalidate } from '../lib/cache.js';
import { publishEvent } from '../realtime/eventBus.js';
import { RealtimeEvents } from '../types/domain.js';
import type { AssetAnalyticsBundle } from '../analytics/analytics.service.js';
import type { NarrativeResult } from '../analytics/narrative.engine.js';
import { computeRegime } from '../analytics/regime.engine.js';

/**
 * Signal Generator
 * ────────────────
 * Turns analytics bundles + narratives into persisted, de-duplicated trading
 * signals and broadcasts `signal.created` for genuinely new ones.
 *
 * De-duplication: each signal has a stable `dedupeKey` that includes a coarse
 * time bucket, so a persistent condition refreshes one row rather than spamming
 * a new signal every analytics cycle.
 */

const SIGNAL_TTL_MS = 6 * 3_600_000;
const DEDUPE_BUCKET_MS = 6 * 3_600_000;

// Thresholds gating signal emission.
const MIN_DIVERGENCE_CONFIDENCE = 0.5;
const BREAKOUT_PROB_THRESHOLD = 0.5;
const BREAKOUT_MOMENTUM_THRESHOLD = 0.0008; // prob/hour
const NARRATIVE_MOMENTUM_THRESHOLD = 0.03;

interface SignalDraft {
  type: SignalType;
  asset: string | null;
  assets: string[];
  confidence: number;
  strength: number;
  reason: string;
  evidence: Record<string, unknown>;
}

function bucket(now: number): number {
  return Math.floor(now / DEDUPE_BUCKET_MS);
}

export interface SignalGenStats {
  created: number;
  refreshed: number;
}

export async function generateSignals(
  bundles: AssetAnalyticsBundle[],
  narratives: NarrativeResult[],
): Promise<SignalGenStats> {
  const now = Date.now();
  const drafts: SignalDraft[] = [];

  // Market regime at fire time — stamped on each outcome for regime-conditioned
  // performance analysis later.
  const regimeState = computeRegime({
    assetSentiments: bundles.map((b) => ({ asset: b.asset, score: b.sentiment.score })),
    narratives: narratives.map((n) => ({ key: n.key, aggregateProbability: n.aggregateProbability })),
  }).state;

  // ── Divergence signals ─────────────────────────────────────────────────────
  for (const b of bundles) {
    const vol = b.flowVolatility;
    const volExpanding = vol.signal === 'EXPANSION';
    for (const d of b.divergences) {
      if (d.confidence < MIN_DIVERGENCE_CONFIDENCE) continue;
      // Volatility-Flow integration: a divergence riding a volatility expansion
      // is higher-conviction — traders are actively repricing in its direction.
      const boost = volExpanding ? 0.1 : 0;
      drafts.push({
        type: d.type,
        asset: d.asset,
        assets: [d.asset],
        confidence: round3(Math.min(1, d.confidence + boost)),
        strength: round3(Math.min(1, d.strength + boost)),
        reason: volExpanding ? `${d.reason} — amid a volatility expansion (score ${vol.score})` : d.reason,
        evidence: { ...d.evidence, volExpansion: volExpanding ? 1 : 0, volScore: vol.score },
      });
    }

    // ── Volatility expansion / compression (Pillar 10 — repricing-native) ──
    if (vol.signal !== 'STABLE' && vol.nearSpotMarketCount > 0) {
      const expanding = vol.signal === 'EXPANSION';
      drafts.push({
        type: expanding ? 'VOLATILITY_EXPANSION' : 'VOLATILITY_COMPRESSION',
        asset: b.asset,
        assets: [b.asset],
        confidence: round3(Math.min(1, Math.max(0, vol.score / 100))),
        strength: round3(Math.min(1, Math.max(0, vol.score / 100))),
        reason: expanding
          ? `${b.asset} traders are rapidly repricing near-spot outcomes — volatility expanding (score ${vol.score}, velocity ${vol.probabilityVelocity})`
          : `${b.asset} repricing is cooling — volatility compressing (score ${vol.score})`,
        evidence: {
          volScore: vol.score,
          regime: vol.regime,
          probabilityVelocity: vol.probabilityVelocity,
          repricingDensity: vol.repricingDensity,
        },
      });
    }

    // ── Breakout momentum ──
    if (
      b.breakout.breakoutProbability >= BREAKOUT_PROB_THRESHOLD &&
      b.sentiment.momentum >= BREAKOUT_MOMENTUM_THRESHOLD
    ) {
      drafts.push({
        type: 'BREAKOUT_MOMENTUM',
        asset: b.asset,
        assets: [b.asset],
        confidence: round3(Math.min(1, b.breakout.breakoutProbability * (0.7 + b.sentiment.conviction * 0.3))),
        strength: b.breakout.breakoutProbability,
        reason: `${b.asset} breakout odds elevated at ${(b.breakout.breakoutProbability * 100).toFixed(0)}% and rising (momentum ${b.sentiment.momentum.toFixed(5)}/hr)`,
        evidence: {
          breakoutProbability: b.breakout.breakoutProbability,
          momentum: b.sentiment.momentum,
          sentimentScore: b.sentiment.score,
        },
      });
    }
  }

  // ── Narrative acceleration ───────────────────────────────────────────────
  for (const n of narratives) {
    if (Math.abs(n.momentum) < NARRATIVE_MOMENTUM_THRESHOLD) continue;
    drafts.push({
      type: 'NARRATIVE_ACCELERATION',
      asset: n.affectedAssets[0] ?? null,
      assets: n.affectedAssets,
      confidence: round3(Math.min(1, n.conviction * 0.6 + Math.min(1, Math.abs(n.momentum) * 10) * 0.4)),
      strength: round3(Math.min(1, Math.abs(n.momentum) * 12)),
      reason: `Narrative "${n.label}" ${n.momentum > 0 ? 'accelerating' : 'decaying'} (aggregate prob ${(n.aggregateProbability * 100).toFixed(0)}%, momentum ${n.momentum.toFixed(4)})`,
      evidence: {
        narrative: n.key,
        aggregateProbability: n.aggregateProbability,
        momentum: n.momentum,
        conviction: n.conviction,
        marketCount: n.marketCount,
      },
    });
  }

  let created = 0;
  let refreshed = 0;
  const b = bucket(now);

  for (const draft of drafts) {
    const dedupeKey = `${draft.type}:${draft.asset ?? draft.assets.join('+') ?? 'global'}:${b}`;
    const existing = await prisma.signal.findUnique({ where: { dedupeKey }, select: { id: true } });

    const data: Prisma.SignalUncheckedCreateInput = {
      type: draft.type,
      status: 'ACTIVE',
      asset: draft.asset,
      assets: draft.assets,
      confidence: draft.confidence,
      strength: draft.strength,
      reason: draft.reason,
      evidence: draft.evidence as Prisma.InputJsonValue,
      dedupeKey,
      expiresAt: new Date(now + SIGNAL_TTL_MS),
    };

    const signal = await prisma.signal.upsert({
      where: { dedupeKey },
      create: data,
      update: {
        confidence: data.confidence,
        strength: data.strength,
        reason: data.reason,
        evidence: data.evidence,
        status: 'ACTIVE',
        expiresAt: data.expiresAt,
      },
      select: { id: true, type: true, asset: true, assets: true, confidence: true, reason: true, createdAt: true },
    });

    // Link the markets that triggered this signal (best-effort, top by volume).
    if (draft.asset) await linkAssetMarkets(signal.id, draft.asset);

    if (existing) {
      refreshed += 1;
    } else {
      created += 1;
      // Open a performance-tracking outcome at the signal's entry spot price, so
      // its forward return (hit rate / avg return) can be measured later.
      const outcomeAsset = signal.asset ?? draft.assets[0] ?? null;
      if (outcomeAsset) {
        const tick = await prisma.priceTick.findFirst({
          where: { asset: outcomeAsset },
          orderBy: { at: 'desc' },
          select: { price: true },
        });
        if (tick) {
          await prisma.signalOutcome.create({
            data: {
              signalId: signal.id,
              type: signal.type,
              asset: outcomeAsset,
              confidence: signal.confidence,
              strength: draft.strength,
              entrySpot: tick.price,
              regime: regimeState,
            },
          });
        }
      }
      await publishEvent(RealtimeEvents.SignalCreated, {
        id: signal.id,
        signal: signal.type,
        asset: signal.asset,
        assets: signal.assets,
        confidence: signal.confidence,
        reason: signal.reason,
        created_at: signal.createdAt.toISOString(),
      });
    }
  }

  // Expire stale signals whose TTL has lapsed.
  await prisma.signal.updateMany({
    where: { status: 'ACTIVE', expiresAt: { lt: new Date(now) } },
    data: { status: 'EXPIRED' },
  });

  if (created > 0 || refreshed > 0) await invalidate('cache:signals:');
  logger.info({ created, refreshed }, 'signal generation complete');
  return { created, refreshed };
}

async function linkAssetMarkets(signalId: string, asset: string): Promise<void> {
  const markets = await prisma.market.findMany({
    where: { asset, status: 'OPEN' },
    orderBy: { volumeUsd: 'desc' },
    take: 5,
    select: { id: true },
  });
  if (markets.length === 0) return;
  await prisma.signalMarket.createMany({
    data: markets.map((m) => ({ signalId, marketId: m.id })),
    skipDuplicates: true,
  });
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
