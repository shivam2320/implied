import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { config } from '../config/index.js';
import { AppError } from '../lib/errors.js';
import { response } from './response.schema.js';
import { researchInput, researchComparison, researchFinding } from './research.schema.js';
import { researchCompare, researchOverview, saveResearchFinding, getResearchFinding, listResearchFindings } from './research.service.js';
import { exportResearch } from './research.js';
import { buildMarketOverview, overviewInput, overviewResponse } from './overview.js';
import { optionsExplorationInput, historyInput, historyResponse, crossResponse, percentileInput, percentileResponse, eventInput, eventResponse } from './exploration.schema.js';
import { probabilityHistory, crossVenue, volatilityPercentiles, eventStudy } from './exploration.service.js';

function owner(request: FastifyRequest) {
  const id = request.auth?.keyId;
  if (!id || (!config.auth.disabled && id.startsWith('bootstrap:'))) {
    throw new AppError(403, 'RESEARCH_ACCESS_REQUIRED', 'Use a dedicated access key for private research findings.');
  }
  return id;
}
export async function researchRoutes(app: FastifyInstance) {
  let active = 0;
  async function run<T>(operation: () => Promise<T>): Promise<T> {
    if (config.researchOnly && active >= 2) throw new AppError(503, 'RESEARCH_BUSY', 'Research capacity is busy. Retry shortly.');
    active++;
    try { return await operation(); } finally { active--; }
  }
  const root = '/intelligence/BTC/research';
  const limit = (max: number) => (req: FastifyRequest) => Math.min(max, config.rateLimit.max, req.auth?.rateLimitPerMin ?? max);
  const routeConfig = { tier: 'PRO' as const, rateLimit: { timeWindow: 60_000, max: limit(60) } };
  const params = z.object({ id: z.string().uuid() });
  const explorationConfig = { ...routeConfig, rateLimit: { timeWindow: 60_000, max: limit(20) } };
  app.post(`${root}/history`, { config: explorationConfig, schema: { tags: ['research'], body: historyInput, response: response(historyResponse) } },
    async req => ({ data: await run(() => probabilityHistory(historyInput.parse(req.body))) }));
  app.post(`${root}/cross-venue`, { config: explorationConfig, schema: { tags: ['research'], body: optionsExplorationInput, response: response(crossResponse) } },
    async req => ({ data: await run(() => crossVenue(optionsExplorationInput.parse(req.body))) }));
  app.post(`${root}/percentiles`, { config: explorationConfig, schema: { tags: ['research'], body: percentileInput, response: response(percentileResponse) } },
    async req => ({ data: await run(() => volatilityPercentiles(percentileInput.parse(req.body))) }));
  app.post(`${root}/events`, { config: explorationConfig, schema: { tags: ['research'], body: eventInput, response: response(eventResponse) } },
    async req => ({ data: await run(() => eventStudy(eventInput.parse(req.body))) }));
  app.addHook('onSend', async (_req, reply) => {
    reply.header('Cache-Control', 'private, no-store');
    if (reply.statusCode === 503) reply.header('Retry-After', '5');
  });
  app.post(`${root}/comparisons`, { config: routeConfig, schema: {
    tags: ['research'], summary: 'Evaluate a fixed BTC outcome at two reporting cutoffs',
    body: researchInput, response: response(researchComparison),
  } }, async req => ({ data: await run(() => researchCompare(researchInput.parse(req.body))) }));
  app.post(`${root}/overview`, { config: routeConfig, schema: {
    tags: ['research'], summary: 'Matched distributions, fixed-level probability movers and a descriptive market brief',
    body: overviewInput, response: response(overviewResponse),
  } }, async req => {
    const input = overviewInput.parse(req.body);
    // The initial threshold only exercises the shared reporting policy; outputs are
    // re-evaluated at the monitored levels using this exact snapshot pair.
    const { comparison, alternative } = await run(() => researchOverview({ ...input, threshold: 100000, operator: 'lte' }));
    return { data: { ...buildMarketOverview(comparison), alternative } };
  });
  app.post(`${root}/findings`, { config: routeConfig, schema: {
    tags: ['research'], summary: 'Evaluate and freeze a private research finding (including unavailable results)',
    body: researchInput, response: { ...response(researchFinding), 201: z.object({ data: researchFinding }) },
  } }, async (req, reply) => {
    const data = await run(() => saveResearchFinding(owner(req), researchInput.parse(req.body)));
    return reply.code(201).header('Location', `/v1${root}/findings/${data.id}`).send({ data });
  });
  const list = z.object({ limit: z.coerce.number().int().min(1).max(100).default(20),
    offset: z.coerce.number().int().min(0).max(10000).default(0) }).strict();
  app.get(`${root}/findings`, { config: routeConfig, schema: { tags: ['research'], querystring: list,
    response: response(z.object({ findings: z.array(z.object({ id: z.string().uuid(), created_at: z.string().datetime() })),
      next_offset: z.number().int().nullable() })) },
  }, async req => {
    const q = list.parse(req.query);
    return { data: await listResearchFindings(owner(req), q.limit, q.offset) };
  });
  app.get(`${root}/findings/:id`, { config: routeConfig, schema: {
    tags: ['research'], params, response: response(researchFinding),
  } }, async req => ({ data: await getResearchFinding(owner(req), params.parse(req.params).id) }));
  const exportQuery = z.object({ format: z.enum(['json', 'csv', 'markdown']).default('json') }).strict();
  app.get(`${root}/findings/:id/export`, { config: routeConfig, schema: {
    tags: ['research'], summary: 'Export the original frozen finding; never re-evaluate history',
    params, querystring: exportQuery,
  } }, async (req, reply) => {
    const finding = await getResearchFinding(owner(req), params.parse(req.params).id);
    const { format } = exportQuery.parse(req.query);
    const ext = format === 'markdown' ? 'md' : format;
    return reply.header('Content-Disposition', `attachment; filename="implied-finding-${finding.id}.${ext}"`)
      .type({ json: 'application/json', csv: 'text/csv; charset=utf-8', markdown: 'text/markdown; charset=utf-8' }[format])
      .send(exportResearch(finding, format));
  });
}
