import { after, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { prisma } from '../src/lib/prisma.js';
import { config } from '../src/config/index.js';
import { authPlugin } from '../src/plugins/auth.js';

after(async () => { await prisma.$disconnect(); });

test('authentication throttles activity writes but immediately observes revocation', async () => {
  const disabled = config.auth.disabled;
  config.auth.disabled = false;
  const row = { id: 'activity-test', active: true, revokedAt: null as Date | null,
    expiresAt: null, tier: 'PRO', rateLimitPerMin: 30, lastUsedAt: new Date() };
  const originalFind = prisma.apiKey.findUnique, originalUpdate = prisma.apiKey.updateMany;
  const find = mock.fn(async () => row);
  const update = mock.fn(async () => ({ count: 1 }));
  prisma.apiKey.findUnique = find as unknown as typeof originalFind;
  prisma.apiKey.updateMany = update as unknown as typeof originalUpdate;
  const app = Fastify();
  await app.register(authPlugin);
  app.get('/private', async req => req.auth);
  const headers = { 'x-api-key': 'activity-test-only-key' };
  try {
    assert.equal((await app.inject({ url: '/private', headers })).statusCode, 200);
    assert.equal(update.mock.callCount(), 0);
    row.lastUsedAt = new Date(Date.now() - 120_000);
    assert.equal((await app.inject({ url: '/private', headers })).statusCode, 200);
    assert.equal(update.mock.callCount(), 1);
    row.revokedAt = new Date();
    assert.equal((await app.inject({ url: '/private', headers })).statusCode, 401);
    assert.equal(find.mock.callCount(), 3);
    assert.equal(update.mock.callCount(), 1);
  } finally {
    await app.close();
    prisma.apiKey.findUnique = originalFind; prisma.apiKey.updateMany = originalUpdate;
    config.auth.disabled = disabled;
  }
});
