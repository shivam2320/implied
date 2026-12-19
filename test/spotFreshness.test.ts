import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isFreshObservation, hasFreshDistributionSpot, MAX_LIVE_MEASUREMENT_AGE_MS } from '../src/modules/insights/freshness.js';
import { getDashboardBundle } from '../src/modules/insights/marketState.service.js';
import { prisma } from '../src/lib/prisma.js';
import { closeRedis } from '../src/lib/redis.js';
import { after } from 'node:test';

after(async () => { await closeRedis(); await prisma.$disconnect(); });

test('live spot freshness rejects stale, missing, invalid and future timestamps', () => {
  const now = Date.parse('2026-12-08T04:50:00Z');
  assert.equal(isFreshObservation(new Date(now - 30_000), now), true);
  assert.equal(isFreshObservation(new Date(now - MAX_LIVE_MEASUREMENT_AGE_MS), now), true);
  for (const time of [null, undefined, 'invalid', new Date(now + 1), new Date(now - MAX_LIVE_MEASUREMENT_AGE_MS - 1)]) assert.equal(isFreshObservation(time, now), false);
});

test('a newly written fit cannot make its old spot reference live', () => {
  const now = Date.parse('2026-12-08T04:50:00Z');
  const row = { spot: 46573.155, fitDiagnostics: { spotProvenance: { price: 46573.155, observed_at: '2026-12-07T00:43:42.080Z' } } };
  assert.equal(hasFreshDistributionSpot(row, now), false);
  row.fitDiagnostics.spotProvenance.observed_at = new Date(now - 30_000).toISOString();
  assert.equal(hasFreshDistributionSpot(row, now), true);
  assert.equal(hasFreshDistributionSpot({ ...row, spot: 0 }, now), false);
  assert.equal(hasFreshDistributionSpot({ ...row, spot: 47139 }, now), false);
  assert.equal(hasFreshDistributionSpot({ ...row, fitDiagnostics: null }, now), false);
});

test('current distribution reads exclude expired settlements and stale fit cycles', async () => {
  const original = prisma.impliedDistributionSnapshot.findFirst;
  let query: any;
  prisma.impliedDistributionSnapshot.findFirst = (async (args: any) => { query = args; return null; }) as typeof original;
  try {
    const bundle = await getDashboardBundle('BTC');
    assert.equal(bundle.availability.status, 'unavailable');
    assert.equal(bundle.distribution, null);
    assert.equal(bundle.as_of, null);
    assert.ok(query.where.expiresAt.gt instanceof Date);
    assert.ok(query.where.observedAt.gte instanceof Date);
    assert.equal(query.where.observedAt.lte.getTime(), query.where.expiresAt.gt.getTime());
    assert.equal(query.where.observedAt.lte.getTime() - query.where.observedAt.gte.getTime(), MAX_LIVE_MEASUREMENT_AGE_MS);
  } finally { prisma.impliedDistributionSnapshot.findFirst = original; }
});
