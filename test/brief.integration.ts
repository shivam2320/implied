import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import type { PrismaClient } from '@prisma/client';
const url = new URL(process.env.DATABASE_URL ?? 'postgresql://invalid/invalid');
if (process.env.IMPLIED_INTEGRATION_TEST !== '1' || !url.pathname.endsWith('_test') || !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Explicit local *_test database required.');
if (!process.env.REDIS_URL || !['localhost', '127.0.0.1'].includes(new URL(process.env.REDIS_URL).hostname)) throw new Error('Explicit local test Redis required.');
process.env.AUTH_DISABLED = 'true'; process.env.NODE_ENV = 'test';
const run = `brief-${randomUUID()}`, at = Date.now() - 2000, expiry = at + 30 * 86400000;
let prisma: PrismaClient, app: FastifyInstance, current: string, baseline: string;
before(async () => {
  prisma = (await import('../src/lib/prisma.js')).prisma;
  const { fitOptionsDistribution } = await import('../src/options/distribution.js');
  const { blackPrice } = await import('../src/options/volatility.js');
  async function insert(observed: number, recorded: number, vol: number) {
    const years = (expiry - observed) / (365 * 86400000);
    const quotes = Array.from({ length: 25 }, (_, i) => 70 + i * 2.5).flatMap((strike) => (['call', 'put'] as const).map((type) => {
      const mid = blackPrice(100, strike, years, vol, 1, type === 'put');
      return { instrument: `${type}-${strike}`, strike, type, observedAt: observed - 1000, bid: mid * .98, ask: mid * 1.02 };
    }));
    const fit = fitOptionsDistribution({ source: 'deribit', asset: 'BTC', observedAt: observed, expiresAt: expiry, spot: 100, forward: 100, discountFactor: 1, settlementReference: run, quotes });
    assert.ok(fit); fit.model_version = run;
    return prisma.optionsDistributionSnapshot.create({ data: { source: 'deribit', asset: 'BTC', expiresAt: new Date(expiry), observedAt: new Date(observed), recordedAt: new Date(recorded), settlementReference: run, modelVersion: run, payload: JSON.parse(JSON.stringify(fit)) } });
  }
  baseline = (await insert(at - 3600000 - 20000, at - 3600000 - 19000, .4)).id;
  current = (await insert(at - 20000, at - 19000, .5)).id;
  await insert(at - 3600000 - 5000, at - 10000, .8); // Backfilled later: forbidden at reference cutoff.
  await insert(at - 5000, at + 60000, .9); // Not yet recorded at current cutoff.
  app = await (await import('../src/app.js')).buildApp(); await app.ready();
});
after(async () => {
  if (app) await app.close();
  if (prisma) { await prisma.optionsCollectionAttempt.deleteMany({ where: { modelVersion: run } }); await prisma.optionsDistributionSnapshot.deleteMany({ where: { modelVersion: run } }); await prisma.$disconnect(); }
  await (await import('../src/lib/redis.js')).closeRedis(); await (await import('../src/queue/queues.js')).closeQueues();
});
const get = (time = at, hours = 1) => app.inject({ method: 'GET', url: `/v1/intelligence/BTC/brief?source=deribit&as_of=${encodeURIComponent(new Date(time).toISOString())}&lookback_hours=${hours}` });
test('research brief preserves point-in-time cutoffs and exact history; verifies numeric change', async () => {
  const res = await get(); assert.equal(res.statusCode, 200, res.body);
  const data = res.json().data, row = data.rows.find((r: any) => r.model_version === run);
  assert.equal(row.id, current); assert.equal(row.reference.id, baseline);
  assert.ok(Math.abs(row.metrics.atm_iv - .5) < 1e-7);
  assert.ok(Math.abs(row.changes.atm_change_vp - 10) < 1e-5);
  assert.ok(row.metrics.points.every((p: any) => p.observed_at <= row.observed_at));
  assert.equal(res.headers['cache-control'], 'private, no-store');
});
test('missing history and stale inputs remain unavailable; query validation rejects unsupported cutoffs', async () => {
  const missing = (await get(at, 24)).json().data.rows.find((r: any) => r.model_version === run);
  assert.equal(missing.reference, null); assert.equal(missing.changes.atm_change_vp, null);
  const stale = (await get(at - 4 * 60000)).json().data.rows.find((r: any) => r.model_version === run);
  assert.equal(stale.metrics.atm_iv, null); assert.ok(stale.flags.includes('stale'));
  assert.equal((await get(at, 2)).statusCode, 400);
  assert.equal((await get(Date.now() + 60000)).statusCode, 400);
});
test('trade preview returns the exact expiry and recorded spot history without future rows', async () => {
  const res=await app.inject({method:'GET',url:`/v1/intelligence/BTC/trade?source=deribit&expires_at=${encodeURIComponent(new Date(expiry).toISOString())}`});
  assert.equal(res.statusCode,200,res.body);
  const data=res.json().data;
  assert.equal(data.record.id,current);
  assert.equal(data.record.expires_at,new Date(expiry).toISOString());
  assert.ok(data.prices.length>0);
  assert.ok(data.prices.every((p:any)=>p.at<=data.as_of && Number.isFinite(p.price)));
  assert.ok(data.expiries.every((e:any)=>e.expires_at>data.as_of));
  assert.equal(res.headers['cache-control'],'private, no-store');
  assert.equal((await app.inject({method:'GET',url:'/v1/intelligence/BTC/trade?source=polymarket'})).statusCode,400);
  assert.equal((await app.inject({method:'GET',url:'/v1/intelligence/BTC/trade?source=deribit&expires_at=2039-01-01T00:00:00.000Z'})).statusCode,404);
});
test('same-day rejected expiries remain selectable without fabricating fits or looking ahead', async () => {
  const near = new Date(at + 3600000);
  const base = { cycleId: run, source: 'deribit', asset: 'BTC', scope: 'expiry', modelVersion: run,
    expiresAt: near, settlementReference: run, startedAt: new Date(at - 2000), observedAt: new Date(at - 2000), diagnostics: {} };
  await prisma.optionsCollectionAttempt.createMany({ data: [
    { ...base, recordedAt: new Date(at - 1000), status: 'rejected', reason: 'insufficient_strike_coverage' },
    { ...base, recordedAt: new Date(at + 1000), status: 'accepted' },
  ] });
  const response = await get();
  assert.equal(response.statusCode, 200, response.body);
  const data = response.json().data;
  const selection = data.selections.find((r: any) => r.model_version === run && r.expires_at === near.toISOString());
  assert.equal(selection.collection_reason, 'insufficient_strike_coverage');
  assert.equal(data.rows.some((r: any) => r.expires_at === near.toISOString()), false);
});
