import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { PaginationQuery } from '../../api/shared.schema.js';
import { NotFoundError } from '../../lib/errors.js';
import * as service from './signals.service.js';

const SignalTypeEnum = z.enum([
  'BULLISH_DIVERGENCE',
  'BEARISH_DIVERGENCE',
  'VOLATILITY_EXPANSION',
  'VOLATILITY_COMPRESSION',
  'BREAKOUT_MOMENTUM',
  'NARRATIVE_ACCELERATION',
]);

const ListQuery = PaginationQuery.extend({
  asset: z
    .string()
    .transform((s) => s.toUpperCase())
    .optional(),
  type: SignalTypeEnum.optional(),
  status: z.enum(['ACTIVE', 'EXPIRED', 'INVALIDATED']).default('ACTIVE'),
  min_confidence: z.coerce.number().min(0).max(1).optional(),
});

export async function signalsRoutes(app: FastifyInstance): Promise<void> {
  app.get(
    '/signals',
    {
      config: { tier: 'PRO' },
      schema: {
        tags: ['signals'],
        summary: 'Live trading signals with confidence, affected assets and reasoning',
        querystring: ListQuery,
      },
    },
    async (req) => {
      const q = req.query as z.infer<typeof ListQuery>;
      const { items, total } = await service.listSignals({
        limit: q.limit,
        offset: q.offset,
        status: q.status,
        ...(q.asset ? { asset: q.asset } : {}),
        ...(q.type ? { type: q.type } : {}),
        ...(q.min_confidence != null ? { minConfidence: q.min_confidence } : {}),
      });
      return {
        data: items,
        meta: { total, limit: q.limit, offset: q.offset, hasMore: q.offset + q.limit < total },
      };
    },
  );

  app.get(
    '/signals/performance',
    {
      config: { tier: 'INSTITUTIONAL' },
      schema: {
        tags: ['signals'],
        summary: 'Empirical signal track record: hit rate, avg return, sample size',
        querystring: z.object({
          type: SignalTypeEnum.optional(),
          asset: z
            .string()
            .transform((s) => s.toUpperCase())
            .optional(),
        }),
      },
    },
    async (req) => {
      const q = req.query as { type?: z.infer<typeof SignalTypeEnum>; asset?: string };
      return { data: await service.getPerformance(q) };
    },
  );

  app.get(
    '/backtest',
    {
      config: { tier: 'INSTITUTIONAL' },
      schema: {
        tags: ['signals'],
        summary: 'Backtest: hit rate + 95% CI + confidence-bucket breakdown per signal type',
        querystring: z.object({
          type: SignalTypeEnum.optional(),
          asset: z
            .string()
            .transform((s) => s.toUpperCase())
            .optional(),
        }),
      },
    },
    async (req) => {
      const q = req.query as { type?: z.infer<typeof SignalTypeEnum>; asset?: string };
      return { data: await service.getBacktestStats(q) };
    },
  );

  app.get(
    '/signals/regime-performance',
    {
      config: { tier: 'INSTITUTIONAL' },
      schema: {
        tags: ['signals'],
        summary: 'Signal performance conditioned on the market regime at fire time',
        querystring: z.object({ type: SignalTypeEnum.optional() }),
      },
    },
    async (req) => {
      const q = req.query as { type?: z.infer<typeof SignalTypeEnum> };
      return { data: await service.getRegimePerformanceStats(q) };
    },
  );

  app.get(
    '/signals/calibration',
    {
      config: { tier: 'INSTITUTIONAL' },
      schema: {
        tags: ['signals'],
        summary: 'Confidence calibration: empirical edge per (type, regime, confidence bucket)',
        querystring: z.object({ type: SignalTypeEnum.optional() }),
      },
    },
    async (req) => {
      const q = req.query as { type?: z.infer<typeof SignalTypeEnum> };
      return { data: await service.getCalibrationStats(q) };
    },
  );

  app.get(
    '/signals/:id',
    { config: { tier: 'PRO' }, schema: { tags: ['signals'], summary: 'Signal detail', params: z.object({ id: z.string() }) } },
    async (req) => {
      const { id } = req.params as { id: string };
      const signal = await service.getSignal(id);
      if (!signal) throw new NotFoundError('Signal', id);
      return { data: signal };
    },
  );
}
