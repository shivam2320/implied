import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AssetParam } from '../api/shared.schema.js';
import { getOptionsDistributions } from './options.service.js';

const Query = z.object({
  source: z.enum(['derive', 'deribit', 'delta-india', 'delta-global', 'paradex']).optional(),
  expires_at: z.string().datetime({ offset: true }).optional(),
});

export async function optionsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/assets/:asset/options-distributions', {
    schema: { tags: ['insights'], summary: 'Separate Breeden–Litzenberger risk-neutral distributions by options venue and exact expiry', params: AssetParam, querystring: Query },
  }, async (req) => {
    const { asset } = req.params as { asset: string };
    const query = req.query as z.infer<typeof Query>;
    return { data: await getOptionsDistributions(asset, query.source, query.expires_at) };
  });
}
