import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { researchFixture } from './helpers/researchFixture.js';
import { verifyFindingArithmetic } from '../src/intelligence/research.js';

const url = new URL(process.env.DATABASE_URL ?? 'postgresql://invalid/invalid');
if (process.env.IMPLIED_INTEGRATION_TEST !== '1' || !url.pathname.endsWith('_test') || !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Explicit local *_test database required.');
if (!process.env.REDIS_URL || !['localhost', '127.0.0.1'].includes(new URL(process.env.REDIS_URL).hostname)) throw new Error('Explicit local test Redis required.');
process.env.AUTH_DISABLED = 'false'; process.env.API_KEYS = ''; process.env.NODE_ENV = 'test';
const run = `research-${randomUUID()}`, keyA = `${run}-a`, keyB = `${run}-b`, free = `${run}-free`;
const fixture = researchFixture(run);
let prisma: PrismaClient, app: FastifyInstance;
const owners: string[] = [];
const request = (method: 'GET' | 'POST', path: string, body?: unknown, key = keyA) =>
  app.inject({ method, url: `/v1/intelligence/BTC/research${path}`, headers: { 'x-api-key': key },
    ...(body ? { payload: body } : {}) });
before(async () => {
  prisma = (await import('../src/lib/prisma.js')).prisma;
  for (const row of [fixture.reference, fixture.current]) {
    await prisma.optionsDistributionSnapshot.create({ data: { ...row, payload: row.payload as any } });
  }
  for (const key of [keyA, keyB, free]) {
    const row = await prisma.apiKey.create({ data: { keyHash: createHash('sha256').update(key).digest('hex'),
      label: run, tier: key === free ? 'FREE' : 'PRO', rateLimitPerMin: 500 } });
    owners.push(row.id);
  }
  app = await (await import('../src/app.js')).buildApp(); await app.ready();
});
after(async () => {
  if (app) await app.close();
  if (prisma) {
    await prisma.researchFinding.deleteMany({ where: { ownerKeyId: { in: owners } } });
    await prisma.optionsCollectionAttempt.deleteMany({ where: { modelVersion: run } });
    await prisma.optionsDistributionSnapshot.deleteMany({ where: { modelVersion: { startsWith: run } } });
    await prisma.apiKey.deleteMany({ where: { label: run } });
    await prisma.$disconnect();
  }
  await (await import('../src/lib/redis.js')).closeRedis();
  await (await import('../src/queue/queues.js')).closeQueues();
});
test('comparison API excludes late arrivals and other models; enforces reporting quality', async () => {
  const { input, current } = fixture;
  const late = structuredClone(current);
  late.id += '-late'; late.observedAt = new Date(current.observedAt.getTime() + 100);
  late.recordedAt = new Date(Date.parse(input.current_cutoff) + 1);
  await prisma.optionsDistributionSnapshot.create({ data: { ...late, payload: late.payload as any } });
  const other = structuredClone(current);
  other.id += '-other'; other.modelVersion += '-other';
  await prisma.optionsDistributionSnapshot.create({ data: { ...other, payload: other.payload as any } });
  const result = await request('POST', '/comparisons', input);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().data.status, 'eligible');
  assert.equal(result.json().data.current.snapshot.id, current.id);
  assert.equal(result.headers['cache-control'], 'private, no-store');
  assert.equal((await request('POST', '/comparisons', input, free)).statusCode, 403);
  assert.equal((await request('POST', '/comparisons', { ...input, current_cutoff: input.reference_cutoff })).statusCode, 400);
  const missing = await request('POST', '/comparisons', { ...input, model_version: 'absent' });
  assert.equal(missing.json().data.change_pp, null);
  const stale = await request('POST', '/comparisons', { ...input,
    reference_cutoff: new Date(Date.parse(input.reference_cutoff) + 200000).toISOString() });
  assert.ok(stale.json().data.reasons.includes('reference:stale'));
});
test('saved evidence survives restart, model changes, source removal and expiry; access is private', async () => {
  // Historical contracts remain publishable when both original cutoffs preceded expiry.
  const historical = researchFixture(`${run}-historical`, Date.now() - 40 * 86400000);
  for (const row of [historical.reference, historical.current]) {
    await prisma.optionsDistributionSnapshot.create({ data: { ...row, payload: row.payload as any } });
  }
  const saved = await request('POST', '/findings', historical.input);
  assert.equal(saved.statusCode, 201, saved.body);
  const finding = saved.json().data;
  assert.equal(finding.comparison.status, 'eligible');
  assert.equal(verifyFindingArithmetic(finding).probabilities_checked, 2);
  assert.equal((await request('GET', `/findings/${finding.id}`, undefined, keyB)).statusCode, 404);
  assert.equal((await request('GET', `/findings/${finding.id}/export`, undefined, keyB)).statusCode, 404);
  assert.equal((await request('GET', '/findings', undefined, keyB)).json().data.findings.length, 0);
  assert.equal((await request('GET', '/findings?limit=1')).json().data.findings[0].id, finding.id);
  await assert.rejects(prisma.researchFinding.update({ where: { id: finding.id }, data: { payload: {} } }));
  await prisma.optionsDistributionSnapshot.deleteMany({ where: { modelVersion: historical.input.model_version } });
  await app.close(); app.metrics.client.register.clear();
  app = await (await import('../src/app.js')).buildApp(); await app.ready();
  assert.deepEqual((await request('GET', `/findings/${finding.id}`)).json().data, finding);
  const json = await request('GET', `/findings/${finding.id}/export?format=json`);
  assert.deepEqual(json.json(), finding);
  assert.equal(verifyFindingArithmetic(json.json()).probabilities_checked, 2);
  for (const format of ['csv', 'markdown']) {
    const exported = await request('GET', `/findings/${finding.id}/export?format=${format}`);
    assert.equal(exported.statusCode, 200);
    assert.ok(exported.body.includes(finding.comparison.note));
    assert.match(String(exported.headers['content-disposition']), /attachment/);
  }
  await prisma.apiKey.update({ where: { id: owners[1] }, data: { active: false } });
  assert.equal((await request('GET', '/findings', undefined, keyB)).statusCode, 401);
});
test('newer rejected collection prevents silent fallback and is frozen as unavailable evidence', async () => {
  const { input } = fixture;
  await prisma.optionsCollectionAttempt.create({ data: { cycleId: run, source: 'deribit', asset: 'BTC',
    scope: 'expiry', modelVersion: run, expiresAt: new Date(input.expires_at),
    settlementReference: input.settlement_reference, observedAt: new Date(input.current_cutoff),
    startedAt: new Date(input.current_cutoff), recordedAt: new Date(input.current_cutoff),
    status: 'rejected', reason: 'fit_failed', diagnostics: {} } });
  const saved = await request('POST', '/findings', input);
  assert.equal(saved.statusCode, 201, saved.body);
  const c = saved.json().data.comparison;
  assert.equal(c.status, 'unavailable'); assert.equal(c.change_pp, null);
  assert.ok(c.reasons.includes('current:collection_rejected'));
  assert.equal(c.current.collection.reason, 'fit_failed');
});
