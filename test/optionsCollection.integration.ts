import { after, before, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';

const database = new URL(process.env.DATABASE_URL ?? 'postgresql://invalid/invalid');
if (process.env.IMPLIED_INTEGRATION_TEST !== '1' || !database.pathname.endsWith('_test') ||
    !['localhost', '127.0.0.1'].includes(database.hostname)) throw new Error('Explicit local *_test database required.');
if (!process.env.REDIS_URL || !['localhost', '127.0.0.1'].includes(new URL(process.env.REDIS_URL).hostname)) {
  throw new Error('Explicit local test Redis required.');
}
process.env.OPTIONS_ENABLED = 'true'; process.env.OPTIONS_ASSETS = 'BTC';
process.env.DELTA_VENUE = 'india';
process.env.AUTH_DISABLED = 'false'; process.env.NODE_ENV = 'test';
const { prisma } = await import('../src/lib/prisma.js');
const { OptionsExchangeClient } = await import('../src/options/exchanges.js');
const { runOptionsDistributionCycle } = await import('../src/options/options.service.js');
const { optionsFixture } = await import('./helpers/optionsFixture.js');
const { persistCollection } = await import('../src/options/collection.js');
const { fitOptionsDistribution } = await import('../src/options/distribution.js');
const run = `collection-${randomUUID()}`;
const started = new Date();
const auth = { 'x-api-key': process.env.RELEASE_API_KEY ?? 'dev-local-key' };
let app: FastifyInstance;
let deribitChains = [optionsFixture()];
const cycleIds = new Set<string>();

before(async () => {
  deribitChains[0]!.settlementReference = run;
  mock.method(OptionsExchangeClient.prototype, 'deribit', async () => deribitChains);
  mock.method(OptionsExchangeClient.prototype, 'delta', async () => { throw new Error('secret upstream error should not appear in diagnostics'); });
  mock.method(OptionsExchangeClient.prototype, 'derive', async () => []);
  mock.method(OptionsExchangeClient.prototype, 'paradex', async () => []);
  app = await (await import('../src/app.js')).buildApp(); await app.ready();
});

after(async () => {
  mock.restoreAll();
  if (app) await app.close();
  // Test services are isolated; collect this suite's audit rows, including source-level failures.
  const attempts = await prisma.optionsCollectionAttempt.findMany({ where: { startedAt: { gte: started }, asset: 'BTC' }, select: { cycleId: true } });
  for (const attempt of attempts) cycleIds.add(attempt.cycleId);
  await prisma.optionsCollectionAttempt.deleteMany({ where: { cycleId: { in: [...cycleIds] } } });
  await prisma.optionsDistributionSnapshot.deleteMany({ where: { settlementReference: run } });
  await prisma.$disconnect();
  await (await import('../src/lib/redis.js')).closeRedis();
  await (await import('../src/queue/queues.js')).closeQueues();
});

test('collection commits accepted snapshots and scoped failures, then preserves the last good fit on rejection', async () => {
  const valid = deribitChains[0]!;
  await runOptionsDistributionCycle();
  const first = await prisma.optionsDistributionSnapshot.findFirstOrThrow({ where: { settlementReference: run } });
  const accepted = await prisma.optionsCollectionAttempt.findFirstOrThrow({ where: { settlementReference: run, status: 'accepted' } });
  cycleIds.add(accepted.cycleId);
  const failures = await prisma.optionsCollectionAttempt.findMany({ where: { cycleId: accepted.cycleId, scope: 'source' } });
  assert.ok(failures.some((r) => r.source === 'delta-india' && r.reason === 'feed_unavailable'));
  assert.ok(failures.some((r) => r.source === 'derive' && r.status === 'empty'));
  assert.ok(!JSON.stringify(failures).includes('secret upstream'));
  deribitChains = [{ ...valid, quotes: valid.quotes.map((q) => ({ ...q, observedAt: valid.observedAt - 180_001 })) }];
  await runOptionsDistributionCycle();
  assert.equal(await prisma.optionsDistributionSnapshot.count({ where: { settlementReference: run } }), 1);
  const rejected = await prisma.optionsCollectionAttempt.findFirstOrThrow({ where: { settlementReference: run, status: 'rejected' }, orderBy: { recordedAt: 'desc' } });
  assert.equal(rejected.reason, 'no_usable_quotes');
  assert.equal((rejected.diagnostics as any).quote_rejections.stale_quote, valid.quotes.length);
  const preserved = await prisma.optionsDistributionSnapshot.findUniqueOrThrow({ where: { id: first.id } });
  assert.deepEqual(preserved.payload, first.payload);
  deribitChains = [valid];
});

test('one rejected expiry does not erase healthy expiries or prevent later recovery', async () => {
  const valid = deribitChains[0]!;
  const otherExpiry = { ...valid, expiresAt: valid.expiresAt + 86_400_000, quotes: valid.quotes.slice(0, 6) };
  deribitChains = [valid, otherExpiry];
  await runOptionsDistributionCycle();
  const rejection = await prisma.optionsCollectionAttempt.findFirstOrThrow({ where: { settlementReference: run, expiresAt: new Date(otherExpiry.expiresAt), status: 'rejected' } });
  const summary = await prisma.optionsCollectionAttempt.findFirstOrThrow({ where: { cycleId: rejection.cycleId, source: 'deribit', scope: 'source' } });
  assert.equal(summary.status, 'partial');
  assert.equal(rejection.reason, 'insufficient_strike_coverage');
  assert.equal(await prisma.optionsDistributionSnapshot.count({ where: { settlementReference: run } }), 1);
  deribitChains = [{ ...otherExpiry, quotes: valid.quotes }];
  await runOptionsDistributionCycle();
  assert.equal(await prisma.optionsDistributionSnapshot.count({ where: { settlementReference: run } }), 2);
});

test('snapshot and acceptance evidence roll back together when the audit write fails', async () => {
  const chain = optionsFixture(); chain.settlementReference = run; chain.expiresAt += 5 * 86_400_000;
  const fit = fitOptionsDistribution(chain)!;
  const invalid = { cycleId: run, source: 'deribit', asset: 'BTC', scope: 'source', modelVersion: fit.model_version,
    startedAt: new Date(), status: 'not-a-valid-status', reason: null, diagnostics: {} };
  await assert.rejects(persistCollection([fit], [invalid]));
  assert.equal(await prisma.optionsDistributionSnapshot.count({ where: { settlementReference: run, expiresAt: new Date(chain.expiresAt) } }), 0);
  const evidence = await prisma.optionsCollectionAttempt.findFirstOrThrow({ where: { cycleId: run } });
  cycleIds.add(run);
  assert.equal(evidence.status, 'error');
  assert.equal(evidence.reason, 'persistence_failed');
});

test('a venue persistence failure records evidence, processes healthy venues, and fails the cycle for retry', async () => {
  const transaction = prisma.$transaction;
  let calls = 0;
  prisma.$transaction = (async (fn: any) => {
    if (++calls === 1) throw new Error('temporary storage failure');
    return transaction.call(prisma, fn);
  }) as typeof transaction;
  const healthy = { ...optionsFixture(), source: 'derive' as const, settlementReference: run };
  const derive = mock.method(OptionsExchangeClient.prototype, 'derive', async () => [healthy]);
  try {
    await assert.rejects(runOptionsDistributionCycle(), /healthy venues were processed/);
    const evidence = await prisma.optionsCollectionAttempt.findFirstOrThrow({ where: {
      source: 'deribit', reason: 'persistence_failed', scope: 'source', startedAt: { gte: started },
    } });
    assert.equal(evidence.status, 'error');
    assert.equal(await prisma.optionsDistributionSnapshot.count({ where: { source: 'derive', settlementReference: run } }), 1);
    assert.equal(calls, 4);
  } finally { prisma.$transaction = transaction; derive.mock.restore(); }
});

test('latest API withholds a corrupt newest fit without falling back and historical retrieval rejects it too', async () => {
  const original = await prisma.optionsDistributionSnapshot.findFirstOrThrow({ where: { settlementReference: run, source: 'deribit' } });
  const payload = structuredClone(original.payload) as any;
  const observedAt = new Date(Date.now() - 2_000), recordedAt = new Date(Date.now() - 1_000);
  payload.observed_at = observedAt.toISOString();
  payload.distribution.components[0].sigma = -1;
  const bad = await prisma.optionsDistributionSnapshot.create({ data: {
    source: original.source, asset: original.asset, modelVersion: original.modelVersion, settlementReference: run,
    observedAt, recordedAt, expiresAt: original.expiresAt, payload,
  } });
  const latest = await app.inject({ url: `/v1/assets/BTC/options-distributions?source=deribit&expires_at=${encodeURIComponent(original.expiresAt.toISOString())}`, headers: auth });
  assert.equal(latest.statusCode, 200, latest.body);
  assert.equal(latest.json().data.distributions.length, 0);
  assert.equal(latest.json().data.rejected_distributions[0].id, bad.id);
  assert.equal(latest.json().data.sources[0].status, 'invalid');
  const historical = await app.inject({ url: `/v1/intelligence/BTC/distributions/${bad.id}?as_of=${encodeURIComponent(new Date().toISOString())}`, headers: auth });
  assert.equal(historical.statusCode, 422);
  assert.equal(historical.json().error.code, 'INVALID_DISTRIBUTION');
});

test('audit API is authenticated, bounded, exact-expiry filtered and reports schema readiness', async () => {
  const root = '/v1/assets/BTC/options-collection';
  assert.equal((await app.inject(root)).statusCode, 401);
  assert.equal((await app.inject({ url: `${root}?limit=101`, headers: auth })).statusCode, 400);
  assert.equal((await app.inject({ url: `${root}?source=unknown`, headers: auth })).statusCode, 400);
  const expiry = new Date(deribitChains[0]!.expiresAt).toISOString();
  const res = await app.inject({ url: `${root}?source=deribit&expires_at=${encodeURIComponent(expiry)}&scope=expiry&limit=2`, headers: auth });
  assert.equal(res.statusCode, 200, res.body);
  assert.equal(res.headers['cache-control'], 'private, no-store');
  assert.ok(res.json().data.attempts.length > 0);
  assert.ok(res.json().data.attempts.length <= 2);
  for (const attempt of res.json().data.attempts) {
    assert.equal(attempt.source, 'deribit');
    assert.equal(attempt.expires_at, expiry);
    assert.equal(attempt.scope, 'expiry');
  }
  const ready = await app.inject('/ready');
  assert.equal(ready.statusCode, 200);
  assert.equal(ready.json().checks.options_collection_schema, true);
  const spec = app.swagger() as any;
  assert.ok(spec.paths['/v1/assets/{asset}/options-collection']);
});

test('audit storage failures return a retryable public error without database details', async () => {
  const find = prisma.optionsCollectionAttempt.findMany;
  prisma.optionsCollectionAttempt.findMany = (async () => { throw new Error('private database connection'); }) as typeof find;
  try {
    const res = await app.inject({ url: '/v1/assets/BTC/options-collection', headers: auth });
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers['retry-after'], '5');
    assert.equal(res.json().error.code, 'OPTIONS_COLLECTION_UNAVAILABLE');
    assert.ok(!res.body.includes('private database'));
  } finally { prisma.optionsCollectionAttempt.findMany = find; }
});
