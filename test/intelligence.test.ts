import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import { spawnSync } from 'node:child_process';
import { buildConstraints } from '../src/analytics/sentimentCore/marketInputs.js';
import { fitInputProvenance } from '../src/analytics/sentimentCore/score.js';
import { validatorCompiler, serializerCompiler } from 'fastify-type-provider-zod';
import { fromOptions, fromPredictionMarket, probability, compare } from '../src/intelligence/distributions.js';
import { history, getDistribution, databaseRead, listSeries } from '../src/intelligence/service.js';
import { intelligenceRoutes } from '../src/intelligence/routes.js';
import { errorHandlerPlugin } from '../src/plugins/errorHandler.js';
import { encodeCursor, decodeCursor, cursorScope } from '../src/intelligence/cursor.js';
import { prisma } from '../src/lib/prisma.js';
import type { ImpliedDistributionSnapshot, OptionsDistributionSnapshot } from '@prisma/client';

const observed = new Date('2026-01-01T00:00:00Z');
const asOf = new Date('2026-01-01T00:01:00Z');
const expiry = new Date('2026-02-01T08:00:00Z');
function option(overrides = {}): OptionsDistributionSnapshot {
  return { id: 'option-1', asset: 'BTC', source: 'deribit', modelVersion: 'test-v1',
    observedAt: observed, recordedAt: observed, expiresAt: expiry, settlementReference: 'test-index:close:USD:v1',
    payload: { source: 'deribit', asset: 'BTC', observed_at: observed.toISOString(), expires_at: expiry.toISOString(),
      settlement_reference: 'test-index:close:USD:v1', model_version: 'test-v1', measure: 'risk_neutral',
      method: 'breeden_litzenberger', spot: 100, forward: 102, discount_factor: 1, assumptions: ['USD risk-neutral measure'],
      distribution: { family: 'positive_lognormal_basis', components: [{ mu: Math.log(100), sigma: 0.2, weight: 1 }] },
      inputs: Array.from({ length: 7 }, (_, i) => ({ instrument: `call-${i}`, strike: 80 + i * 8, type: 'call', bid: 1, ask: 2, observedAt: observed.getTime() })),
      quality: { quote_count: 7, strike_count: 7, rmse_usd: 0.1, extrapolated_probability: 0.1, forward_source: 'exchange',
        oldest_quote_at: observed.toISOString(), rejected_quotes: 0, spread_normalized_rmse: 0.5, strike_min: 80, strike_max: 120 } }, ...overrides };
}
function pm(kinds: Record<string, number> = { ABOVE: 5 }): ImpliedDistributionSnapshot {
  return { ...option(), spot: 100, params: { mu1: Math.log(100), mu2: Math.log(100), sigma1: 0.2, sigma2: 0.2, lambda: 0.5 },
    fitDiagnostics: { constraintKinds: kinds, inputProvenance: { constraints: Object.entries(kinds).flatMap(([kind, n]) => Array.from({ length: n }, (_, i) => ({ kind, market_id: `m-${kind}-${i}`, quote_observed_at: observed.toISOString(), strikes: [100] }))) }, identification: { status: 'identified' }, qualityGate: { status: 'passed' } } } as unknown as ImpliedDistributionSnapshot;
}

test('thresholds reuse CDFs, preserve measure and metadata, complement and decrease with strike', () => {
  for (const row of [fromOptions(option(), asOf), fromPredictionMarket(pm(), asOf)]) {
    const mid = probability(row, 100, 'gt');
    assert.ok(Math.abs(mid.probability - 0.5) < 1e-6);
    assert.ok(Math.abs(mid.probability + probability(row, 100, 'lte').probability - 1) < 1e-6);
    assert.ok(probability(row, 90, 'gt').probability > probability(row, 110, 'gt').probability);
    assert.equal(mid.measure, row.measure);
    assert.equal(mid.expires_at, expiry.toISOString());
    assert.equal(mid.uncertainty.probability_interval, null);
    assert.throws(() => probability(row, NaN, 'gt'));
  }
  assert.equal(fromPredictionMarket(pm(), asOf).measure, 'prediction_market_implied');
  assert.equal(fromOptions(option(), asOf).forward, 102);
  assert.equal(fromOptions(option(), asOf).method, 'breeden_litzenberger');
  assert.ok(probability(fromOptions(option(), asOf), 150, 'gt').quality_flags.includes('threshold_extrapolated'));
});

test('barrier, unidentified and legacy fits cannot provide terminal probabilities', () => {
  for (const kinds of [{ ABOVE: 4, DIP: 1 }, { TOUCH_UP: 5 }, {}]) {
    const row = fromPredictionMarket(pm(kinds), asOf);
    assert.throws(() => probability(row, 100, 'gt'), /usable terminal/);
  }
  const row = pm(); row.fitDiagnostics = null;
  assert.throws(() => probability(fromPredictionMarket(row, asOf), 100, 'gt'));
});

test('freshness is evaluated at requested time and includes oldest quote', () => {
  const row = option();
  assert.ok(!fromOptions(row, asOf).quality.flags.includes('stale'));
  assert.ok(fromOptions(row, new Date('2026-01-01T00:04:00Z')).quality.flags.includes('stale'));
  const payload = row.payload as any;
  payload.quality.oldest_quote_at = '2025-12-31T23:55:00Z';
  assert.ok(fromOptions(row, asOf).quality.flags.includes('stale'));
});

test('comparisons require exact terminal settlement and expiry, source and observation alignment', () => {
  const a = fromOptions(option(), asOf);
  const b = { ...a, id: 'option-2', source: 'delta-global' };
  assert.equal(compare(a, b, 100, 'gt').probability_difference, 0);
  for (const bad of [
    { ...b, event_type: 'mixed_or_unknown' as const },
    { ...b, expires_at: '2026-02-01T09:00:00.000Z' },
    { ...b, settlement_reference: null },
    { ...b, settlement_reference: 'other-index' },
    { ...b, observed_at: '2026-01-01T00:02:00.000Z' },
    { ...b, source: a.source },
    { ...b, quality: { ...b.quality, flags: ['stale'] } },
    fromPredictionMarket(pm(), asOf),
  ]) assert.throws(() => compare(a, bad, 100, 'gt'), /compatible terminal contracts/);
});

test('history pins source/model/expiry and both times, returns stable bounded pages without live fitting', async () => {
  const original = prisma.optionsDistributionSnapshot.findMany;
  const calls: any[] = [];
  prisma.optionsDistributionSnapshot.findMany = (async (args: any) => { calls.push(args); return [option(), option({ id: 'option-2' })]; }) as typeof original;
  try {
    const data = await history({ source: 'deribit', expires_at: expiry.toISOString(), model_version: 'test-v1', as_of: asOf.toISOString(), limit: 1, offset: 0 });
    assert.equal(data.distributions.length, 1);
    assert.equal(data.next_offset, 1);
    assert.deepEqual(calls[0].where, { source: 'deribit', asset: 'BTC', expiresAt: expiry, modelVersion: 'test-v1', observedAt: { lte: asOf }, recordedAt: { lte: asOf } });
    assert.deepEqual(calls[0].orderBy, [{ observedAt: 'desc' }, { id: 'desc' }]);
    assert.equal(calls[0].take, 2);
  } finally { prisma.optionsDistributionSnapshot.findMany = original; }
});

test('lookup excludes rows not available at as_of, even if their observation was earlier', async () => {
  const originals = [prisma.optionsDistributionSnapshot.findFirst, prisma.impliedDistributionSnapshot.findFirst];
  const queries: any[] = [];
  const read = async (args: any) => { queries.push(args); return null; };
  prisma.optionsDistributionSnapshot.findFirst = read as any;
  prisma.impliedDistributionSnapshot.findFirst = read as any;
  try {
    await assert.rejects(getDistribution('late-backfill', asOf.toISOString()), /not found/);
    assert.equal(queries.length, 2);
    for (const q of queries) assert.deepEqual(q.where, { id: 'late-backfill', asset: 'BTC', observedAt: { lte: asOf }, recordedAt: { lte: asOf } });
  } finally {
    prisma.optionsDistributionSnapshot.findFirst = originals[0] as any;
    prisma.impliedDistributionSnapshot.findFirst = originals[1] as any;
  }
});

test('BTC API validates requests, serves snapshot probabilities and rejects incompatible comparisons', async () => {
  const find = prisma.optionsDistributionSnapshot.findFirst;
  const findPM = prisma.impliedDistributionSnapshot.findFirst;
  prisma.optionsDistributionSnapshot.findFirst = (async ({ where }: any) => {
    if (where.id === 'missing') return null;
    const row = option({ id: where.id });
    if (where.id === 'b') {
      row.source = 'delta-global'; row.settlementReference = 'different-index';
      (row.payload as any).source = row.source; (row.payload as any).settlement_reference = row.settlementReference;
    }
    return row;
  }) as typeof find;
  prisma.impliedDistributionSnapshot.findFirst = (async () => null) as typeof findPM;
  const app = Fastify();
  app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
  await app.register(errorHandlerPlugin); await app.register(intelligenceRoutes, { prefix: '/v1' });
  const path = '/v1/intelligence/BTC';
  const q = `as_of=${encodeURIComponent(asOf.toISOString())}`;
  try {
    for (const query of ['', `${q}&threshold=NaN&operator=gt`, `${q}&threshold=-1&operator=gt`, `${q}&threshold=100&operator=touch`, `${q}&threshold=100&operator=gt&extra=x`, 'as_of=2999-01-01T00:00:00Z&threshold=100&operator=gt']) {
      assert.equal((await app.inject(`${path}/distributions/a/probability?${query}`)).statusCode, 400);
    }
    const response = await app.inject(`${path}/distributions/a/probability?${q}&threshold=100&operator=gt`);
    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().data.measure, 'risk_neutral');
    assert.ok(Math.abs(response.json().data.probability - 0.5) < 1e-6);
    assert.equal((await app.inject(`${path}/distributions/missing?${q}`)).statusCode, 404);
    const comparison = await app.inject(`${path}/comparison?${q}&left=a&right=b&threshold=100&operator=gt`);
    assert.equal(comparison.statusCode, 422);
    assert.equal(comparison.json().error.code, 'INCOMPATIBLE_CONTRACTS');
    assert.equal((await app.inject('/v1/intelligence/ETH/distributions')).statusCode, 404);
    assert.equal((await app.inject(`${path}/distributions?${q}&source=deribit&expires_at=${expiry.toISOString()}&model_version=test-v1&limit=101`)).statusCode, 400);
    prisma.optionsDistributionSnapshot.findFirst = (async () => { throw Object.assign(new Error('private database connection'), { code: 'P1001' }); }) as typeof find;
    const outage = await app.inject(`${path}/distributions/a?${q}`);
    assert.equal(outage.statusCode, 503);
    assert.equal(outage.headers['retry-after'], '5');
    assert.equal(outage.json().error.code, 'DISTRIBUTIONS_UNAVAILABLE');
    assert.ok(!outage.body.includes('private database'));
  } finally { prisma.optionsDistributionSnapshot.findFirst = find; prisma.impliedDistributionSnapshot.findFirst = findPM; await app.close(); }
});


test('invalid persisted parameters and contradictory metadata fail closed', () => {
  for (const mutate of [
    (p: any) => { p.distribution.components[0].weight = 0.5; },
    (p: any) => { p.distribution.components[0].sigma = -1; },
    (p: any) => { p.distribution.components[0].mu = 1000; },
    (p: any) => { p.source = 'delta-global'; },
    (p: any) => { p.model_version = 'wrong'; },
    (p: any) => { p.quality.oldest_quote_at = 'invalid'; },
    (p: any) => { p.measure = 'physical'; },
  ]) {
    const row = option(); mutate(row.payload);
    assert.throws(() => fromOptions(row, asOf), (e: any) => e.code === 'INVALID_DISTRIBUTION');
  }
  const prediction = pm(); prediction.params = { mu1: 1, mu2: 1, sigma1: 0, sigma2: 1, lambda: 2 };
  assert.throws(() => fromPredictionMarket(prediction, asOf));
});

test('future quotes and failed option quality cannot produce probabilities', () => {
  for (const mutate of [
    (p: any) => { p.inputs[0].observedAt = asOf.getTime() + 1; },
    (p: any) => { p.quality.spread_normalized_rmse = 4; },
    (p: any) => { p.quality.strike_count = 2; },
  ]) {
    const row = option(); mutate(row.payload);
    assert.throws(() => probability(fromOptions(row, asOf), 100, 'gt'), /usable terminal/);
  }
});

test('deep upper-tail survival stays positive where subtraction loses precision', () => {
  const record = fromOptions(option(), asOf);
  const tail = probability(record, Math.exp(Math.log(100) + 0.2 * 9), 'gt').probability;
  assert.ok(tail > 1e-20 && tail < 1e-18, String(tail));
});

test('cursor cannot be reused across filters and refuses malformed payloads', () => {
  const scope = cursorScope({ source: 'deribit', expires_at: expiry.toISOString(), model_version: 'test-v1', as_of: asOf.toISOString() });
  const cursor = encodeCursor(scope, observed.toISOString(), 'last-id');
  assert.equal(decodeCursor(cursor, scope).id, 'last-id');
  assert.throws(() => decodeCursor(cursor, 'different'), /same source/);
  for (const bad of ['!', 'a'.repeat(3000), Buffer.from('{}').toString('base64url')]) assert.throws(() => decodeCursor(bad, scope));
});

test('storage outages have a retryable public error without connection details', async () => {
  await assert.rejects(databaseRead(async () => { throw Object.assign(new Error('private connection details'), { code: 'P2024' }); }),
    (e: any) => e.statusCode === 503 && e.code === 'DISTRIBUTIONS_UNAVAILABLE' && !e.message.includes('private'));
});


test('production refuses authentication bypass at startup', () => {
  const result = spawnSync(process.execPath, ['--import', 'tsx', '-e', 'import("./src/config/index.ts")'], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8', env: { ...process.env, NODE_ENV: 'production', AUTH_DISABLED: 'true' },
  });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Authentication cannot be disabled in production/);
});

test('new ladder input provenance freezes the original contract rules and expiry', () => {
  const now = Date.now();
  const rules = 'Resolves Yes if the terminal price is above $110.';
  const constraints = buildConstraints({ asset: 'BTC', spot: 100, nowMs: now, rawMarkets: [{
    marketId: 'metadata-fixture', title: 'Bitcoin above $110?', description: rules, expiryMs: now + 7 * 86400000,
    book: { bestBid: 0.3, bestAsk: 0.31, depthWithin1cUsd: 10000, lastUpdateMs: now, oiUsd: 0 },
  }] });
  assert.equal(constraints.length, 1);
  const provenance = fitInputProvenance(constraints, now);
  assert.equal(provenance.constraints[0]!.contract_metadata?.ruleText, rules);
  assert.equal(provenance.constraints[0]!.contract_metadata?.expiresAt, new Date(now + 7 * 86400000).toISOString());
});


test('series discovery pins source and availability time, pages models and filters exact expiry', async () => {
  const originals = [prisma.optionsDistributionSnapshot.groupBy, prisma.impliedDistributionSnapshot.groupBy];
  const calls: any[] = [];
  const grouped = Array.from({ length: 51 }, (_, i) => ({ expiresAt: expiry, modelVersion: `v${i}`, _max: { observedAt: observed }, _count: { _all: 2 } }));
  const mock = async (args: any) => { calls.push(args); return grouped; };
  prisma.optionsDistributionSnapshot.groupBy = mock as any;
  prisma.impliedDistributionSnapshot.groupBy = mock as any;
  const app = Fastify(); app.setValidatorCompiler(validatorCompiler); app.setSerializerCompiler(serializerCompiler);
  await app.register(errorHandlerPlugin); await app.register(intelligenceRoutes, { prefix: '/v1' });
  try {
    const result = await listSeries({ source: 'deribit', as_of: asOf.toISOString(), expires_at: expiry.toISOString(), offset: 50 });
    assert.equal(result.series.length, 50); assert.equal(result.next_offset, 100);
    assert.equal(result.series[0]!.snapshots, 2);
    assert.deepEqual(calls[0].where, { asset: 'BTC', source: 'deribit', expiresAt: expiry, observedAt: { lte: asOf }, recordedAt: { lte: asOf } });
    assert.equal(calls[0].skip, 50); assert.equal(calls[0].take, 51);
    await listSeries({ source: 'polymarket', as_of: asOf.toISOString(), offset: 0 });
    assert.deepEqual(calls[1].where.expiresAt, { not: null });
    const url = `/v1/intelligence/BTC/series?source=derive&as_of=${encodeURIComponent(asOf.toISOString())}`;
    assert.equal((await app.inject(url)).statusCode, 200);
    for (const suffix of ['&expires_at=invalid', '&offset=-1', '&extra=bad']) assert.equal((await app.inject(url + suffix)).statusCode, 400);
    assert.equal((await app.inject('/v1/intelligence/BTC/series?source=deribit&as_of=2999-01-01T00:00:00Z')).statusCode, 400);
  } finally {
    prisma.optionsDistributionSnapshot.groupBy = originals[0] as any;
    prisma.impliedDistributionSnapshot.groupBy = originals[1] as any;
    await app.close();
  }
});
