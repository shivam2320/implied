import { after, before, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { AdapterOmission } from '../src/options/adapterDiagnostics.js';
import { setTimeout as delay } from 'node:timers/promises';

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
const { runOptionsDistributionCycle, getOptionsDistributions } = await import('../src/options/options.service.js');
const { optionsFixture } = await import('./helpers/optionsFixture.js');
const { persistCollection } = await import('../src/options/collection.js');
const { fitOptionsDistribution } = await import('../src/options/distribution.js');
const run = `collection-${randomUUID()}`;
const started = new Date();
const auth = { 'x-api-key': process.env.RELEASE_API_KEY ?? 'dev-local-key' };
let app: FastifyInstance;
let deribitChains = [optionsFixture()];
const cycleIds = new Set<string>();

async function visibleAfter(recordedAt: Date) {
  const ms = Math.max(0, recordedAt.getTime() - Date.now() + 2);
  assert.ok(ms < 5000, 'Database/application clocks differ by more than five seconds');
  if (ms) await delay(ms);
}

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
  assert.deepEqual((first.payload as any).distribution.points, []);
  assert.ok((first.payload as any).inputs.length > 0);
  await visibleAfter(first.recordedAt!);
  const latest = await getOptionsDistributions('BTC', 'deribit', first.expiresAt.toISOString());
  const rendered = latest.distributions.find(row => row.id === first.id);
  assert.equal(rendered?.distribution.points.length, 241, JSON.stringify(latest.rejected_distributions));
  assert.deepEqual(rendered?.distribution.components, (first.payload as any).distribution.components);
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

test('adapter omissions persist alongside healthy fits and survive a rejected venue request', async () => {
  const healthy = { ...optionsFixture(), source: 'derive' as const, settlementReference: run };
  let fail = false;
  const adapter = mock.method(OptionsExchangeClient.prototype, 'derive', async (_asset: string, omissions: AdapterOmission[]) => {
    omissions.push({ expiresAt: healthy.expiresAt + 86_400_000, settlementReference: run, status: 'unavailable',
      reason: 'expiry_feed_unavailable', diagnostics: { stage: 'adapter', instruments: 2 } });
    if (fail) throw new Error('private expiry request details');
    return [healthy];
  });
  try {
    for (const unavailable of [false, true]) {
      fail = unavailable;
      await runOptionsDistributionCycle();
      const omission = await prisma.optionsCollectionAttempt.findFirstOrThrow({ where: {
        source: 'derive', settlementReference: run, reason: 'expiry_feed_unavailable',
      }, orderBy: { recordedAt: 'desc' } });
      assert.equal(omission.observedAt, null);
      assert.equal(omission.status, 'unavailable');
      const summary = await prisma.optionsCollectionAttempt.findFirstOrThrow({ where: {
        cycleId: omission.cycleId, source: 'derive', scope: 'source',
      } });
      assert.equal(summary.status, unavailable ? 'unavailable' : 'partial');
      assert.equal((summary.diagnostics as any).omitted_expiries, 1);
      await visibleAfter(omission.recordedAt);
      const response = await app.inject({ url: `/v1/assets/BTC/options-collection?source=derive&scope=expiry&expires_at=${encodeURIComponent(omission.expiresAt!.toISOString())}`, headers: auth });
      assert.equal(response.statusCode, 200, response.body);
      assert.ok(response.json().data.attempts.some((a: any) => a.id === omission.id && a.diagnostics.stage === 'adapter'),
        JSON.stringify({ expected: omission.id, recordedAt: omission.recordedAt, checkedAt: response.json().data.checked_at,
          attempts: response.json().data.attempts }));
      assert.ok(!response.body.includes('private expiry'));
    }
    assert.equal(await prisma.optionsDistributionSnapshot.count({ where: { source: 'derive', settlementReference: run } }), 1);
  } finally {
    adapter.mock.restore();
    await prisma.optionsDistributionSnapshot.deleteMany({ where: { source: 'derive', settlementReference: run } });
  }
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

test('reference provenance survives collection persistence and latest/history/probability serialization', async () => {
  const chain = optionsFixture();
  chain.settlementReference = run;
  chain.expiresAt += 10 * 86_400_000;
  chain.spotReference = { source: 'deribit', reference: 'btc_usd', field: 'index_price', instrument: null,
    observed_at: null, received_at: new Date(chain.observedAt - 500).toISOString(), timestamp_basis: 'receipt_only' };
  deribitChains = [chain];
  await runOptionsDistributionCycle();
  const saved = await prisma.optionsDistributionSnapshot.findFirstOrThrow({ where: {
    source: 'deribit', settlementReference: run, expiresAt: new Date(chain.expiresAt),
  } });
  assert.deepEqual((saved.payload as any).spot_reference, chain.spotReference);
  await visibleAfter(saved.recordedAt!);
  const cutoff = encodeURIComponent(new Date().toISOString());
  const historical = await app.inject({ url: `/v1/intelligence/BTC/distributions/${saved.id}?as_of=${cutoff}`, headers: auth });
  assert.equal(historical.statusCode, 200, historical.body);
  assert.deepEqual(historical.json().data.spot_reference, chain.spotReference);
  assert.ok(historical.json().data.quality.flags.includes('spot_freshness_unverified'));
  const calculated = await app.inject({ url: `/v1/intelligence/BTC/distributions/${saved.id}/probability?as_of=${cutoff}&threshold=100&operator=gt`, headers: auth });
  assert.equal(calculated.statusCode, 200, calculated.body);
  assert.deepEqual(calculated.json().data.spot_reference, chain.spotReference);
  const latest = await app.inject({ url: `/v1/assets/BTC/options-distributions?source=deribit&expires_at=${encodeURIComponent(new Date(chain.expiresAt).toISOString())}`, headers: auth });
  assert.equal(latest.statusCode, 200, latest.body);
  assert.deepEqual(latest.json().data.distributions[0].spot_reference, chain.spotReference);
  const spec = app.swagger() as any;
  assert.ok(JSON.stringify(spec.paths['/v1/intelligence/BTC/distributions/{id}']).includes('spot_reference'));
});

test('legacy stored payloads expose null provenance without rewriting history', async () => {
  const chain = optionsFixture(); chain.settlementReference = run; chain.expiresAt += 11 * 86_400_000;
  const payload = fitOptionsDistribution(chain)!;
  delete payload.spot_reference;
  const saved = await prisma.optionsDistributionSnapshot.create({ data: {
    asset: 'BTC', source: 'deribit', settlementReference: run, expiresAt: new Date(chain.expiresAt),
    observedAt: new Date(chain.observedAt), recordedAt: new Date(chain.observedAt + 1),
    modelVersion: payload.model_version, payload: JSON.parse(JSON.stringify(payload)),
  } });
  const historical = await app.inject({ url: `/v1/intelligence/BTC/distributions/${saved.id}?as_of=${encodeURIComponent(new Date().toISOString())}`, headers: auth });
  assert.equal(historical.statusCode, 200, historical.body);
  assert.equal(historical.json().data.spot_reference, null);
  assert.ok(historical.json().data.quality.flags.includes('spot_reference_unknown'));
  const unchanged = await prisma.optionsDistributionSnapshot.findUniqueOrThrow({ where: { id: saved.id } });
  assert.deepEqual(unchanged.payload, saved.payload);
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

test('monitoring combines persisted failures, shared freshness and real queue backlog', async () => {
  const { optionsQueue, JOB } = await import('../src/queue/queues.js');
  const job = await optionsQueue.add(JOB.collectOptions, {}, { timestamp: Date.now() - 10_000 });
  try {
    assert.equal((await app.inject({ url: '/v1/assets/BTC/options-monitoring' })).statusCode, 401);
    const response = await app.inject({ url: '/v1/assets/BTC/options-monitoring', headers: auth });
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.headers['cache-control'], 'private, no-store');
    const data = response.json().data;
    const deribit = data.sources.find((s: any) => s.source === 'deribit');
    assert.equal(deribit.collection_state, 'recent');
    assert.ok(deribit.fresh_expiries > 0);
    assert.ok(deribit.rejected_expiries > 0);
    assert.ok(deribit.unverified_reference_expiries > 0);
    assert.ok(data.outcomes.some((o: any) => o.source === 'delta-india' && o.status === 'unavailable' && o.count > 0));
    assert.equal(data.queue.scope, 'all_configured_assets');
    assert.ok(data.queue.counts.waiting >= 1);
    assert.ok(data.queue.oldest_waiting_age_ms >= 10_000);
    assert.equal(data.queue.active_elapsed_ms, null);
    await optionsQueue.pause();
    const paused = await app.inject({ url: '/v1/assets/BTC/options-monitoring', headers: auth });
    assert.equal(paused.json().data.queue.paused, true);
    assert.ok((app.swagger() as any).paths['/v1/assets/{asset}/options-monitoring']);
  } finally { await optionsQueue.resume(); await job.remove(); }
});

test('monitoring detects overdue collection, stale fits and never-collected sources', async () => {
  const { config } = await import('../src/config/index.js');
  const assets = config.options.assets;
  config.options.assets = ['BTC', 'ETH'];
  const old = new Date(Date.now() - Math.max(config.options.intervalMs * 4, 600_000));
  const chain = optionsFixture(); chain.asset = 'ETH'; chain.settlementReference = run;
  const payload = fitOptionsDistribution(chain)!;
  const age = Date.now() - old.getTime();
  payload.observed_at = old.toISOString();
  payload.inputs.forEach((q) => { q.observedAt -= age; });
  payload.quality.oldest_quote_at = new Date(Math.min(...payload.inputs.map((q) => q.observedAt))).toISOString();
  await prisma.optionsDistributionSnapshot.create({ data: {
    source: 'deribit', asset: 'ETH', modelVersion: payload.model_version, settlementReference: run,
    observedAt: old, recordedAt: old, expiresAt: new Date(chain.expiresAt), payload: JSON.parse(JSON.stringify(payload)),
  } });
  const attempt = await prisma.optionsCollectionAttempt.create({ data: {
    cycleId: run, source: 'deribit', asset: 'ETH', scope: 'source', modelVersion: payload.model_version,
    startedAt: old, recordedAt: old, status: 'accepted', diagnostics: {},
  } });
  try {
    const response = await app.inject({ url: '/v1/assets/ETH/options-monitoring', headers: auth });
    assert.equal(response.statusCode, 200, response.body);
    const sources = response.json().data.sources;
    assert.equal(sources[0].collection_state, 'overdue');
    assert.equal(sources[0].data_status, 'stale');
    assert.equal(sources[0].stale_expiries, 1);
    assert.equal(sources[1].collection_state, 'unknown');
    assert.equal(sources[2].collection_state, 'unsupported');
    config.options.assets = ['BTC'];
    const disabled = await app.inject({ url: '/v1/assets/ETH/options-monitoring', headers: auth });
    assert.equal(disabled.json().data.enabled, false);
    assert.ok(disabled.json().data.sources.every((s: any) => s.collection_state === 'disabled'));
  } finally {
    config.options.assets = assets;
    await prisma.optionsCollectionAttempt.delete({ where: { id: attempt.id } });
  }
});

test('monitoring dependency failures return retryable errors and feed existing HTTP metrics', async () => {
  const { optionsQueue } = await import('../src/queue/queues.js');
  const find = prisma.optionsCollectionAttempt.groupBy;
  prisma.optionsCollectionAttempt.groupBy = (async () => { throw new Error('private storage detail'); }) as typeof find;
  try {
    const response = await app.inject({ url: '/v1/assets/BTC/options-monitoring', headers: auth });
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers['retry-after'], '5');
    assert.equal(response.json().error.code, 'OPTIONS_MONITORING_UNAVAILABLE');
    assert.ok(!response.body.includes('private storage'));
  } finally { prisma.optionsCollectionAttempt.groupBy = find; }
  const failure = mock.method(optionsQueue, 'getJobCounts', async () => { throw new Error('private redis detail'); });
  try {
    const response = await app.inject({ url: '/v1/assets/BTC/options-monitoring', headers: auth });
    assert.equal(response.statusCode, 503);
    assert.ok(!response.body.includes('private redis'));
  } finally { failure.mock.restore(); }
  const metrics = await app.inject({ url: '/metrics' });
  assert.equal(metrics.statusCode, 200);
  assert.match(metrics.body, /http_request_duration_seconds_count\{[^}]*status_code="503"[^}]*\}/);
  assert.match(metrics.body, /implied_options_monitoring_up 1/);
  assert.match(metrics.body, /implied_options_fresh_series\{asset="BTC",source="deribit"\} [1-9]/);
});

test('read-only acceptance passes against the assembled API and detects probability corruption', async () => {
  const { runApiAcceptance } = await import('../scripts/lib/api-acceptance.js');
  let corrupt = false;
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(init?.method, 'GET');
    const target = new URL(String(url));
    const response = await app.inject({ method: 'GET', url: target.pathname + target.search,
      headers: Object.fromEntries(new Headers(init?.headers)) });
    const body = response.json();
    if (corrupt && target.pathname.endsWith('/probability') && response.statusCode === 200) body.data.probability = 0.1;
    return new Response(JSON.stringify(body), { status: response.statusCode });
  };
  const settings = { url: 'https://acceptance.example.test', apiKey: auth['x-api-key'] };
  const before = await prisma.optionsDistributionSnapshot.count();
  const report = await runApiAcceptance(settings, fetcher);
  assert.equal(report.status, 'passed', JSON.stringify(report));
  assert.equal(report.checks.length, 10);
  assert.ok(report.selected?.id);
  assert.ok(!JSON.stringify(report).includes(settings.apiKey));
  assert.equal(await prisma.optionsDistributionSnapshot.count(), before);
  corrupt = true;
  const broken = await runApiAcceptance(settings, fetcher);
  assert.equal(broken.status, 'failed');
  assert.equal(broken.checks.at(-1)?.name, 'probability_reproducibility_and_complement');
});

test('overlay contract is authenticated, pinned to recorded identity and numerically consistent', async () => {
  const saved = await prisma.optionsDistributionSnapshot.findFirstOrThrow({ where: { settlementReference: run,
    payload: { path: ['spot_reference', 'timestamp_basis'], equals: 'receipt_only' } },
    orderBy: { recordedAt: 'desc' } });
  const at = new Date().toISOString();
  const url = `/v1/intelligence/BTC/distributions/${saved.id}/overlay?as_of=${encodeURIComponent(at)}`;
  assert.equal((await app.inject({ url })).statusCode, 401);
  const response = await app.inject({ url, headers: auth });
  assert.equal(response.statusCode, 200, response.body);
  const overlay = response.json().data;
  assert.equal(overlay.snapshot.id, saved.id);
  assert.equal(overlay.snapshot.expires_at, saved.expiresAt.toISOString());
  assert.equal(overlay.contract_version, '1');
  const probability = await app.inject({ url: `/v1/intelligence/BTC/distributions/${saved.id}/probability?as_of=${encodeURIComponent(at)}&threshold=${overlay.plot.quantiles.median}&operator=lte`, headers: auth });
  assert.equal(probability.statusCode, 200, probability.body);
  assert.ok(Math.abs(probability.json().data.probability - .5) < 1e-8);
  assert.equal(response.headers['cache-control'], 'private, no-store');
});
