/** Explicit loopback-only synthetic fixture for visual verification of /terminal. */
import { createServer } from 'node:http';
import type { OptionsDistributionSnapshot, Prisma } from '@prisma/client';
import { optionsFixture } from './optionsFixture.js';
import { fitOptionsDistribution } from '../../src/options/distribution.js';
import { fromOptions } from '../../src/intelligence/distributions.js';
import { buildOverlay } from '../../src/intelligence/overlay.js';

const rows = new Map<string, OptionsDistributionSnapshot>();
const day = 86_400_000, now = Date.now();
const series = ['fresh', 'stale', 'expired'].map((state, i) => ({
  expires_at: new Date(state === 'expired' ? now - day : now + (i + 1) * 30 * day).toISOString(),
  model_version: `synthetic-${state}`, latest_observed_at: new Date(now - 10_000).toISOString(), snapshots: 1,
}));
const server = createServer(async (request, response) => {
  const url = new URL(request.url!, 'http://127.0.0.1');
  const send = (data: unknown, status = 200) => {
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(data));
  };
  if (request.headers['x-api-key'] !== 'terminal-fixture-key') return send({ error: { code: 'UNAUTHORIZED' } }, 401);
  if (url.pathname.endsWith('/series')) return send({ data: { series, next_offset: null } });
  if (url.pathname.endsWith('/candles')) {
    const end = Math.floor(Date.now() / 3_600_000) * 3600;
    const candles = Array.from({ length: 96 }, (_, i) => {
      const open = 100_000 + Math.sin(i / 8) * 3_000, close = open + Math.cos(i / 4) * 500;
      return { time: end - (96 - i) * 3600, open, close, high: Math.max(open, close) + 200, low: Math.min(open, close) - 200 };
    });
    return send({ data: { candles, fetched_at: new Date().toISOString() } });
  }
  if (url.pathname.endsWith('/distributions')) {
    const model = url.searchParams.get('model_version')!;
    const expiry = series.find(row => row.model_version === model)?.expires_at;
    if (!expiry) return send({ error: 'No fixture series' }, 404);
    const at = Date.now() - (model.endsWith('expired') ? 2 * day : model.endsWith('stale') ? 600_000 : 10_000);
    const chain = optionsFixture(at);
    chain.spot *= 1000; chain.forward! *= 1000; chain.expiresAt = Date.parse(expiry);
    chain.quotes.forEach(q => { q.strike *= 1000; q.bid *= 1000; q.ask *= 1000; });
    const fit = fitOptionsDistribution(chain)!;
    fit.model_version = model;
    fit.assumptions.push('Synthetic fixture. Not live market data.');
    const row: OptionsDistributionSnapshot = {
      id: `${model}-${Date.now()}`, asset: 'BTC', source: 'deribit', observedAt: new Date(at),
      recordedAt: new Date(at), expiresAt: new Date(expiry), modelVersion: model, settlementReference: fit.settlement_reference,
      payload: fit as unknown as Prisma.JsonValue,
    };
    rows.set(row.id, row);
    return send({ data: { as_of: url.searchParams.get('as_of'), distributions: [{ id: row.id }] } });
  }
  if (url.pathname.endsWith('/overlay')) {
    const id = url.pathname.split('/').at(-2)!;
    const row = rows.get(id);
    if (!row) return send({ error: 'No fixture snapshot' }, 404);
    const at = url.searchParams.get('as_of')!;
    const record = fromOptions(row, new Date(at));
    record.quality.flags.push('synthetic_fixture_not_live_data');
    return send({ data: buildOverlay(record, at) });
  }
  send({ error: 'Unknown fixture path' }, 404);
});
server.listen(4109, '127.0.0.1', () => console.log('Synthetic terminal fixture: http://127.0.0.1:4109 (not live data)'));
