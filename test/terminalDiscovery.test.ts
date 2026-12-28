import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getMarketSource } from '../src/ingestion/polymarket.client.js';
import { runAsset } from '../src/analytics/sentimentCore/pipeline.js';
import { emptyState } from '../src/analytics/sentimentCore/persistence.js';
import { FakeSpotReader, FakeVolReader } from '../src/analytics/sentimentCore/sources.js';
import { buildConstraints } from '../src/analytics/sentimentCore/marketInputs.js';
import { defaultSentimentCoreConfig } from '../src/analytics/sentimentCore/config.js';

test('terminal discovery finds complete daily ladders outside volume/imminent passes and deduplicates', async () => {
  const original = globalThis.fetch;
  const expiry = new Date(Date.now() + 12 * 3600000).toISOString();
  const market = (id: string) => ({ id, question: `Bitcoin above ${id}?`, endDate: expiry, active: true });
  const pages: string[] = [];
  globalThis.fetch = async input => {
    const url = new URL(String(input));
    if (url.pathname !== '/public-search') return Response.json([market('1')]);
    pages.push(url.searchParams.get('page')!);
    assert.equal(url.searchParams.get('q'), 'Bitcoin above');
    return Response.json({ events: [{ markets: url.searchParams.get('page') === '1'
      ? [market('1'), market('2'), { ...market('closed'), closed: true }, { ...market('expired'), endDate: '2020-01-01' }]
      : [market('3')] }], pagination: { hasMore: url.searchParams.get('page') === '1' } });
  };
  try {
    const rows = await getMarketSource().fetchMarkets(1);
    assert.deepEqual(rows.map(row => row.id).sort(), ['1', '2', '3']);
    assert.deepEqual(pages, ['1', '2']);
  } finally { globalThis.fetch = original; }
});

test('failed terminal discovery retains successful ordinary market discovery', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async input => new URL(String(input)).pathname === '/public-search'
    ? new Response('', { status: 503 }) : Response.json([{ id: 'retained' }]);
  try { assert.deepEqual((await getMarketSource().fetchMarkets(1)).map(row => row.id), ['retained']); }
  finally { globalThis.fetch = original; }
});

test('touch contracts cannot contaminate a terminal ladder with the same expiry', () => {
  const now = Date.UTC(2026, 6, 13, 9), expiry = now + 5 * 86400000;
  const ladder = [[85, .88], [90, .78], [95, .65], [98, .55], [102, .43], [105, .34], [110, .2], [120, .06]]
    .map(([strike, mid]) => ({ marketId: `above-${strike}`, title: `Bitcoin above $${strike},000 on July 18?`,
      expiryMs: expiry, book: { bestBid: mid! - .01, bestAsk: mid! + .01, depthWithin1cUsd: 20000, lastUpdateMs: now, oiUsd: 0 } }));
  const touch = { ...ladder[0]!, marketId: 'touch', title: 'Will Bitcoin reach $120,000 by July 18?',
    barrierState: 'verified_not_hit' as const, barrierCheckedThroughMs: now };
  assert.equal(buildConstraints({ asset: 'BTC', spot: 100000, rawMarkets: [touch], nowMs: now, cfg: defaultSentimentCoreConfig })[0]?.kind, 'TOUCH_UP');
  const result = runAsset({ asset: 'BTC', rawMarkets: [...ladder, touch], nowMs: now, state: emptyState(),
    spotReader: new FakeSpotReader({ BTC: 100000 }), volReader: new FakeVolReader({ BTC: .6 }) });
  const output = result.seriesOutputs[0]!;
  assert.ok(output.distribution);
  assert.equal(output.input_provenance.constraint_count, 8);
  assert.ok(output.input_provenance.constraints.every(c => c.kind === 'ABOVE'));
});
