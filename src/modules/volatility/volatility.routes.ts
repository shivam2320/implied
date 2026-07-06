import type { FastifyInstance } from 'fastify';
import type { AssetAnalytics } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { cached } from '../../lib/cache.js';
import { cacheKey } from '../../lib/redis.js';
import { AssetParam } from '../../api/shared.schema.js';
import { NotFoundError } from '../../lib/errors.js';

function uncertaintyRegime(score: number | null): string | null {
  if (score == null) return null;
  if (score <= 0.2) return 'LOW';
  if (score <= 0.4) return 'MODERATE';
  if (score <= 0.6) return 'ELEVATED';
  if (score <= 0.8) return 'HIGH';
  return 'EXTREME';
}

function toVolatilityDto(a: AssetAnalytics) {
  return {
    asset: a.asset,
    horizon: a.horizon,
    // Primary: repricing-intensity volatility (Volatility-Flow V3).
    volatility: {
      score: a.volFlowScore, // 0..100
      regime: (a.volFlowRegime ?? 'NORMAL').toUpperCase(),
      signal: a.volSignal, // EXPANSION / COMPRESSION / STABLE
      probability_velocity: a.volProbVelocity,
      repricing_acceleration: a.volProbAcceleration,
      repricing_density: a.volRepricingDensity,
      cross_market_disagreement: a.volDisagreement,
      distribution_drift: a.volDistributionDrift,
      capital_score: a.volCapitalScore,
      momentum: { '1h': a.volMomentum1h, '4h': a.volMomentum4h, '24h': a.volMomentum24h },
    },
    // Secondary: how dispersed vs concentrated beliefs are (distribution shape).
    outcome_uncertainty: {
      score: a.volatilityScore, // 0..1
      regime: uncertaintyRegime(a.volatilityScore),
      dispersion: a.ucDispersion,
      entropy: a.ucEntropy,
      directional_indecision: a.ucDirectionalIndecision,
    },
    confidence_score: a.confidenceScore,
    computed_at: a.computedAt.toISOString(),
  };
}

export async function volatilityRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/volatility',
    {
      schema: {
        tags: ['volatility'],
        summary: 'Asset volatility expectations, regimes and expected moves',
        querystring: z.object({ regime: z.string().optional() }),
      },
    },
    async (req) => {
      const { regime } = req.query as { regime?: string };
      const data = await cached(cacheKey.volatility(), 5, async () => {
        const rows = await prisma.assetAnalytics.findMany({ orderBy: { volFlowScore: 'desc' } });
        return rows.map(toVolatilityDto);
      });
      const filtered = regime
        ? data.filter((d) => d.volatility.regime === regime.toUpperCase())
        : data;
      return { data: filtered };
    },
  );

  app.get(
    '/volatility/:asset',
    {
      schema: {
        tags: ['volatility'],
        summary: 'Volatility expectation for a single asset',
        params: AssetParam,
      },
    },
    async (req) => {
      const { asset } = req.params as { asset: string };
      const row = await prisma.assetAnalytics.findFirst({
        where: { asset },
        orderBy: { computedAt: 'desc' },
      });
      if (!row) throw new NotFoundError('Volatility analytics', asset);
      return { data: toVolatilityDto(row) };
    },
  );
}
