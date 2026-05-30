import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PaginationQuery } from '../../api/shared.schema.js';
import * as service from './markets.service.js';

const MarketCategoryEnum = z.enum(['CRYPTO_PRICE', 'MACRO', 'ETF', 'REGULATION', 'POLITICS', 'OTHER']);
const MarketTypeEnum = z.enum(['UP_DOWN', 'PRICE_RANGE', 'HIT_PRICE', 'EVENT', 'UNKNOWN']);
const MarketStatusEnum = z.enum(['OPEN', 'CLOSED', 'RESOLVED']);

const ListQuery = PaginationQuery.extend({
  asset: z
    .string()
    .transform((s) => s.toUpperCase())
    .optional(),
  category: MarketCategoryEnum.optional(),
  market_type: MarketTypeEnum.optional(),
  status: MarketStatusEnum.default('OPEN'),
  search: z.string().min(1).max(120).optional(),
});

export async function marketsRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/markets',
    {
      schema: {
        tags: ['markets'],
        summary: 'List normalized prediction markets with filters',
        querystring: ListQuery,
      },
    },
    async (req) => {
      const q = req.query as z.infer<typeof ListQuery>;
      const { items, total } = await service.listMarkets({
        limit: q.limit,
        offset: q.offset,
        status: q.status,
        ...(q.asset ? { asset: q.asset } : {}),
        ...(q.category ? { category: q.category } : {}),
        ...(q.market_type ? { marketType: q.market_type } : {}),
        ...(q.search ? { search: q.search } : {}),
      });
      return {
        data: items,
        meta: { total, limit: q.limit, offset: q.offset, hasMore: q.offset + q.limit < total },
      };
    },
  );

  app.get(
    '/markets/categories',
    { schema: { tags: ['markets'], summary: 'Market counts by category' } },
    async () => ({ data: await service.getCategories() }),
  );

  app.get(
    '/markets/:id',
    {
      schema: {
        tags: ['markets'],
        summary: 'Market detail with snapshots, momentum and analytics context',
        params: z.object({ id: z.string().min(1) }),
        querystring: z.object({
          snapshots: z.coerce.number().int().min(1).max(500).default(100),
        }),
      },
    },
    async (req) => {
      const { id } = req.params as { id: string };
      const { snapshots } = req.query as { snapshots: number };
      return { data: await service.getMarketDetail(id, snapshots) };
    },
  );
}
