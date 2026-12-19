import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { validatorCompiler, serializerCompiler } from 'fastify-type-provider-zod';
import { optionsRoutes } from '../src/options/options.routes.js';
import { runOptionsDistributionCycle } from '../src/options/options.service.js';
import { prisma } from '../src/lib/prisma.js';
import { OptionsExchangeClient } from '../src/options/exchanges.js';
import { optionsCallPrice, OPTIONS_MODEL_VERSION } from '../src/options/distribution.js';
import type { OptionChain } from '../src/options/types.js';

test('options API validates source/expiry and scopes reads by source, model, asset and settlement', async () => {
  const reads: any[] = [];
  const find = prisma.optionsDistributionSnapshot.findMany;
  prisma.optionsDistributionSnapshot.findMany = (async (args: any) => { reads.push(args); return []; }) as typeof find;
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  await app.register(optionsRoutes, { prefix: '/v1' });
  try {
    assert.equal((await app.inject('/v1/assets/BTC/options-distributions?source=unknown')).statusCode, 400);
    assert.equal((await app.inject('/v1/assets/BTC/options-distributions?expires_at=tomorrow')).statusCode, 400);
    assert.equal(reads.length, 0);
    const expiry = new Date(Date.now() + 86_400_000).toISOString();
    const response = await app.inject(`/v1/assets/BTC/options-distributions?source=deribit&expires_at=${encodeURIComponent(expiry)}`);
    assert.equal(response.statusCode, 200, response.body);
    assert.deepEqual(response.json().data.distributions, []);
    assert.equal(response.json().data.availability, 'unavailable');
    assert.equal(reads[0].where.asset, 'BTC');
    assert.equal(reads[0].where.source, 'deribit');
    assert.equal(reads[0].where.modelVersion, OPTIONS_MODEL_VERSION);
    assert.equal(reads[0].where.expiresAt.equals.toISOString(), expiry);
    assert.deepEqual(reads[0].distinct, ['source', 'expiresAt', 'settlementReference']);
    assert.equal((await app.inject('/v1/assets/BTC/options-distributions?source=derive')).statusCode, 200);
    assert.equal(reads[1].where.source, 'derive');
    assert.equal((await app.inject('/v1/assets/BTC/options-distributions?source=paradex')).statusCode, 200);
    assert.equal(reads[2].where.source, 'paradex');
  } finally { prisma.optionsDistributionSnapshot.findMany = find; await app.close(); }
});

test('a Deribit outage still allows Delta fits to be persisted with source identity', async () => {
  const now = Date.now();
  const components = [{ mu: Math.log(100) - 0.02, sigma: 0.2, weight: 1 }];
  const chain: OptionChain = { source: 'delta-india', asset: 'BTC', observedAt: now, expiresAt: now + 30 * 86_400_000,
    spot: 100, forward: 100, discountFactor: 1, settlementReference: 'delta-index',
    quotes: Array.from({ length: 21 }, (_, i) => 60 + i * 4).flatMap((strike) => (['call', 'put'] as const).map((type) => {
      const call = optionsCallPrice(strike, components), price = type === 'call' ? call : call - 100 + strike;
      return { strike, type, instrument: `${type}-${strike}`, observedAt: now, bid: Math.max(0.0001, price - 0.04), ask: price + 0.04 };
    })) };
  const deribit = mock.method(OptionsExchangeClient.prototype, 'deribit', async () => { throw new Error('venue unavailable'); });
  const paradex = mock.method(OptionsExchangeClient.prototype, 'paradex', async () => []);
  const derive = mock.method(OptionsExchangeClient.prototype, 'derive', async () => []);
  const delta = mock.method(OptionsExchangeClient.prototype, 'delta', async (asset: string) => [{ ...chain, asset }]);
  const batches: any[] = [];
  const persist = prisma.optionsDistributionSnapshot.createMany;
  const transaction = prisma.$transaction, record = prisma.optionsCollectionAttempt.createMany;
  const attempts: any[] = [];
  prisma.$transaction = (async (fn: any) => fn(prisma)) as typeof transaction;
  prisma.optionsCollectionAttempt.createMany = (async ({ data }: any) => { attempts.push(...data); return { count: data.length }; }) as typeof record;
  prisma.optionsDistributionSnapshot.createMany = (async (args: any) => { batches.push(args.data); return { count: args.data.length }; }) as typeof persist;
  try {
    await runOptionsDistributionCycle();
    assert.ok(batches.length > 0);
    for (const batch of batches) {
      assert.equal(batch[0].source, 'delta-india');
      assert.equal(batch[0].settlementReference, 'delta-index');
      assert.equal(batch[0].modelVersion, OPTIONS_MODEL_VERSION);
      assert.equal(batch[0].payload.method, 'breeden_litzenberger');
      assert.ok(batch[0].payload.inputs.length >= 7);
    }
    assert.ok(attempts.some((attempt) => attempt.source === 'deribit' && attempt.reason === 'feed_unavailable'));
    assert.ok(attempts.some((attempt) => attempt.source === 'delta-india' && attempt.scope === 'expiry' && attempt.status === 'accepted'));
  } finally {
    deribit.mock.restore(); delta.mock.restore(); derive.mock.restore(); paradex.mock.restore();
    prisma.optionsDistributionSnapshot.createMany = persist;
    prisma.optionsCollectionAttempt.createMany = record; prisma.$transaction = transaction;
  }
});
