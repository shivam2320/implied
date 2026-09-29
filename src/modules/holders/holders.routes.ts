import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import * as service from './holders.service.js';

/**
 * Holders route — real per-outcome wallet composition for a market.
 *
 * Persisted feature (independent of the depth-proxy smart-money engine): the
 * ingestion worker refreshes source data; API reads never block on upstream I/O.
 */
export async function holdersRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/markets/:id/holders',
    {
      schema: {
        tags: ['holders'],
        summary: 'Latest persisted per-outcome holder composition',
        description:
          'Latest worker-synced holder data for a market by id, slug, or external id. Returns raw ' +
          'per-outcome AUM and wallet-class composition; the client derives lean ' +
          '(which side holds more capital) and per-outcome share %. For yes/no ' +
          'crypto up-or-down markets, compare the two outcomes’ aum_usd. Source capture time, sync time, ' +
          'freshness status and last sync state are separate. Stale snapshots remain visible for audit but must not ' +
          'power derived metrics. Unavailable coverage returns an empty outcome list with a reason code. This read never calls an external service.',
        params: z.object({ id: z.string().min(1) }),
      },
    },
    async (req) => {
      const { id } = req.params as { id: string };
      return { data: await service.getMarketHolders(id) };
    },
  );
}
