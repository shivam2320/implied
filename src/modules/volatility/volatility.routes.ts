import type { FastifyInstance } from 'fastify';
import type { AssetAnalytics } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { cached } from '../../lib/cache.js';
import { cacheKey } from '../../lib/redis.js';
import { AssetParam } from '../../api/shared.schema.js';
import { NotFoundError } from '../../lib/errors.js';

function toVolatilityDto(a: AssetAnalytics) {
  return {
    asset: a.asset,
    horizon: a.horizon,
    volatility_score: a.volatilityScore,
    regime: a.volatilityRegime.toLowerCase(),
    expected_move_pct: a.expectedMovePct,
    confidence_interval: { low: a.ciLow, high: a.ciHigh },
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
        const rows = await prisma.assetAnalytics.findMany({ orderBy: { volatilityScore: 'desc' } });
        return rows.map(toVolatilityDto);
      });
      const filtered = regime ? data.filter((d) => d.regime === regime.toLowerCase()) : data;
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
