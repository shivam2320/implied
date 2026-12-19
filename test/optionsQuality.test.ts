import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { OptionsDistributionSnapshot, Prisma } from '@prisma/client';
import { evaluateOptionsDistribution, fitOptionsDistribution, optionsCdf } from '../src/options/distribution.js';
import { validateOptionsSnapshot } from '../src/options/validation.js';
import { fromOptions, probability } from '../src/intelligence/distributions.js';
import { getOptionsDistributions } from '../src/options/options.service.js';
import { prisma } from '../src/lib/prisma.js';
import { optionsFixture } from './helpers/optionsFixture.js';

function snapshot(): OptionsDistributionSnapshot {
  const fit = fitOptionsDistribution(optionsFixture())!;
  return { id: 'quality-test', source: fit.source, asset: fit.asset, modelVersion: fit.model_version,
    observedAt: new Date(fit.observed_at), recordedAt: new Date(fit.observed_at),
    expiresAt: new Date(fit.expires_at), settlementReference: fit.settlement_reference,
    payload: fit as unknown as Prisma.JsonValue };
}

test('fit rejection diagnostics distinguish stale/future quotes, coverage, forward and poor repricing', () => {
  const stale = optionsFixture(); stale.quotes.forEach((q) => q.observedAt -= 180_001);
  const staleResult = evaluateOptionsDistribution(stale);
  assert.equal(staleResult.reason, 'no_usable_quotes');
  assert.equal(staleResult.diagnostics.quote_rejections.stale_quote, stale.quotes.length);
  assert.equal(staleResult.fit, null);
  const future = optionsFixture(); future.quotes.forEach((q) => q.observedAt++);
  assert.equal(evaluateOptionsDistribution(future).diagnostics.quote_rejections.future_quote, future.quotes.length);
  const sparse = optionsFixture(); sparse.quotes = sparse.quotes.slice(0, 6);
  assert.equal(evaluateOptionsDistribution(sparse).reason, 'insufficient_strike_coverage');
  const forward = optionsFixture(); forward.forward = 1000;
  assert.equal(evaluateOptionsDistribution(forward).reason, 'invalid_forward');
  const expired = optionsFixture(); expired.expiresAt = expired.observedAt;
  assert.equal(evaluateOptionsDistribution(expired).reason, 'invalid_chain');
  const bad = optionsFixture(); bad.quotes.forEach((q) => { q.bid = 39; q.ask = 40; });
  const badFit = evaluateOptionsDistribution(bad);
  assert.equal(badFit.reason, 'poor_fit');
  assert.ok(Number.isFinite(badFit.diagnostics.rmse_usd));
});

test('accepted fit diagnostics preserve inputs and the existing fitter result', () => {
  const chain = optionsFixture();
  const result = evaluateOptionsDistribution(chain);
  assert.ok(result.fit);
  assert.equal(result.reason, null);
  assert.deepEqual(result.fit, fitOptionsDistribution(chain));
  assert.equal(result.diagnostics.usable_quotes, result.fit.inputs.length);
  assert.equal(result.diagnostics.distinct_strikes, result.fit.quality.strike_count);
});

test('latest and historical reads share freshness, flags and analytical probabilities', async () => {
  const row = snapshot(), find = prisma.optionsDistributionSnapshot.findMany;
  prisma.optionsDistributionSnapshot.findMany = (async () => [row]) as typeof find;
  try {
    const current = fromOptions(row, new Date());
    const latest = await getOptionsDistributions('BTC', 'deribit');
    assert.equal(latest.distributions.length, 1);
    const curve = latest.distributions[0]!;
    assert.equal(curve.id, row.id);
    assert.deepEqual(curve.quality_flags, current.quality.flags);
    for (const point of curve.distribution.points.filter((_, i) => i % 40 === 0)) {
      assert.ok(Math.abs(point.cumulative - probability(current, point.price, 'lte').probability) < 1e-12);
    }
    // An older ITM audit input is still an input: neither endpoint may ignore it.
    (row.payload as any).inputs[0].observedAt = Date.now() - 180_001;
    assert.ok(fromOptions(row, new Date()).quality.flags.includes('stale'));
    const stale = await getOptionsDistributions('BTC', 'deribit');
    assert.equal(stale.distributions[0]!.availability, 'stale');
    assert.equal(stale.sources[0]!.status, 'stale');
    assert.equal(stale.availability, 'unavailable');
  } finally { prisma.optionsDistributionSnapshot.findMany = find; }
});

test('corrupt identity and unusable fits are withheld consistently without poisoning another expiry', async () => {
  const healthy = snapshot(), find = prisma.optionsDistributionSnapshot.findMany;
  try {
    for (const [mutate, status] of [
      [(p: any) => { p.distribution.components[0].weight = 0; }, 'invalid'],
      [(p: any) => { p.asset = 'ETH'; }, 'invalid'],
      [(p: any) => { p.inputs[0].observedAt = Date.now() + 60_000; }, 'unusable'],
      [(p: any) => { p.quality.spread_normalized_rmse = 4; }, 'unusable'],
    ] as const) {
      const bad = { ...healthy, id: 'bad', payload: structuredClone(healthy.payload) };
      mutate(bad.payload);
      prisma.optionsDistributionSnapshot.findMany = (async () => [bad, healthy]) as typeof find;
      const latest = await getOptionsDistributions('BTC', 'deribit');
      assert.deepEqual(latest.distributions.map((d) => d.id), [healthy.id]);
      assert.equal(latest.rejected_distributions[0]!.status, status);
      if (status === 'invalid') assert.throws(() => fromOptions(bad, new Date()), (e: any) => e.code === 'INVALID_DISTRIBUTION');
      else assert.throws(() => probability(fromOptions(bad, new Date()), 100, 'gt'), /usable terminal/);
    }
  } finally { prisma.optionsDistributionSnapshot.findMany = find; }
});

test('ETH retains latest-surface support and plotting uses validated parameters rather than stored points', async () => {
  const row = snapshot(), payload = row.payload as any, find = prisma.optionsDistributionSnapshot.findMany;
  row.asset = payload.asset = 'ETH';
  payload.distribution.points = [{ price: 1, density: -42, cumulative: 2 }];
  payload.distribution.median = -1;
  prisma.optionsDistributionSnapshot.findMany = (async () => [row]) as typeof find;
  try {
    assert.equal(validateOptionsSnapshot(row, new Date()).fit.asset, 'ETH');
    assert.throws(() => fromOptions(row, new Date()), /BTC distribution required/);
    const data = await getOptionsDistributions('ETH', 'deribit');
    const distribution = data.distributions[0]!.distribution;
    assert.equal(distribution.points.length, 241);
    assert.ok(Math.abs(optionsCdf(distribution.median, distribution.components) - 0.5) < 1e-8);
    assert.ok(distribution.points.every((p) => p.density >= 0 && p.cumulative >= 0 && p.cumulative <= 1 + 1e-12));
  } finally { prisma.optionsDistributionSnapshot.findMany = find; }
});
