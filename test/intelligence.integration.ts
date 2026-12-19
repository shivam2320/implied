import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { createHash } from 'node:crypto';
import type { PrismaClient, Prisma } from '@prisma/client';
import type { FastifyInstance } from 'fastify';

// Never allow this suite to write to the developer's default or production DB.
const url = new URL(process.env.DATABASE_URL ?? 'postgresql://invalid/invalid');
if (process.env.IMPLIED_INTEGRATION_TEST !== '1' || !url.pathname.endsWith('_test') || !['localhost', '127.0.0.1'].includes(url.hostname))
  throw new Error('Use IMPLIED_INTEGRATION_TEST=1 and an explicit localhost DATABASE_URL ending in _test.');
if (!process.env.REDIS_URL || !['localhost', '127.0.0.1'].includes(new URL(process.env.REDIS_URL).hostname)) throw new Error('Explicit local test Redis required.');

let prisma: PrismaClient;
let app: FastifyInstance;
const run = `intelligence-test-${randomUUID()}`;
const auth = { 'x-api-key': `${run}-key` };
const observed = new Date(Date.now() - 60_000);
const expiry = new Date(Date.now() + 30 * 86_400_000);
const prefix = '/v1/intelligence/BTC';
const modelVersion = run;
let asOf: Date;
let firstId: string;
let fit: Record<string, any>;

before(async () => {
  prisma = (await import('../src/lib/prisma.js')).prisma;
  const { fitOptionsDistribution, optionsCallPrice } = await import('../src/options/distribution.js');
  const components = [{ mu: Math.log(100) - 0.02, sigma: 0.2, weight: 1 }];
  const quotes = Array.from({ length: 21 }, (_, i) => 60 + i * 4).flatMap((strike) => (['call', 'put'] as const).map((type) => {
    const call = optionsCallPrice(strike, components), price = type === 'call' ? call : call - 100 + strike;
    return { strike, type, instrument: `${type}-${strike}`, observedAt: observed.getTime(), bid: Math.max(0.0001, price - 0.04), ask: price + 0.04 };
  }));
  const fitted = fitOptionsDistribution({ source: 'deribit', asset: 'BTC', observedAt: observed.getTime(), expiresAt: expiry.getTime(),
    spot: 100, forward: 100, discountFactor: 1, settlementReference: 'integration-index:terminal:USD:v1', quotes });
  assert.ok(fitted, 'fixture must pass the real fitter quality gate');
  fit = { ...fitted, model_version: modelVersion };
  await prisma.apiKey.create({ data: { keyHash: createHash('sha256').update(auth['x-api-key']).digest('hex'), label: run, tier: 'INSTITUTIONAL', rateLimitPerMin: 500 } });
  for (const id of ['a', 'b', 'c']) await prisma.optionsDistributionSnapshot.create({ data: optionData(`${run}-${id}`) });
  firstId = `${run}-c`;
  // Legacy availability deliberately remains unknown and must never enter history.
  await prisma.optionsDistributionSnapshot.create({ data: { ...optionData(`${run}-legacy`, new Date(observed.getTime() - 1000)), recordedAt: null } });
  asOf = await settledCutoff();
  app = await (await import('../src/app.js')).buildApp();
  await app.ready();
});

// The DB and application clocks can differ slightly on local services. Wait until
// the insertion clock has passed rather than inventing a fixture's availability.
async function settledCutoff(): Promise<Date> {
  const [row] = await prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
  const delay = Math.max(0, row!.now.getTime() - Date.now() + 2);
  assert.ok(delay < 5000, 'database clock is more than five seconds ahead of application clock');
  if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
  return new Date();
}

function optionData(id: string, at = observed) {
  // Same-time rows have distinct settlement references, exercising deterministic tie pagination.
  const settlementReference = id.endsWith('-a') ? 'index-a' : id.endsWith('-b') ? 'index-b' : 'integration-index:terminal:USD:v1';
  return { id, asset: 'BTC', source: 'deribit', observedAt: at, expiresAt: expiry,
    modelVersion, settlementReference,
    payload: { ...fit, observed_at: at.toISOString(), settlement_reference: settlementReference } as Prisma.InputJsonValue };
}
function request(path: string, headers = auth) { return app.inject({ method: 'GET', url: path, headers }); }
function historyUrl(extra = '') {
  return `${prefix}/distributions?${new URLSearchParams({ source: 'deribit', expires_at: expiry.toISOString(), model_version: modelVersion, as_of: asOf.toISOString(), limit: '1' })}${extra}`;
}

after(async () => {
  if (prisma) {
    await prisma.optionsDistributionSnapshot.deleteMany({ where: { id: { startsWith: run } } });
    await prisma.impliedDistributionSnapshot.deleteMany({ where: { id: { startsWith: run } } });
    await prisma.apiKey.deleteMany({ where: { label: run } });
  }
  if (app) await app.close();
  await (await import('../src/queue/queues.js')).closeQueues();
  await (await import('../src/lib/redis.js')).closeRedis();
  if (prisma) await prisma.$disconnect();
});

test('assembled authenticated API reads real fitted distributions and rejects missing/revoked credentials', async () => {
  assert.equal((await request(historyUrl(), {} as typeof auth)).statusCode, 401);
  const response = await request(historyUrl());
  assert.equal(response.statusCode, 200, response.body);
  assert.equal(response.headers['cache-control'], 'private, no-store');
  assert.equal(response.json().data.distributions[0].id, firstId);
  const result = await request(`${prefix}/distributions/${firstId}/probability?as_of=${asOf.toISOString()}&threshold=100&operator=gt`);
  assert.equal(result.statusCode, 200, result.body);
  assert.ok(result.json().data.probability > 0 && result.json().data.probability < 1);
  const badKey = `${run}-revoked`;
  await prisma.apiKey.create({ data: { keyHash: createHash('sha256').update(badKey).digest('hex'), label: run, revokedAt: new Date() } });
  assert.equal((await request(historyUrl(), { 'x-api-key': badKey })).statusCode, 401);
});

test('keyset pages are stable across equal timestamps, exclude legacy availability and late backfills', async () => {
  const a = await request(historyUrl());
  const next = a.json().data.next_cursor;
  assert.ok(next);
  // Explicitly known later ingestion time, despite an earlier observation.
  await prisma.optionsDistributionSnapshot.create({ data: { ...optionData(`${run}-late`, new Date(observed.getTime() - 500)), recordedAt: new Date(asOf.getTime() + 1) } });
  const b = await request(historyUrl(`&cursor=${next}`));
  const c = await request(historyUrl(`&cursor=${b.json().data.next_cursor}`));
  assert.deepEqual([a, b, c].map((r) => r.json().data.distributions[0].id), [`${run}-c`, `${run}-b`, `${run}-a`]);
  assert.equal(c.json().data.next_cursor, null);
  assert.equal((await request(`${prefix}/distributions/${run}-late?as_of=${asOf.toISOString()}`)).statusCode, 404);
  assert.equal((await request(`${prefix}/distributions/${run}-legacy?as_of=${asOf.toISOString()}`)).statusCode, 404);
  const wrongScope = historyUrl(`&cursor=${next}`).replace('source=deribit', 'source=delta-global');
  assert.equal((await request(wrongScope)).statusCode, 400);
});

test('persisted snapshots are idempotent and immutable; model versions coexist', async () => {
  const duplicate = await prisma.optionsDistributionSnapshot.createMany({ data: [optionData(`${run}-c`)], skipDuplicates: true });
  assert.equal(duplicate.count, 0);
  await assert.rejects(prisma.optionsDistributionSnapshot.update({ where: { id: firstId }, data: { modelVersion: 'overwrite' } }), /cannot be updated/);
  await assert.rejects(prisma.optionsDistributionSnapshot.update({ where: { id: `${run}-legacy` }, data: { recordedAt: new Date() } }), /cannot be backfilled/);
  const data = { asset: 'BTC', bucket: 'monthly', observedAt: observed, expiresAt: expiry, spot: 100, tauYears: 0.1,
    params: { mu1: 4.6, mu2: 4.6, sigma1: 0.2, sigma2: 0.2, lambda: 0.5 }, median: 100, p05: 70, p25: 90, p75: 110, p95: 140,
    fitDiagnostics: { constraintKinds: { ABOVE: 7 }, inputProvenance: { constraints: Array.from({ length: 7 }, (_, i) => ({ kind: 'ABOVE', market_id: `fixture-${i}`, strikes: [100], quote_observed_at: observed.toISOString() })) }, identification: { status: 'identified' }, qualityGate: { status: 'passed' } },
    sigmaMix: 0.2, sigmaRefSqrtTau: 0.2, dispersionGap: 0, drift: 0, skew5: 0, conviction: 1, fitRmse: 0.01, nMarkets: 7, coverage: 0.5 };
  await prisma.impliedDistributionSnapshot.createMany({ data: [{ ...data, id: `${run}-pm1`, modelVersion: `${run}-v1` }, { ...data, id: `${run}-pm2`, modelVersion: `${run}-v2` }] });
  assert.equal(await prisma.impliedDistributionSnapshot.count({ where: { id: { in: [`${run}-pm1`, `${run}-pm2`] } } }), 2);
});

test('persisted prediction-market fits retain their measure and refuse unverifiable comparisons', async () => {
  const cutoff = (await settledCutoff()).toISOString();
  const result = await request(`${prefix}/distributions/${run}-pm1/probability?as_of=${cutoff}&threshold=100&operator=gt`);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().data.measure, 'prediction_market_implied');
  assert.equal(result.json().data.settlement_reference, null);
  const comparison = await request(`${prefix}/comparison?as_of=${cutoff}&left=${firstId}&right=${run}-pm1&threshold=100&operator=gt`);
  assert.equal(comparison.statusCode, 422);
  assert.ok(comparison.json().error.details.reasons.includes('settlement_mismatch_or_unknown'));
  const compatible = optionData(`${run}-compatible`);
  compatible.source = 'delta-global';
  compatible.payload = { ...(compatible.payload as Record<string, Prisma.InputJsonValue>), source: 'delta-global' };
  await prisma.optionsDistributionSnapshot.create({ data: compatible });
  const aligned = await request(`${prefix}/comparison?as_of=${(await settledCutoff()).toISOString()}&left=${firstId}&right=${compatible.id}&threshold=100&operator=gt`);
  assert.equal(aligned.statusCode, 200, aligned.body);
  assert.equal(aligned.json().data.probability_difference, 0);
  assert.equal(aligned.json().data.left.measure, 'risk_neutral');
  assert.match(aligned.json().data.interpretation, /not a physical-probability forecast or an arbitrage claim/);
});

test('migration leaves pre-existing rows unknown while new inserts receive database time', async () => {
  const migration = readFileSync(new URL('../prisma/migrations/20261209000000_distribution_recorded_at/migration.sql', import.meta.url), 'utf8');
  await prisma.$transaction(async (tx) => {
    for (const table of ['OptionsDistributionSnapshot', 'ImpliedDistributionSnapshot']) {
      await tx.$executeRawUnsafe(`CREATE TEMP TABLE "${table}" (id text PRIMARY KEY) ON COMMIT DROP`);
      await tx.$executeRawUnsafe(`INSERT INTO "${table}" (id) VALUES ('legacy')`);
    }
    for (const statement of migration.split(';').map((s) => s.trim()).filter(Boolean)) await tx.$executeRawUnsafe(statement);
    for (const table of ['OptionsDistributionSnapshot', 'ImpliedDistributionSnapshot']) {
      const legacy = await tx.$queryRawUnsafe<Array<{ recordedAt: Date | null }>>(`SELECT "recordedAt" FROM "${table}" WHERE id='legacy'`);
      assert.equal(legacy[0]!.recordedAt, null);
      await tx.$executeRawUnsafe(`INSERT INTO "${table}" (id) VALUES ('new')`);
      const inserted = await tx.$queryRawUnsafe<Array<{ recordedAt: Date | null }>>(`SELECT "recordedAt" FROM "${table}" WHERE id='new'`);
      assert.ok(inserted[0]!.recordedAt instanceof Date);
    }
  });
});

test('source status, schema readiness and OpenAPI expose the production contract', async () => {
  const response = await request(`${prefix}/status`);
  assert.equal(response.statusCode, 200, response.body);
  assert.ok(response.json().data.sources.some((s: any) => s.source === 'deribit' && s.distribution_id && s.model_version && s.expires_at));
  const ready = await request('/ready');
  assert.equal(ready.statusCode, 200, ready.body);
  assert.equal(ready.json().checks.distribution_schema, true);
  const spec = app.swagger() as any;
  const path = spec.paths['/v1/intelligence/BTC/distributions/{id}/probability'];
  assert.ok(path.get.responses['200'].content['application/json'].schema.properties.data.properties.measure);
});

test('per-key rate limits are enforced using real Redis', async () => {
  const key = `${run}-limited`;
  await prisma.apiKey.create({ data: { keyHash: createHash('sha256').update(key).digest('hex'), label: run, rateLimitPerMin: 1 } });
  assert.equal((await request(`${prefix}/status`, { 'x-api-key': key })).statusCode, 200);
  const limited = await request(`${prefix}/status`, { 'x-api-key': key });
  assert.equal(limited.statusCode, 429, limited.body);
  assert.ok(limited.headers['retry-after']);
});


test('series discovery only counts recorded observations and selects exact models and expiries', async () => {
  const query = new URLSearchParams({ source: 'deribit', as_of: asOf.toISOString(), expires_at: expiry.toISOString() });
  const response = await app.inject({ url: `${prefix}/series?${query}`, headers: auth });
  assert.equal(response.statusCode, 200, response.body);
  const rows = response.json().data.series;
  const row = rows.find((r: any) => r.model_version === modelVersion);
  assert.ok(row);
  assert.equal(row.snapshots, 3, 'legacy unknown availability and subsequent backfills must not be counted');
  assert.equal(row.expires_at, expiry.toISOString());
  query.set('expires_at', new Date(expiry.getTime() + 1000).toISOString());
  const empty = await app.inject({ url: `${prefix}/series?${query}`, headers: auth });
  assert.equal(empty.statusCode, 200);
  assert.deepEqual(empty.json().data.series, []);
});
