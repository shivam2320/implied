import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitOptionsDistribution, optionsCallPrice, optionsCdf, optionsPdf } from '../src/options/distribution.js';
import type { OptionChain } from '../src/options/types.js';
import { OptionsExchangeClient, timestampMs } from '../src/options/exchanges.js';
import type { AdapterOmission } from '../src/options/adapterDiagnostics.js';

const now = Date.UTC(2026, 10, 28);
function chain(): OptionChain {
  const forward = 100;
  const components = [{ mu: Math.log(forward) - 0.2 ** 2 / 2, sigma: 0.2, weight: 1 }];
  const quotes = Array.from({ length: 21 }, (_, i) => 60 + i * 4).flatMap((strike) => {
    const call = optionsCallPrice(strike, components);
    return (['call', 'put'] as const).map((type) => {
      const price = type === 'call' ? call : call - forward + strike;
      return { instrument: `${type}-${strike}`, strike, type, bid: Math.max(0.0001, price - 0.04), ask: price + 0.04, observedAt: now };
    });
  });
  return { source: 'deribit', asset: 'BTC', spot: 99, forward, observedAt: now,
    expiresAt: now + 30 * 86_400_000, discountFactor: 1, settlementReference: 'test-index', quotes };
}

test('BL fitted density recovers known option distribution and reprices premiums', () => {
  const c = chain(), fit = fitOptionsDistribution(c);
  assert.ok(fit);
  assert.equal(fit.method, 'breeden_litzenberger');
  const cs = fit.distribution.components;
  assert.ok(Math.abs(cs.reduce((a, x) => a + x.weight, 0) - 1) < 1e-10);
  assert.ok(Math.abs(cs.reduce((a, x) => a + x.weight * Math.exp(x.mu + x.sigma ** 2 / 2), 0) - 100) < 1e-8);
  assert.ok(fit.quality.rmse_usd < 0.15, String(fit.quality.rmse_usd));
  assert.ok(Math.abs(fit.distribution.median - 100 * Math.exp(-0.02)) < 1);
  assert.ok(Math.abs(fit.distribution.p05 - 70.49) < 2);
  for (let k = 65; k < 140; k += 3) {
    const h = 0.1;
    const curvature = (optionsCallPrice(k + h, cs) - 2 * optionsCallPrice(k, cs) + optionsCallPrice(k - h, cs)) / h ** 2;
    assert.ok(Math.abs(curvature - optionsPdf(k, cs)) < 0.0002);
    assert.ok(optionsPdf(k, cs) >= 0);
    assert.ok(optionsCdf(k, cs) <= optionsCdf(k + 1, cs));
  }
  assert.ok(Math.abs(optionsCdf(1e9, cs) - 1) < 1e-10);
});

test('parity forward and discounting are applied consistently', () => {
  const c = chain(); c.source = 'delta-india'; c.forward = null; c.discountFactor = 0.98;
  for (const q of c.quotes) { q.bid *= 0.98; q.ask *= 0.98; }
  const fit = fitOptionsDistribution(c);
  assert.ok(fit);
  assert.ok(Math.abs(fit.forward - 100) < 0.05);
  assert.equal(fit.quality.forward_source, 'put_call_parity');
  assert.equal(fit.discount_factor, 0.98);
});

test('unidentified, expired, stale, one-sided, crossed and inconsistent chains are rejected', () => {
  const stale = chain(); stale.quotes.forEach((q) => q.observedAt -= 180_001);
  assert.equal(fitOptionsDistribution(stale), null);
  const future = chain(); future.quotes.forEach((q) => q.observedAt += 60_000);
  assert.equal(fitOptionsDistribution(future), null);
  const expired = chain(); expired.expiresAt = now;
  assert.equal(fitOptionsDistribution(expired), null);
  const sparse = chain(); sparse.quotes = sparse.quotes.slice(0, 6);
  assert.equal(fitOptionsDistribution(sparse), null);
  const crossed = chain(); crossed.quotes.forEach((q) => q.bid = q.ask + 1);
  assert.equal(fitOptionsDistribution(crossed), null);
  const calls = chain(); calls.quotes = calls.quotes.filter((q) => q.type === 'call');
  assert.equal(fitOptionsDistribution(calls), null);
  const bad = chain(); bad.quotes.forEach((q) => { q.bid = 39; q.ask = 40; });
  assert.equal(fitOptionsDistribution(bad), null);
});

test('Deribit uses metadata expiries and index spot to convert inverse premiums', async () => {
  const expiry = Date.now() + 86_400_000;
  const requests: string[] = [];
  const fetcher = (async (url: string | URL | Request) => {
    const path = String(url); requests.push(path);
    const result = path.includes('get_instruments') ? [{ instrument_name: 'not-parsed', expiration_timestamp: expiry,
      strike: 100, option_type: 'call', is_active: true, base_currency: 'BTC', quote_currency: 'BTC', settlement_currency: 'BTC', price_index: 'btc_usd' }]
      : path.includes('get_index_price') ? { index_price: 100 }
        : [{ instrument_name: 'not-parsed', bid_price: 0.01, ask_price: 0.02, underlying_price: 105, creation_timestamp: Date.now() }];
    return new Response(JSON.stringify({ result }));
  }) as typeof fetch;
  const client = new OptionsExchangeClient({ deribitUrl: 'https://example.com', deltaUrl: 'https://delta.example', deltaVenue: 'india', annualRate: 0 }, fetcher);
  const [c] = await client.deribit('BTC');
  assert.equal(c!.expiresAt, expiry);
  assert.equal(c!.quotes[0]!.bid, 1);
  assert.equal(c!.quotes[0]!.ask, 2);
  assert.equal(c!.forward, 105);
  assert.equal(c!.spotReference?.source, 'deribit');
  assert.equal(c!.spotReference?.reference, 'btc_usd');
  assert.equal(c!.spotReference?.field, 'index_price');
  assert.equal(c!.spotReference?.timestamp_basis, 'receipt_only');
  assert.equal(c!.spotReference?.observed_at, null);
  assert.ok(Date.parse(c!.spotReference!.received_at) <= c!.observedAt);
  await client.deribit('BTC');
  assert.equal(requests.filter((r) => r.includes('get_instruments')).length, 1);
});

test('Delta paginates metadata, keeps exact settlement and per-unit premiums', async () => {
  let productCalls = 0;
  const expiry = new Date(Date.now() + 86_400_000).toISOString();
  const fetcher = (async (url: string | URL | Request) => {
    const path = String(url);
    if (path.includes('/products')) {
      productCalls++;
      return new Response(JSON.stringify({ success: true, result: [{ id: productCalls, symbol: `C-BTC-${productCalls}`,
        settlement_time: expiry, strike_price: '100', contract_type: 'call_options', notional_type: 'vanilla',
        is_quanto: false, contract_value: '0.001', underlying_asset: { symbol: 'BTC' }, quoting_asset: { symbol: 'USD' }, spot_index: { symbol: '.DEBTCUSD' } }],
      meta: { after: productCalls === 1 ? 'next-page' : null } }));
    }
    return new Response(JSON.stringify({ success: true, result: [1, 2].map((id) => ({ product_id: id, spot_price: '100', timestamp: now * 1000, quotes: { best_bid: '2', best_ask: '3' } })) }));
  }) as typeof fetch;
  const client = new OptionsExchangeClient({ deribitUrl: 'https://example.com', deltaUrl: 'https://delta.example', deltaVenue: 'india', annualRate: 0 }, fetcher);
  const [c] = await client.delta('BTC');
  assert.equal(productCalls, 2);
  assert.equal(c!.quotes.length, 2);
  assert.equal(c!.quotes[0]!.bid, 2);
  assert.equal(c!.quotes[0]!.observedAt, now);
  assert.equal(c!.expiresAt, Date.parse(expiry));
  assert.equal(c!.source, 'delta-india');
  assert.equal(timestampMs(now / 1000), now);
  assert.equal(timestampMs(now), now);
});

test('Deribit reports missing books by supported expiry on fresh and cached metadata', async () => {
  const expiry = Date.now() + 86_400_000;
  const base = { instrument_name: 'missing', expiration_timestamp: expiry, strike: 100,
    option_type: 'call', is_active: true, base_currency: 'BTC', quote_currency: 'BTC',
    settlement_currency: 'BTC', price_index: 'btc_usd' };
  const fetcher: typeof fetch = async (url) => new Response(JSON.stringify({ result: String(url).includes('get_instruments')
    ? [base, { ...base, instrument_name: 'missing-put' },
      { ...base, instrument_name: 'wrong-index', expiration_timestamp: expiry + 86_400_000, price_index: 'eth_usd' }]
    : String(url).includes('get_index_price') ? { index_price: 100 } : [] }));
  const client = new OptionsExchangeClient({ deribitUrl: 'https://example.test', deltaUrl: '', deltaVenue: 'india', annualRate: 0 }, fetcher);
  for (let i = 0; i < 2; i++) {
    const omissions: AdapterOmission[] = [];
    assert.deepEqual(await client.deribit('BTC', omissions), []);
    assert.equal(omissions.length, 1);
    assert.equal(omissions[0]!.expiresAt, expiry);
    assert.equal(omissions[0]!.reason, 'no_usable_quotes');
    assert.equal(omissions[0]!.diagnostics.instruments, 2);
  }
});

test('Delta omitted series retain separate settlement identities at the same expiry', async () => {
  const expiry = new Date(Date.now() + 86_400_000).toISOString();
  const fetcher: typeof fetch = async (url) => new Response(JSON.stringify({ result: String(url).includes('/products')
    ? [1, 2].map((id) => ({ id, symbol: `C-${id}`, settlement_time: expiry, strike_price: 100,
      contract_type: 'call_options', notional_type: 'vanilla', is_quanto: false, contract_value: 1,
      underlying_asset: { symbol: 'BTC' }, quoting_asset: { symbol: 'USD' }, spot_index: { symbol: `index-${id}` } }))
    : [] }));
  const client = new OptionsExchangeClient({ deribitUrl: '', deltaUrl: 'https://example.test', deltaVenue: 'global', annualRate: 0 }, fetcher);
  const omissions: AdapterOmission[] = [];
  assert.deepEqual(await client.delta('BTC', omissions), []);
  assert.equal(omissions.length, 2);
  assert.deepEqual(omissions.map((o) => o.settlementReference), ['delta-global:index-1:settlement', 'delta-global:index-2:settlement']);
});
