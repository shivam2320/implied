import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AssetParam } from '../../api/shared.schema.js';
import * as service from './assets.service.js';

export async function assetsRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/assets',
    { schema: { tags: ['assets'], summary: 'List all assets with current analytics' } },
    async () => ({ data: await service.listAssets() }),
  );

  app.get(
    '/assets/:asset',
    {
      schema: {
        tags: ['assets'],
        summary: 'Expected price, volatility, sentiment, breakout & probability curve for an asset',
        params: AssetParam,
        querystring: z.object({ horizon: z.string().default('30d') }),
      },
    },
    async (req) => {
      const { asset } = req.params as { asset: string };
      const { horizon } = req.query as { horizon: string };
      return { data: await service.getAsset(asset, horizon) };
    },
  );
}
