import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import * as service from './holders.service.js';

/**
 * Holders route — real per-outcome wallet composition for a market.
 *
 * Standalone feature (independent of the depth-proxy smart-money engine): it
 * returns raw whale/dolphin/shrimp AUM per outcome and lets the client compute
 * the lean and share %. Mounted under the `markets` resource.
 */
export async function holdersRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/markets/:id/holders',
    {
      schema: {
        tags: ['holders'],
        summary: 'Per-outcome holder composition (AUM, whales/dolphins, top holders)',
        description:
          'Live holder data for a market by id, slug, or external id. Returns raw ' +
          'per-outcome AUM and wallet-class composition; the client derives lean ' +
          '(which side holds more capital) and per-outcome share %. For yes/no ' +
          'crypto up-or-down markets, compare the two outcomes’ aum_usd to pick the side.',
        params: z.object({ id: z.string().min(1) }),
      },
    },
    async (req) => {
      const { id } = req.params as { id: string };
      return { data: await service.getMarketHolders(id) };
    },
  );
}
