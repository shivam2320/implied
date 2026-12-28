import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';

const url = new URL(process.env.DATABASE_URL ?? 'postgresql://invalid/invalid');
if (process.env.IMPLIED_INTEGRATION_TEST !== '1' || !url.pathname.endsWith('_test') ||
    !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Explicit local *_test database required.');
if (!process.env.REDIS_URL || !['localhost', '127.0.0.1'].includes(new URL(process.env.REDIS_URL).hostname))
  throw new Error('Explicit local test Redis required.');
process.env.NODE_ENV = 'test'; process.env.AUTH_DISABLED = 'true';
process.env.WORKLOAD_PROFILE = 'btc-research'; process.env.RETENTION_ENABLED = 'true';
process.env.HISTORY_RETENTION_DAYS = '30'; process.env.DATABASE_BUDGET_MB = '0';
const { config } = await import('../src/config/index.js');
const { prisma } = await import('../src/lib/prisma.js');
const { pruneHistory, checkStorageBudget } = await import('../src/lib/retention.js');
const { researchFixture } = await import('./helpers/researchFixture.js');
const { assembleResearch, researchRead } = await import('../src/intelligence/research.js');
const { getResearchFinding, readAt, readManyAt } = await import('../src/intelligence/research.service.js');
const run = `lean-${randomUUID()}`, now = new Date(), old = new Date(now.getTime() - 40 * 86400000);
const fixture = researchFixture(run, now.getTime(), 'deribit', 40 * 24);
after(async () => {
  await prisma.researchFinding.deleteMany({ where: { ownerKeyId: run } });
  await prisma.optionsDistributionSnapshot.deleteMany({ where: { modelVersion: run } });
  await prisma.market.deleteMany({ where: { externalId: { startsWith: run } } });
  await prisma.priceTick.deleteMany({ where: { source: run } });
  await prisma.$disconnect();
  await (await import('../src/lib/redis.js')).closeRedis();
  await (await import('../src/queue/queues.js')).closeQueues();
});

test('lean profile admits BTC research and explicitly rejects disabled workloads', async () => {
  assert.deepEqual(config.options.assets, ['BTC']);
  assert.equal(config.holders.syncEnabled, false);
  assert.equal(config.ingestion.chainlinkTwapEnabled, false);
  const app = await (await import('../src/app.js')).buildApp();
  try {
    for (const path of ['/v1/assets/ETH/options-distributions', '/v1/assets/BTC/sentiment', '/v1/intelligence/BTC/trade']) {
      const response = await app.inject(path);
      assert.equal(response.statusCode, 503, response.body);
      assert.match(response.body, /CAPABILITY_DISABLED/);
    }
    assert.equal((await app.inject('/v1/intelligence/BTC/status')).statusCode, 200);
    assert.equal((await app.inject('/v1/assets/BTC/options-distributions')).statusCode, 200);
    const capabilities = (await app.inject('/system/capabilities')).json().data;
    assert.equal(capabilities.history_retention_days, 30);
    assert.equal((await app.inject({ method: 'POST', url: '/system/ingest' })).statusCode, 404);
  } finally { await app.close(); app.metrics.client.register.clear(); }
});

test('automatic retention removes old evidence, preserves late arrivals, recent data and frozen findings', async () => {
  for (const row of [fixture.reference, fixture.current,
    { ...fixture.snapshotAt(new Date(old.getTime() - 10000).toISOString(), 1, `${run}-late`), recordedAt: now }]) {
    await prisma.optionsDistributionSnapshot.create({ data: { ...row, payload: row.payload as Prisma.InputJsonValue } });
  }
  const comparison = assembleResearch(fixture.input,
    researchRead(fixture.input, fixture.input.reference_cutoff, fixture.reference),
    researchRead(fixture.input, fixture.input.current_cutoff, fixture.current));
  const finding = await prisma.researchFinding.create({
    data: { ownerKeyId: run, payload: comparison as unknown as Prisma.InputJsonValue },
  });
  const frozen = await getResearchFinding(run, finding.id);
  const market = await prisma.market.create({ data: {
    externalId: `${run}-expired`, slug: `${run}-expired`, title: 'Retention fixture',
    expiresAt: old, lastIngestedAt: old, status: 'CLOSED',
  } });
  await prisma.marketSnapshot.create({ data: { marketId: market.id, probability: .5,
    volumeUsd: 1, liquidityUsd: 1, capturedAt: old } });
  await prisma.priceTick.createMany({ data: [old, now].map(at => ({ asset: 'BTC', price: 100, source: run, at })) });
  const dry = await pruneHistory(now);
  assert.ok(dry.rows.OptionsDistributionSnapshot! >= 1);
  assert.ok(await prisma.optionsDistributionSnapshot.findUnique({ where: { id: fixture.reference.id } }));
  await pruneHistory(now, true);
  assert.equal(await prisma.optionsDistributionSnapshot.findUnique({ where: { id: fixture.reference.id } }), null);
  assert.ok(await prisma.optionsDistributionSnapshot.findUnique({ where: { id: fixture.current.id } }));
  assert.ok(await prisma.optionsDistributionSnapshot.findUnique({ where: { id: `${run}-late` } }));
  assert.equal(await prisma.market.findUnique({ where: { id: market.id } }), null);
  assert.equal(await prisma.priceTick.count({ where: { source: run } }), 1);
  assert.deepEqual(await getResearchFinding(run, finding.id), frozen);
  const cutoffs = [fixture.input.reference_cutoff, fixture.input.current_cutoff];
  await prisma.$transaction(async tx => {
    const batched = await readManyAt(tx, fixture.input, cutoffs);
    for (const [index, cutoff] of cutoffs.entries())
      assert.deepEqual(batched[index], await readAt(tx, fixture.input, cutoff));
    assert.deepEqual(batched[0]!.reasons, ['outside_retention_window']);
  });
  await pruneHistory(now, true);
  assert.deepEqual(await getResearchFinding(run, finding.id), frozen);
});

test('storage circuit breaker blocks new work without removing saved evidence', async () => {
  config.databaseBudgetMb = 1;
  try {
    await assert.rejects(checkStorageBudget(), /storage budget reached/i);
    const saved = await prisma.researchFinding.findFirstOrThrow({ where: { ownerKeyId: run } });
    assert.equal((await getResearchFinding(run, saved.id)).id, saved.id);
  } finally { config.databaseBudgetMb = 0; }
});

test('lean discovery only requests terminal BTC ladders', async () => {
  const original = globalThis.fetch, paths: string[] = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input)); paths.push(url.pathname);
    assert.equal(url.pathname, '/public-search');
    return Response.json({ events: [{ markets: [
      { id: 'btc', question: 'Bitcoin above $100,000?', endDate: new Date(Date.now() + 86400000).toISOString() },
      { id: 'eth', question: 'Ethereum above $3,000?', endDate: new Date(Date.now() + 86400000).toISOString() },
    ] }], pagination: { hasMore: false } });
  };
  try {
    const rows = await (await import('../src/ingestion/polymarket.client.js')).getMarketSource().fetchMarkets();
    assert.deepEqual(rows.map(row => row.id), ['btc']);
    assert.deepEqual(paths, ['/public-search']);
  } finally { globalThis.fetch = original; }
});

test('database realized volatility preserves adjacent-return arithmetic and excludes future prices', async () => {
  const { realizedVolFromStoredTicks } = await import('../src/modules/insights/sentimentCore.service.js');
  const { realizedVolFromTicks } = await import('../src/analytics/sentimentCore/liveFeed.js');
  const asset = run, ticks = [100, 102, 99, 103].map((price, i) => ({
    price, at: new Date(now.getTime() - (4 - i) * 3600000), asset, source: run,
  }));
  await prisma.priceTick.createMany({ data: [...ticks, { price: 900, at: new Date(now.getTime() + 86400000), asset, source: run }] });
  const expected = realizedVolFromTicks(ticks, now.getTime())!;
  assert.ok(Math.abs((await realizedVolFromStoredTicks(asset, now))! - expected) < 1e-12);
  assert.equal(await realizedVolFromStoredTicks(`${run}-missing`, now), null);
});
