import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AssetParam } from '../api/shared.schema.js';
import { getOptionsDistributions } from './options.service.js';
import { collectionQuery, collectionResponse, getOptionsCollection } from './collection.js';
import { getOptionsMonitoring, monitoringResponse } from './monitoring.js';

const Query = z.object({
  source: z.enum(['derive', 'deribit', 'delta-india', 'delta-global', 'paradex']).optional(),
  expires_at: z.string().datetime({ offset: true }).optional(),
});

export async function optionsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/assets/:asset/options-monitoring', {
    schema: { tags: ['insights'], summary: 'Options freshness, collection outcomes and shared queue telemetry',
      params: AssetParam, response: { 200: monitoringResponse } },
  }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { asset } = req.params as { asset: string };
    try { return { data: await getOptionsMonitoring(asset) }; }
    catch (error) { reply.header('Retry-After', '5'); throw error; }
  });
  app.get('/assets/:asset/options-collection', {
    schema: { tags: ['insights'], summary: 'Recent persisted options collection outcomes and fit rejection reasons',
      params: AssetParam, querystring: collectionQuery, response: { 200: collectionResponse } },
  }, async (req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    const { asset } = req.params as { asset: string };
    try { return { data: await getOptionsCollection(asset, collectionQuery.parse(req.query)) }; }
    catch (error) { reply.header('Retry-After', '5'); throw error; }
  });
  app.get('/assets/:asset/options-distributions', {
    schema: { tags: ['insights'], summary: 'Separate Breeden–Litzenberger risk-neutral distributions by options venue and exact expiry', params: AssetParam, querystring: Query },
  }, async (req) => {
    const { asset } = req.params as { asset: string };
    const query = req.query as z.infer<typeof Query>;
    return { data: await getOptionsDistributions(asset, query.source, query.expires_at) };
  });
}
