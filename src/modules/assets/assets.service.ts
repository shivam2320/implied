import type { AssetAnalytics } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { NotFoundError } from '../../lib/errors.js';
import { cached } from '../../lib/cache.js';
import { cacheKey } from '../../lib/redis.js';

/** Map a sentiment label/score to a compact human string for the API. */
function sentimentText(label: string): string {
  return label.toLowerCase().replace('_', ' ');
}

/** Outcome-uncertainty regime label from its 0..1 score (belief dispersion). */
function uncertaintyRegime(score: number | null): string | null {
  if (score == null) return null;
  if (score <= 0.2) return 'LOW';
  if (score <= 0.4) return 'MODERATE';
  if (score <= 0.6) return 'ELEVATED';
  if (score <= 0.8) return 'HIGH';
  return 'EXTREME';
}

function toAssetDto(a: AssetAnalytics, latestSpot: number | null) {
  return {
    asset: a.asset,
    horizon: a.horizon,
    spot_reference: latestSpot,
    // Distribution complexity collapsed to a single 0–100 confidence. Raw CIs and
    // the median fair-value are internal primitives, intentionally not surfaced.
    confidence_score: a.confidenceScore,
    volatility: {
      // Primary: repricing-intensity volatility (Volatility-Flow V3).
      score: a.volFlowScore, // 0..100
      regime: (a.volFlowRegime ?? 'NORMAL').toUpperCase(),
      signal: a.volSignal,
      probability_velocity: a.volProbVelocity,
      repricing_acceleration: a.volProbAcceleration,
      repricing_density: a.volRepricingDensity,
      cross_market_disagreement: a.volDisagreement,
      distribution_drift: a.volDistributionDrift,
      capital_score: a.volCapitalScore,
      momentum: { '1h': a.volMomentum1h, '4h': a.volMomentum4h, '24h': a.volMomentum24h },
    },
    outcome_uncertainty: {
      score: a.volatilityScore, // 0..1
      regime: uncertaintyRegime(a.volatilityScore),
      dispersion: a.ucDispersion,
      entropy: a.ucEntropy,
      directional_indecision: a.ucDirectionalIndecision,
    },
    sentiment: {
      label: sentimentText(a.sentimentLabel),
      score: a.sentimentScore,
      change_1h: a.sentimentChange1h,
      change_4h: a.sentimentChange4h,
      change_24h: a.sentimentChange24h,
      trend_strength: a.trendStrength,
      momentum: a.momentum,
      acceleration: a.acceleration,
      conviction: a.conviction,
    },
    flow: {
      belief_flow: a.beliefFlow,
      information_velocity: a.informationVelocity,
    },
    breakout_probability: a.breakoutProbability,
    tail_risk_score: a.tailRiskScore,
    market_consensus_strength: a.convictionScore,
    consensus_label: a.convictionLabel,
    conviction_score: a.convictionScore, // deprecated alias
    conviction_label: a.convictionLabel, // deprecated alias
    distribution_shift: {
      shift_pct: a.distShiftPct,
      velocity: a.distShiftVelocity,
      signal: a.distShiftSignal,
    },
    smart_money: {
      smart_money_sentiment: a.smartMoneySentiment,
      retail_sentiment: a.retailSentiment,
      gap: a.smartMoneyGap,
      momentum: a.smartMoneyMomentum,
      accumulation: a.smartMoneyAccumulation,
    },
    market_count: a.marketCount,
    computed_at: a.computedAt.toISOString(),
  };
}

async function latestSpot(asset: string): Promise<number | null> {
  const tick = await prisma.priceTick.findFirst({
    where: { asset },
    orderBy: { at: 'desc' },
    select: { price: true },
  });
  return tick?.price ?? null;
}

/**
 * Returns analytics for an asset at a horizon. Horizons are derived from live
 * market expiries, so a requested horizon (e.g. '30d') may not be populated —
 * in that case we fall back to the most data-rich available horizon and report
 * which one was served via `horizon`.
 */
export async function getAsset(asset: string, horizon?: string) {
  const key = cacheKey.asset(`${asset}:${horizon ?? 'auto'}`);
  return cached(key, 5, async () => {
    let row = horizon
      ? await prisma.assetAnalytics.findUnique({ where: { asset_horizon: { asset, horizon } } })
      : null;
    if (!row) {
      // Fall back to the horizon with the most markets for this asset.
      row = await prisma.assetAnalytics.findFirst({
        where: { asset },
        orderBy: [{ marketCount: 'desc' }, { computedAt: 'desc' }],
      });
    }
    if (!row) throw new NotFoundError('Asset analytics', asset);

    const dto = toAssetDto(row, await latestSpot(asset));
    return {
      ...dto,
      requested_horizon: horizon ?? null,
      available_horizons: await listHorizons(asset),
    };
  });
}

async function listHorizons(asset: string): Promise<string[]> {
  const rows = await prisma.assetAnalytics.findMany({
    where: { asset },
    orderBy: { marketCount: 'desc' },
    select: { horizon: true },
  });
  return rows.map((r) => r.horizon);
}

/** One row per asset (its most data-rich horizon). */
export async function listAssets() {
  return cached(cacheKey.asset('all'), 5, async () => {
    const rows = await prisma.assetAnalytics.findMany({
      orderBy: [{ asset: 'asc' }, { marketCount: 'desc' }],
    });
    const seen = new Set<string>();
    const out = [];
    for (const r of rows) {
      if (seen.has(r.asset)) continue; // keep the first (most markets) per asset
      seen.add(r.asset);
      out.push(await toAssetDto(r, await latestSpot(r.asset)));
    }
    return out;
  });
}
