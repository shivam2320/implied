import type { FastifyInstance } from 'fastify';
import type { Narrative } from '@prisma/client';
import { prisma } from '../../lib/prisma.js';
import { cached } from '../../lib/cache.js';
import { cacheKey } from '../../lib/redis.js';

function toNarrativeDto(n: Narrative) {
  return {
    key: n.key,
    label: n.label,
    category: n.category,
    affected_assets: n.affectedAssets,
    aggregate_probability: n.aggregateProbability,
    momentum: n.momentum,
    velocity_48h_pct: n.velocity,
    acceleration_pct: n.acceleration,
    conviction: n.conviction,
    capital_flow: n.capitalFlow,
    market_count: n.marketCount,
    history: n.history ?? null,
    updated_at: n.updatedAt.toISOString(),
  };
}

export async function narrativesRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/narratives',
    {
      schema: {
        tags: ['narratives'],
        summary: 'Active narratives with momentum, aggregate probabilities and conviction',
      },
    },
    async () => {
      const data = await cached(cacheKey.narratives(), 5, async () => {
        const rows = await prisma.narrative.findMany({ orderBy: { conviction: 'desc' } });
        return rows.map(toNarrativeDto);
      });
      return { data };
    },
  );
}
