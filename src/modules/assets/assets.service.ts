import type { AssetAnalytics } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { NotFoundError } from '../../lib/errors.js';
import { cached } from '../../lib/cache.js';
import { cacheKey } from '../../lib/redis.js';

/** Map a sentiment label/score to a compact human string for the API. */
function sentimentText(label: string): string {
  return label.toLowerCase().replace('_', ' ');
}

function toAssetDto(a: AssetAnalytics, latestSpot: number | null) {
  return {
    asset: a.asset,
    horizon: a.horizon,
    spot_reference: latestSpot,
    [`expected_price_${a.horizon}`]: a.expectedPrice,
    expected_price: a.expectedPrice,
    confidence_interval: { low: a.ciLow, high: a.ciHigh },
    expected_move_pct: a.expectedMovePct,
    volatility: {
      score: a.volatilityScore,
      regime: a.volatilityRegime.toLowerCase(),
      expected_move_pct: a.expectedMovePct,
    },
    sentiment: {
      label: sentimentText(a.sentimentLabel),
      score: a.sentimentScore,
      momentum: a.momentum,
      acceleration: a.acceleration,
      conviction: a.conviction,
    },
    breakout_probability: a.breakoutProbability,
    probability_distribution: a.distribution ?? null,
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

export async function getAsset(asset: string, horizon = '30d') {
  return cached(cacheKey.asset(`${asset}:${horizon}`), 5, async () => {
    const row = await prisma.assetAnalytics.findUnique({
      where: { asset_horizon: { asset, horizon } },
    });
    if (!row) throw new NotFoundError('Asset analytics', asset);
    return toAssetDto(row, await latestSpot(asset));
  });
}

export async function listAssets() {
  return cached(cacheKey.asset('all'), 5, async () => {
    const rows = await prisma.assetAnalytics.findMany({ orderBy: { asset: 'asc' } });
    const out = [];
    for (const r of rows) out.push(toAssetDto(r, await latestSpot(r.asset)));
    return out;
  });
}
