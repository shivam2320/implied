import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
const url = new URL(process.env.DATABASE_URL ?? 'postgresql://invalid/invalid');
if (process.env.IMPLIED_INTEGRATION_TEST !== '1' || !url.pathname.endsWith('_test') || !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Explicit local *_test database required.');
if (!process.env.REDIS_URL || !['localhost', '127.0.0.1'].includes(new URL(process.env.REDIS_URL).hostname)) throw new Error('Explicit local test Redis required.');
process.env.AUTH_DISABLED = 'false'; process.env.API_KEYS = ''; process.env.NODE_ENV = 'test';
const run = `pilot-${randomUUID()}`, keyA = `${run}-a`, keyB = `${run}-b`, expired = `${run}-expired`, free = `${run}-free`;
let prisma: PrismaClient, app: FastifyInstance, snapshotId: string, ownerA: string, ownerB: string;
let payload: any;
const expiry = new Date(Date.now() + 10 * 86_400_000);
const request = (method: 'GET' | 'POST' | 'DELETE', path: string, key = keyA, body?: any) => app.inject({ method, url: `/v1/pilot/monitors${path}`, headers: { 'x-api-key': key }, ...(body ? { payload: body } : {}) });
async function waitForDatabaseClock() {
  const [clock] = await prisma.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
  const delay = Math.max(0, clock!.now.getTime() - Date.now() + 2);
  assert.ok(delay < 5000);
  if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
}
before(async () => {
  prisma = (await import('../src/lib/prisma.js')).prisma;
  const { fitOptionsDistribution, optionsCallPrice } = await import('../src/options/distribution.js');
  const at = Date.now() - 20_000, components = [{ mu: Math.log(100) - .02, sigma: .2, weight: 1 }];
  const quotes = Array.from({ length: 21 }, (_, i) => 60 + i * 4).flatMap((strike) => (['call', 'put'] as const).map((type) => {
    const c = optionsCallPrice(strike, components), price = type === 'call' ? c : c - 100 + strike;
    return { strike, type, instrument: `${type}-${strike}`, observedAt: at, bid: Math.max(.0001, price - .04), ask: price + .04 };
  }));
  const fit = fitOptionsDistribution({ source: 'deribit', asset: 'BTC', observedAt: at, expiresAt: expiry.getTime(), spot: 100, forward: 100, discountFactor: 1, settlementReference: run, quotes });
  assert.ok(fit); payload = { ...fit, model_version: run };
  const snapshot = await prisma.optionsDistributionSnapshot.create({ data: { source: 'deribit', asset: 'BTC', expiresAt: expiry, observedAt: new Date(at), settlementReference: run, modelVersion: run, payload } });
  snapshotId = snapshot.id;
  for (const [key, tier] of [[keyA, 'PRO'], [keyB, 'PRO'], [expired, 'PRO'], [free, 'FREE']] as const) {
    const row = await prisma.apiKey.create({ data: { keyHash: createHash('sha256').update(key).digest('hex'), label: run, tier, rateLimitPerMin: 500, expiresAt: key === expired ? new Date(Date.now() - 1000) : null } });
    if (key === keyA) ownerA = row.id; if (key === keyB) ownerB = row.id;
  }
  app = await (await import('../src/app.js')).buildApp(); await app.ready();
  await waitForDatabaseClock();
});
after(async () => {
  if (app) await app.close();
  if (prisma) {
    await prisma.pilotMonitor.deleteMany({ where: { ownerKeyId: { in: [ownerA, ownerB].filter(Boolean) } } });
    await prisma.optionsDistributionSnapshot.deleteMany({ where: { modelVersion: run } });
    await prisma.apiKey.deleteMany({ where: { label: run } });
    await prisma.$disconnect();
  }
  await (await import('../src/lib/redis.js')).closeRedis();
  await (await import('../src/queue/queues.js')).closeQueues();
});
test('pilot creation, persistence, private ownership, validation, reset and removal use real storage', async () => {
  const input = { distribution_id: snapshotId, threshold: 100, operator: 'gt', change_pp: 2 };
  assert.equal((await request('GET', '', expired)).statusCode, 401);
  assert.equal((await request('GET', '', free)).statusCode, 403);
  assert.equal((await request('POST', '', keyA, { ...input, change_pp: -1 })).statusCode, 400);
  const created = await request('POST', '', keyA, input);
  assert.equal(created.statusCode, 201, created.body);
  const monitor = created.json().data;
  assert.equal(monitor.status, 'watching');
  assert.equal(monitor.change_pp, 0);
  assert.equal((await request('POST', '', keyA, input)).statusCode, 409);
  assert.equal((await request('GET', '')).json().data.monitors.length, 1);
  assert.equal((await request('GET', '', keyB)).json().data.monitors.length, 0);
  assert.equal((await request('DELETE', `/${monitor.id}`, keyB)).statusCode, 404);
  assert.equal((await request('POST', `/${monitor.id}/reset`, keyB)).statusCode, 404);
  // Recreate the application to ensure data is not held in a process-local map.
  await app.close(); app.metrics.client.register.clear(); app = await (await import('../src/app.js')).buildApp(); await app.ready();
  assert.equal((await request('GET', '')).json().data.monitors[0].id, monitor.id);
  assert.equal((await request('POST', `/${monitor.id}/reset`)).statusCode, 200);
  assert.equal((await request('DELETE', `/${monitor.id}`)).statusCode, 200);
  assert.equal((await request('GET', '')).json().data.monitors.length, 0);
});
test('stale observations cannot start a live monitor and key revocation stops access', async () => {
  const at = new Date(Date.now() - 600_000);
  const row = await prisma.optionsDistributionSnapshot.create({ data: { source: 'deribit', asset: 'BTC', expiresAt: expiry,
    observedAt: at, settlementReference: run, modelVersion: run,
    payload: { ...payload, observed_at: at.toISOString(), quality: { ...payload.quality, oldest_quote_at: at.toISOString() }, inputs: payload.inputs.map((q: any) => ({ ...q, observedAt: at.getTime() })) } } });
  await waitForDatabaseClock();
  const result = await request('POST', '', keyA, { distribution_id: row.id, threshold: 100, operator: 'gt', change_pp: 2 });
  assert.equal(result.statusCode, 422, result.body);
  await prisma.apiKey.update({ where: { id: ownerB }, data: { active: false, revokedAt: new Date() } });
  assert.equal((await request('GET', '', keyB)).statusCode, 401);
});
