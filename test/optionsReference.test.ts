import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { OptionsDistributionSnapshot, Prisma } from '@prisma/client';
import { evaluateOptionsDistribution, fitOptionsDistribution, MAX_QUOTE_AGE_MS } from '../src/options/distribution.js';
import { OptionsExchangeClient } from '../src/options/exchanges.js';
import { fromOptions, probability } from '../src/intelligence/distributions.js';
import { getOptionsDistributions } from '../src/options/options.service.js';
import { validateOptionsSnapshot } from '../src/options/validation.js';
import { prisma } from '../src/lib/prisma.js';
import { optionsFixture } from './helpers/optionsFixture.js';
import type { OptionChain } from '../src/options/types.js';

function providerChain(): OptionChain {
  const chain = optionsFixture();
  chain.source = 'delta-india';
  chain.spotReference = { source: 'delta-india', reference: '.DEBTCUSD', field: 'spot_price',
    instrument: 'call-60', observed_at: new Date(chain.observedAt - 1_000).toISOString(),
    received_at: new Date(chain.observedAt).toISOString(), timestamp_basis: 'provider_snapshot' };
  return chain;
}

function row(chain: OptionChain): OptionsDistributionSnapshot {
  const fit = fitOptionsDistribution(chain)!;
  assert.ok(fit);
  return { id: 'reference-test', source: fit.source, asset: fit.asset, modelVersion: fit.model_version,
    observedAt: new Date(fit.observed_at), recordedAt: new Date(fit.observed_at), expiresAt: new Date(fit.expires_at),
    settlementReference: fit.settlement_reference, payload: fit as unknown as Prisma.JsonValue };
}

test('reference metadata is frozen in the fit and preserved in historical probabilities', () => {
  const chain = providerChain(), snapshot = row(chain);
  const saved = structuredClone(chain.spotReference);
  chain.spotReference!.reference = 'changed-after-fitting';
  const record = fromOptions(snapshot, new Date());
  assert.deepEqual(record.spot_reference, saved);
  assert.deepEqual(probability(record, 100, 'gt').spot_reference, saved);
  assert.ok(!record.quality.flags.includes('spot_freshness_unverified'));
});

test('legacy fits remain usable with explicitly unknown reference metadata and no inferred timestamp', () => {
  const snapshot = row(optionsFixture());
  delete (snapshot.payload as any).spot_reference;
  const original = structuredClone(snapshot.payload);
  const record = fromOptions(snapshot, new Date());
  assert.equal(record.spot_reference, null);
  assert.ok(record.quality.usable);
  assert.ok(record.quality.flags.includes('spot_reference_unknown'));
  assert.ok(record.quality.flags.includes('spot_freshness_unverified'));
  assert.deepEqual(snapshot.payload, original);
});

test('fresh quotes cannot rejuvenate stale, future or mismatched reference-price evidence', () => {
  const stale = providerChain();
  stale.spotReference!.observed_at = new Date(stale.observedAt - MAX_QUOTE_AGE_MS - 1).toISOString();
  assert.equal(evaluateOptionsDistribution(stale).reason, 'stale_spot_reference');
  const future = providerChain();
  future.spotReference!.received_at = new Date(future.observedAt + 1).toISOString();
  assert.equal(evaluateOptionsDistribution(future).reason, 'future_spot_reference');
  const mismatched = providerChain();
  mismatched.spotReference!.source = 'derive';
  assert.equal(evaluateOptionsDistribution(mismatched).reason, 'invalid_spot_reference');
  const malformed = providerChain();
  malformed.spotReference!.observed_at = 'not-a-time';
  assert.equal(evaluateOptionsDistribution(malformed).reason, 'invalid_spot_reference');
  const wrongAsset = optionsFixture();
  wrongAsset.spotReference = { source: 'deribit', reference: 'eth_usd', field: 'index_price', instrument: null,
    observed_at: null, received_at: new Date(wrongAsset.observedAt).toISOString(), timestamp_basis: 'receipt_only' };
  assert.equal(evaluateOptionsDistribution(wrongAsset).reason, 'invalid_spot_reference');
  const snapshot = row(providerChain());
  (snapshot.payload as any).spot_reference.observed_at = new Date(snapshot.observedAt.getTime() - MAX_QUOTE_AGE_MS - 1).toISOString();
  assert.equal(validateOptionsSnapshot(snapshot, new Date()).quality.usable, false);
  assert.throws(() => probability(fromOptions(snapshot, new Date()), 100, 'gt'), /usable terminal/);
});

test('reference freshness is evaluated at the requested cutoff and agrees across latest/history reads', async () => {
  const chain = providerChain();
  chain.spotReference!.observed_at = new Date(chain.observedAt - MAX_QUOTE_AGE_MS).toISOString();
  const snapshot = row(chain), find = prisma.optionsDistributionSnapshot.findMany;
  prisma.optionsDistributionSnapshot.findMany = (async () => [snapshot]) as typeof find;
  try {
    const atFit = fromOptions(snapshot, snapshot.observedAt);
    assert.ok(atFit.quality.usable);
    assert.ok(!atFit.quality.flags.includes('stale_spot_reference'));
    const now = fromOptions(snapshot, new Date());
    assert.ok(now.quality.usable);
    assert.ok(now.quality.flags.includes('stale_spot_reference'));
    const latest = await getOptionsDistributions('BTC', 'delta-india');
    assert.equal(latest.distributions[0]!.availability, 'stale');
    assert.deepEqual(latest.distributions[0]!.spot_reference, now.spot_reference);
    assert.deepEqual(latest.distributions[0]!.quality_flags, now.quality.flags);
  } finally { prisma.optionsDistributionSnapshot.findMany = find; }
});

test('Deribit receipt timestamp is independent of slower book collection and never invents a provider timestamp', async (t) => {
  const at = Date.UTC(2026, 11, 19, 12);
  t.mock.timers.enable({ apis: ['Date'], now: at });
  const book = Promise.withResolvers<void>();
  const index = Promise.withResolvers<void>();
  const fetcher: typeof fetch = async (url) => {
    if (String(url).includes('get_instruments')) return new Response(JSON.stringify({ result: [{
      instrument_name: 'test', expiration_timestamp: at + 86_400_000, strike: 100, option_type: 'call', is_active: true,
      base_currency: 'BTC', quote_currency: 'BTC', settlement_currency: 'BTC', price_index: 'btc_usd',
    }] }));
    if (String(url).includes('get_index_price')) {
      index.resolve();
      return new Response(JSON.stringify({ result: { index_price: 100 }, usOut: at * 1000 }));
    }
    await book.promise;
    return new Response(JSON.stringify({ result: [{ instrument_name: 'test', bid_price: .01, ask_price: .02,
      underlying_price: 105, creation_timestamp: Date.now() }] }));
  };
  const client = new OptionsExchangeClient({ deribitUrl: 'https://example.test', deltaUrl: 'https://delta.test', deltaVenue: 'india', annualRate: 0 }, fetcher);
  const pending = client.deribit('BTC');
  try {
    await index.promise;
    // Let the index response body finish decoding before advancing the clock.
    await new Promise<void>((resolve) => setImmediate(resolve));
    t.mock.timers.setTime(at + 5_000);
    book.resolve();
    const [chain] = await pending;
    assert.equal(chain!.spotReference!.received_at, new Date(at).toISOString());
    assert.equal(chain!.observedAt, at + 5_000);
    assert.equal(chain!.spotReference!.observed_at, null);
    assert.equal(chain!.spotReference!.timestamp_basis, 'receipt_only');
  } finally { book.resolve(); await pending; t.mock.timers.reset(); }
});

test('Delta normalizes reference snapshot microseconds and keeps the price-owning instrument identity', async () => {
  const at = Date.now() - 1_000;
  const fetcher: typeof fetch = async (url) => new Response(JSON.stringify({ result: String(url).includes('/products') ? [{
    id: 1, symbol: 'C-BTC-test', settlement_time: new Date(at + 86_400_000).toISOString(), strike_price: 100,
    contract_type: 'call_options', notional_type: 'vanilla', is_quanto: false, contract_value: 1,
    underlying_asset: { symbol: 'BTC' }, quoting_asset: { symbol: 'USD' }, spot_index: { symbol: '.DEBTCUSD' },
  }] : [{ product_id: 1, spot_price: 100, timestamp: at * 1000, quotes: { best_bid: 1, best_ask: 2 } }] }));
  const client = new OptionsExchangeClient({ deribitUrl: 'https://deribit.test', deltaUrl: 'https://delta.test', deltaVenue: 'india', annualRate: 0 }, fetcher);
  const [chain] = await client.delta('BTC');
  assert.deepEqual(chain!.spotReference, {
    source: 'delta-india', reference: '.DEBTCUSD', field: 'spot_price', instrument: 'C-BTC-test',
    observed_at: new Date(at).toISOString(), received_at: chain!.spotReference!.received_at, timestamp_basis: 'provider_snapshot',
  });
  assert.ok(Date.parse(chain!.spotReference!.received_at) <= chain!.observedAt);
});
