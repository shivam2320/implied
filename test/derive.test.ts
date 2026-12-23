import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deriveChains } from '../src/options/derive.js';
import { fitOptionsDistribution, optionsCallPrice } from '../src/options/distribution.js';
import type { AdapterOmission } from '../src/options/adapterDiagnostics.js';

const expiry = Math.floor((Date.now() + 30 * 86_400_000) / 1000);
const meta = (name = 'BTC-call', expires = expiry) => ({ instrument_name: name, instrument_type: 'option', is_active: true,
  base_currency: 'BTC', quote_currency: 'USDC', risk_universe_id: 1,
  option_details: { index: 'BTC-USD', expiry: expires, strike: '100', option_type: 'C' } });
const quote = () => ({ t: Date.now(), I: '100', a: '10', b: '9', A: '2', B: '3', option_pricing: { f: '101', df: '0.98' } });
const respond = (result: unknown) => new Response(JSON.stringify({ result }), { status: 200 });

test('Derive paginates metadata and preserves premium units, discount, expiry and exchange timestamp', async () => {
  const q = quote(); const pages: number[] = [];
  const fetcher: typeof fetch = async (url, init) => {
    assert.equal(init?.method, 'POST');
    const params = JSON.parse(String(init?.body));
    if (String(url).endsWith('get_all_instruments')) {
      pages.push(params.page);
      return respond({ instruments: params.page === 1 ? [meta(), { ...meta('inactive'), is_active: false }] : [meta('second')], pagination: { num_pages: 2 } });
    }
    assert.equal(params.expiry_date, Number(new Date(expiry * 1000).toISOString().slice(0, 10).replaceAll('-', '')));
    return respond({ tickers: { 'BTC-call': q, second: q } });
  };
  const [chain] = await deriveChains('BTC', 'https://example.test/v3', fetcher);
  assert.deepEqual(pages, [1, 2]);
  assert.equal(chain?.source, 'derive');
  assert.equal(chain?.expiresAt, expiry * 1000);
  assert.equal(chain?.forward, 101);
  assert.equal(chain?.discountFactor, 0.98);
  assert.equal(chain?.settlementReference, 'derive:BTC-USD:twap-30m:USDC:universe-1');
  assert.equal(chain?.quotes.length, 2);
  assert.deepEqual(chain?.quotes[0], { instrument: 'BTC-call', strike: 100, type: 'call', bid: 9, ask: 10, observedAt: q.t });
  assert.equal(chain?.spotReference?.source, 'derive');
  assert.equal(chain?.spotReference?.reference, 'BTC-USD');
  assert.equal(chain?.spotReference?.field, 'I');
  assert.equal(chain?.spotReference?.instrument, 'BTC-call');
  assert.equal(chain?.spotReference?.timestamp_basis, 'provider_snapshot');
  assert.equal(chain?.spotReference?.observed_at, new Date(q.t).toISOString());
});

test('Derive excludes unsupported assets/contracts, empty books and settlement-window expiries', async () => {
  const rows = [meta(), meta('empty'), meta('crossed'), { ...meta('wrong'), quote_currency: 'BTC' }, meta('window', Math.floor(Date.now() / 1000) + 600)];
  let calls = 0;
  const fetcher: typeof fetch = async (url) => { calls++; return String(url).endsWith('get_all_instruments')
    ? respond({ instruments: rows, pagination: { num_pages: 1 } })
    : respond({ tickers: { 'BTC-call': quote(), empty: { ...quote(), B: '0' }, crossed: { ...quote(), b: '11' } } }); };
  assert.deepEqual(await deriveChains('ETH', 'https://example.test', fetcher), []);
  assert.equal(calls, 0);
  const chains = await deriveChains('BTC', 'https://example.test', fetcher);
  assert.equal(calls, 2);
  assert.equal(chains.length, 1);
  assert.equal(chains[0]?.quotes.length, 1);
});

test('Derive rejects feed errors and excessive pagination instead of publishing partial metadata', async () => {
  for (const fetcher of [async () => new Response('offline', { status: 503 }),
    async () => new Response(JSON.stringify({ error: { code: -1 } })),
    async () => respond({ instruments: [], pagination: { num_pages: 31 } })]) {
    await assert.rejects(deriveChains('BTC', 'https://example.test', fetcher));
  }
});

test('Derive reuses the existing fitter; stale quotes never produce a distribution', async () => {
  const components = [{ mu: Math.log(100) - 0.02, sigma: 0.2, weight: 1 }];
  const rows = Array.from({ length: 21 }, (_, i) => 60 + i * 4).flatMap((strike) => ['C', 'P'].map((type) => ({
    ...meta(`${strike}-${type}`), option_details: { ...meta().option_details, strike: String(strike), option_type: type },
  })));
  let age = 0;
  const fetcher: typeof fetch = async (url) => String(url).endsWith('get_all_instruments')
    ? respond({ instruments: rows, pagination: { num_pages: 1 } })
    : respond({ tickers: Object.fromEntries(rows.map((i) => {
      const strike = Number(i.option_details.strike), call = optionsCallPrice(strike, components);
      const price = (i.option_details.option_type === 'C' ? call : call - 100 + strike) * 0.98;
      return [i.instrument_name, { ...quote(), t: Date.now() - age, b: String(Math.max(0.0001, price - 0.04)), a: String(price + 0.04), option_pricing: { f: '100', df: '0.98' } }];
    })) });
  const [chain] = await deriveChains('BTC', 'https://example.test', fetcher);
  const fit = fitOptionsDistribution(chain!);
  assert.equal(fit?.source, 'derive');
  assert.ok(fit?.assumptions.some((a) => a.includes('exchange discount factor')));
  assert.ok(fit?.assumptions.some((a) => a.includes('USDC')));
  age = 600_000;
  assert.deepEqual(await deriveChains('BTC', 'https://example.test', fetcher), []);
});

test('Derive retains healthy expiries when another expiry fails', async () => {
  const second = expiry + 86_400;
  const failedDate = Number(new Date(second * 1000).toISOString().slice(0, 10).replaceAll('-', ''));
  const fetcher: typeof fetch = async (url, init) => {
    if (String(url).endsWith('get_all_instruments')) return respond({ instruments: [meta(), meta('second', second)], pagination: { num_pages: 1 } });
    if (JSON.parse(String(init?.body)).expiry_date === failedDate) return new Response('offline', { status: 503 });
    return respond({ tickers: { 'BTC-call': quote() } });
  };
  const omissions: AdapterOmission[] = [];
  assert.equal((await deriveChains('BTC', 'https://example.test', fetcher, omissions)).length, 1);
  assert.equal(omissions.length, 1);
  assert.equal(omissions[0]!.expiresAt, second * 1000);
  assert.equal(omissions[0]!.reason, 'expiry_feed_unavailable');
  assert.equal(omissions[0]!.diagnostics.instruments, 1);
  const allFailed: typeof fetch = async (url) => String(url).endsWith('get_all_instruments')
    ? respond({ instruments: [meta()], pagination: { num_pages: 1 } }) : new Response('offline', { status: 503 });
  const failed: AdapterOmission[] = [];
  await assert.rejects(deriveChains('BTC', 'https://example.test', allFailed, failed), /503/);
  assert.equal(failed[0]!.expiresAt, expiry * 1000);
  assert.equal(failed[0]!.status, 'unavailable');
});

test('Derive distinguishes settlement exclusions and empty books without inventing observations', async () => {
  const near = Math.floor(Date.now() / 1000) + 900;
  const omissions: AdapterOmission[] = [];
  const fetcher: typeof fetch = async (url) => respond(String(url).endsWith('get_all_instruments')
    ? { instruments: [meta('near', near), meta('empty'), meta('empty-put')], pagination: { num_pages: 1 } }
    : { tickers: {} });
  assert.deepEqual(await deriveChains('BTC', 'https://example.test', fetcher, omissions), []);
  assert.equal(omissions.length, 2);
  assert.equal(omissions.find((o) => o.expiresAt === near * 1000)?.reason, 'settlement_window');
  const empty = omissions.find((o) => o.expiresAt === expiry * 1000)!;
  assert.equal(empty.reason, 'no_usable_quotes');
  assert.equal(empty.diagnostics.instruments, 2);
});
