import { after, before, test } from 'node:test';
import assert from 'node:assert/strict';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../src/app.js';
import { closeRedis } from '../src/lib/redis.js';
import { prisma } from '../src/lib/prisma.js';
import { closeQueues } from '../src/queue/queues.js';
import { DASHBOARD_CONTRACT_VERSION, DASHBOARD_METRICS } from '../src/modules/insights/metricRegistry.js';

const RELEASE_API_KEY = process.env.RELEASE_API_KEY ?? 'dev-local-key';
const AUTH = { 'x-api-key': RELEASE_API_KEY };

let app: FastifyInstance;

before(async () => {
  app = await buildApp();
  await app.ready();
});

after(async () => {
  await app.close();
  await closeQueues();
  await closeRedis();
  await prisma.$disconnect();
});

async function get(path: string, authenticated = true) {
  return app.inject({ method: 'GET', url: path, headers: authenticated ? AUTH : {} });
}

function json(response: Awaited<ReturnType<typeof get>>): any {
  return JSON.parse(response.body);
}

function assertErrorEnvelope(response: Awaited<ReturnType<typeof get>>, status: number, code: string) {
  assert.equal(response.statusCode, status, response.body);
  const body = json(response);
  assert.equal(body.error?.code, code);
  assert.equal(typeof body.error?.message, 'string');
}

test('assembled API exposes public health and stable auth, validation and 404 envelopes', async () => {
  const health = await get('/health', false);
  assert.equal(health.statusCode, 200, health.body);
  assert.equal(json(health).status, 'ok');

  assertErrorEnvelope(await get('/v1/assets/BTC/dashboard?limit=1', false), 401, 'UNAUTHORIZED');
  assertErrorEnvelope(
    await get('/v1/assets/BTC/dashboard?series_id=BTC%3A1&expires_at=2026-08-31T16%3A00%3A00.000Z'),
    400,
    'VALIDATION_ERROR',
  );
  assertErrorEnvelope(await get('/v1/not-a-route'), 404, 'NOT_FOUND');
});

test('OpenAPI contains every HTTP route requested by the dashboard', () => {
  const spec = app.swagger() as { info?: { description?: string }; paths?: Record<string, unknown> };
  const paths = spec.paths ?? {};
  for (const path of [
    '/v1/assets/{asset}/dashboard',
    '/v1/flow',
    '/v1/top-surprises',
    '/v1/repricing',
    '/v1/cross-asset/market-states',
    '/v1/contagion',
    '/v1/narratives',
    '/v1/narratives/heatmap',
    '/v1/narratives/{key}/correlation',
    '/v1/assets/{asset}/model-health',
    '/v1/assets/{asset}/level-health',
    '/v1/model/debias-health',
    '/v1/model/classification-audit',
    '/v1/model/production-health',
  ]) assert.ok(paths[path], `missing OpenAPI route ${path}`);
  assert.match(spec.info?.description ?? '', /without trading recommendations/i);
});

test('atomic dashboard response is internally exact-series consistent', async () => {
  const response = await get('/v1/assets/BTC/dashboard?limit=12');
  assert.equal(response.statusCode, 200, response.body);
  const bundle = json(response).data;

  assert.equal(bundle.contract_version, DASHBOARD_CONTRACT_VERSION);
  assert.deepEqual(bundle.metric_registry.map((metric: any) => metric.id), DASHBOARD_METRICS.map((metric) => metric.id));
  assert.ok(['available', 'unavailable'].includes(bundle.availability?.status));
  assert.ok(Array.isArray(bundle.series_options));

  if (bundle.availability.status === 'unavailable') {
    if (bundle.availability.reason_code === 'no_canonical_fit') assert.equal(bundle.scope.series_id, null);
    else {
      assert.match(bundle.scope.series_id, /^BTC:\d+$/);
      assert.equal(bundle.distribution, null);
      assert.equal(bundle.sentiment_core, null);
      assert.equal(bundle.tail_surface, null);
      assert.ok(Array.isArray(bundle.raw_markets));
    }
    assert.equal(bundle.market_state, null);
    assert.equal(bundle.featured_metrics, null);
    return;
  }

  const { series_id: seriesId, expires_at: expiresAt, model_version: modelVersion } = bundle.scope;
  assert.match(seriesId, /^BTC:\d+$/);
  assert.equal(bundle.distribution.provenance.series_id, seriesId);
  assert.equal(bundle.market_state.series_id, seriesId);
  assert.equal(bundle.distribution_history.series_id, seriesId);
  assert.equal(bundle.distribution_history.expires_at, expiresAt);
  assert.equal(bundle.distribution_history.model_version, modelVersion);
  assert.equal(bundle.raw_chain_provenance.series_id, seriesId);
  assert.equal(bundle.raw_chain_provenance.current_quotes_are_fit_inputs, false);
  assert.ok(bundle.raw_markets.every((market: any) => market.expires_at === expiresAt));
  assert.ok(bundle.distribution_history.points.length <= 12);
  assert.equal(bundle.featured_metrics.recommendation, null);
});

test('explicit exact-series selection is stable and fail-closed', async () => {
  const headlineResponse = await get('/v1/assets/BTC/dashboard?limit=2');
  assert.equal(headlineResponse.statusCode, 200, headlineResponse.body);
  const headline = json(headlineResponse).data;
  if (!headline.series_options.length) return;

  const selected = headline.series_options.at(-1);
  const response = await get(`/v1/assets/BTC/dashboard?series_id=${encodeURIComponent(selected.series_id)}&limit=2`);
  assert.equal(response.statusCode, 200, response.body);
  const bundle = json(response).data;
  assert.equal(bundle.scope.series_id, selected.series_id);
  assert.equal(bundle.scope.expires_at, selected.expires_at);

  assertErrorEnvelope(await get('/v1/assets/BTC/dashboard?series_id=BTC%3A1&limit=2'), 404, 'NOT_FOUND');
});

test('all dashboard auxiliary request groups resolve through the assembled app', async () => {
  const endpointGroups = {
    flow: ['/v1/flow?asset=BTC&limit=12', '/v1/top-surprises?asset=BTC&limit=10', '/v1/repricing?asset=BTC&limit=12'],
    cross_asset: ['/v1/cross-asset/market-states?anchor_asset=BTC&assets=BTC,ETH,SOL,XRP,DOGE', '/v1/contagion?base=BTC'],
    narratives: ['/v1/narratives', '/v1/narratives/heatmap'],
    health: [
      '/v1/assets/BTC/model-health', '/v1/assets/BTC/level-health', '/v1/model/debias-health',
      '/v1/model/classification-audit?asset=BTC', '/v1/model/production-health',
    ],
  } as const;

  const dashboard = json(await get('/v1/assets/BTC/dashboard?limit=2')).data;
  const priceCount = await prisma.priceTick.count({ where: { asset: 'BTC', at: { gte: new Date(Date.now() - 7 * 86_400_000) } } });
  for (const [group, endpoints] of Object.entries(endpointGroups)) {
    for (const endpoint of endpoints) {
      const response = await get(endpoint);
      // An empty database has no anchor distribution; this endpoint deliberately
      // returns NOT_FOUND rather than inventing a cross-asset comparison.
      if (endpoint.startsWith('/v1/cross-asset/market-states') && dashboard.availability.status === 'unavailable') {
        assertErrorEnvelope(response, 404, 'NOT_FOUND');
        continue;
      }
      if (endpoint.startsWith('/v1/contagion') && priceCount === 0) {
        assertErrorEnvelope(response, 404, 'NOT_FOUND');
        continue;
      }
      assert.equal(response.statusCode, 200, `${group}: ${endpoint}: ${response.body}`);
      assert.ok(Object.hasOwn(json(response), 'data'), `${group}: ${endpoint} lacks data envelope`);
    }
  }

  const narratives = json(await get('/v1/narratives')).data;
  if (narratives.length) {
    const response = await get(`/v1/narratives/${encodeURIComponent(narratives[0].key)}/correlation`);
    assert.equal(response.statusCode, 200, response.body);
    assert.ok(Object.hasOwn(json(response), 'data'));
  }
});

test('release surfaces contain measurements but no prescriptive output', async () => {
  for (const endpoint of [
    '/v1/assets/BTC/dashboard?limit=2',
    '/v1/flow?asset=BTC&limit=2',
    '/v1/repricing?asset=BTC&limit=2',
    '/v1/top-surprises?asset=BTC&limit=2',
  ]) {
    const response = await get(endpoint);
    assert.equal(response.statusCode, 200, response.body);
    const body = response.body.toLowerCase();
    for (const forbidden of ['"entry_price"', '"stop_loss"', '"take_profit"', '"trade_direction"']) {
      assert.equal(body.includes(forbidden), false, `${endpoint} exposed ${forbidden}`);
    }
  }
});
