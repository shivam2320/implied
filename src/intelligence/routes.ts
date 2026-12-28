import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { btcCandles } from './candles.js';
import { tradeWorkspace } from './trade.js';
import { optionsBrief } from './brief.js';
import { AppError } from '../lib/errors.js';
import { history, getDistribution, sourceStatus, listSeries } from './service.js';
import { compare, probability } from './distributions.js';
import { buildOverlay, overlayResponse } from './overlay.js';
import { response, historyResponse, distributionResponse, probabilityResponse, comparisonResponse, statusResponse, seriesResponse } from './response.schema.js';
import { config } from '../config/index.js';

const time = z.string().datetime({ offset: true });
const asOf = z.object({ as_of: time }).strict();
const threshold = { threshold: z.coerce.number().finite().positive(), operator: z.enum(['gt', 'lte']) };
const historyQuery = z.object({
  source: z.enum(['derive', 'deribit', 'delta-india', 'delta-global', 'paradex', 'polymarket']),
  expires_at: time, model_version: z.string().min(1).max(100), as_of: time, from: time.optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  offset: z.coerce.number().int().min(0).max(10000).default(0),
  cursor: z.string().min(1).max(2048).optional(),
}).strict();
const idParams = z.object({ id: z.string().min(1).max(128) });
function checkTime(asOf: string, from?: string) {
  if (Date.parse(asOf) > Date.now() || (from && Date.parse(from) > Date.parse(asOf)))
    throw new AppError(400, 'INVALID_TIME_RANGE', 'as_of must not be in the future and from must not exceed as_of.');
}

export async function intelligenceRoutes(app: FastifyInstance): Promise<void> {
  const routeConfig = { rateLimit: { timeWindow: 60_000, max: (req: FastifyRequest) => Math.min(config.rateLimit.max, req.auth?.rateLimitPerMin ?? 120) } };
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    if (reply.statusCode === 503) reply.header('Retry-After', '5');
  });
  const root = '/intelligence/BTC';
  const candleQuery = z.object({ resolution: z.enum(['15','60','240']).default('15') }).strict();
  app.get(`${root}/candles`, { config: routeConfig, schema: { tags: ['intelligence'], querystring: candleQuery } }, async (req) => {
    return { data: await btcCandles(candleQuery.parse(req.query).resolution) };
  });
  const tradeQuery = z.object({ source: z.enum(['deribit', 'derive', 'delta-india', 'delta-global', 'paradex']).default('deribit'), expires_at: time.optional() }).strict();
  app.get(`${root}/trade`, { config: routeConfig, schema: { tags: ['intelligence'], querystring: tradeQuery } }, async (req) => {
    const q = tradeQuery.parse(req.query);
    return { data: await tradeWorkspace(q.source, q.expires_at) };
  });
  const briefQuery = z.object({ source: z.enum(['deribit', 'derive', 'delta-india', 'delta-global', 'paradex']), as_of: time,
    lookback_hours: z.coerce.number().pipe(z.union([z.literal(1), z.literal(24)])).default(24) }).strict();
  app.get(`${root}/brief`, { config: routeConfig, schema: { tags: ['intelligence'], querystring: briefQuery } }, async (req) => {
    const q = briefQuery.parse(req.query); checkTime(q.as_of);
    return { data: await optionsBrief(q.source, q.as_of, q.lookback_hours) };
  });
  app.get(`${root}/status`, { config: routeConfig, schema: { tags: ['intelligence'], response: response(statusResponse) } }, async () => ({ data: await sourceStatus() }));
  const seriesQuery = historyQuery.pick({ source: true, as_of: true, offset: true }).extend({ expires_at: time.optional() });
  app.get(`${root}/series`, { config: routeConfig, schema: { tags: ['intelligence'], querystring: seriesQuery, response: response(seriesResponse) } }, async (req) => {
    const q = seriesQuery.parse(req.query); checkTime(q.as_of);
    return { data: await listSeries(q) };
  });
  app.get(`${root}/distributions`, { config: routeConfig, schema: { tags: ['intelligence'], querystring: historyQuery, response: response(historyResponse) } }, async (req) => {
    const q = historyQuery.parse(req.query); checkTime(q.as_of, q.from);
    return { data: await history(q) };
  });
  app.get(`${root}/distributions/:id`, { config: routeConfig, schema: { tags: ['intelligence'], params: idParams, querystring: asOf, response: response(distributionResponse) } }, async (req) => {
    const q = asOf.parse(req.query); checkTime(q.as_of);
    return { data: await getDistribution(idParams.parse(req.params).id, q.as_of) };
  });
  app.get(`${root}/distributions/:id/overlay`, { config: routeConfig, schema: { tags: ['intelligence'],
    summary: 'Versioned BTC Deribit price-axis density overlay', params: idParams, querystring: asOf, response: response(overlayResponse) } }, async (req) => {
    const q = asOf.parse(req.query); checkTime(q.as_of);
    return { data: buildOverlay(await getDistribution(idParams.parse(req.params).id, q.as_of), q.as_of) };
  });
  const probabilityQuery = asOf.extend(threshold).strict();
  app.get(`${root}/distributions/:id/probability`, { config: routeConfig, schema: { tags: ['intelligence'], params: idParams, querystring: probabilityQuery, response: response(probabilityResponse.extend({ schema_version: z.literal('1'), as_of: time })) } }, async (req) => {
    const q = probabilityQuery.parse(req.query); checkTime(q.as_of);
    return { data: { schema_version: '1', as_of: q.as_of, ...probability(await getDistribution(idParams.parse(req.params).id, q.as_of), q.threshold, q.operator) } };
  });
  const comparisonQuery = probabilityQuery.extend({ left: z.string().min(1).max(128), right: z.string().min(1).max(128) }).strict();
  app.get(`${root}/comparison`, { config: routeConfig, schema: { tags: ['intelligence'], querystring: comparisonQuery, response: response(comparisonResponse) } }, async (req) => {
    const q = comparisonQuery.parse(req.query); checkTime(q.as_of);
    const [left, right] = await Promise.all([getDistribution(q.left, q.as_of), getDistribution(q.right, q.as_of)]);
    return { data: { schema_version: '1', as_of: q.as_of, ...compare(left, right, q.threshold, q.operator) } };
  });
}
