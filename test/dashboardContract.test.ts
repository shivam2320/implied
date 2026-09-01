import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { NotFoundError } from '../src/lib/errors.js';
import { DASHBOARD_METRICS } from '../src/modules/insights/metricRegistry.js';
import { selectExactSeries, selectedExpiryMs } from '../src/modules/insights/exactSeries.js';
import { persistedHoldersDto, selectBestHolderSnapshot } from '../src/modules/holders/holders.service.js';
import type { ImpliedDistributionSnapshot, Market } from '@prisma/client';
import { computeExactShiftWindow } from '../src/modules/insights/exactSeriesMetrics.js';
import { fitInputProvenance } from '../src/analytics/sentimentCore/score.js';
import { toMarketDto } from '../src/modules/markets/markets.service.js';
import { crossAssetAlignmentDto, distributionDto } from '../src/modules/insights/marketState.service.js';
import { distillHolderData, holderPayloadMatchesMarket } from '../src/ingestion/holders.sync.js';
import type { MarketHolders } from '../src/ingestion/holders.client.js';
import { closeRedis } from '../src/lib/redis.js';
import { prisma } from '../src/lib/prisma.js';

after(async () => {
  await closeRedis();
  await prisma.$disconnect();
});

const rows = [
  { bucket: 'daily', expiresAt: new Date('2026-08-31T04:00:00.000Z'), id: 'daily-1' },
  { bucket: 'daily', expiresAt: new Date('2026-09-01T04:00:00.000Z'), id: 'daily-2' },
  { bucket: 'weekly', expiresAt: new Date('2026-09-05T04:00:00.000Z'), id: 'weekly-1' },
];

test('an explicit exact-settlement selector returns only that series', () => {
  const seriesId = `BTC:${rows[1]!.expiresAt.getTime()}`;
  assert.equal(selectExactSeries('BTC', rows, { seriesId })?.id, 'daily-2');
  assert.equal(selectExactSeries('BTC', rows, { expiresAt: rows[2]!.expiresAt.toISOString() })?.id, 'weekly-1');
});

test('an unavailable explicit selector returns no row and cannot fall back', () => {
  const missing = `BTC:${Date.parse('2027-01-01T00:00:00.000Z')}`;
  assert.equal(selectExactSeries('BTC', rows, { seriesId: missing }), undefined);
});

test('series identity rejects another asset and malformed timestamps', () => {
  assert.throws(() => selectedExpiryMs('BTC', { seriesId: `ETH:${rows[0]!.expiresAt.getTime()}` }), NotFoundError);
  assert.throws(() => selectedExpiryMs('BTC', { seriesId: 'BTC:not-a-time' }), NotFoundError);
});

test('implicit selection is deterministic and bucket-scoped', () => {
  assert.equal(selectExactSeries('BTC', rows, {})?.id, 'daily-1');
  assert.equal(selectExactSeries('BTC', rows, { bucket: 'weekly' })?.id, 'weekly-1');
});

test('canonical metric registry contains no prescriptive trading outputs', () => {
  assert.ok(DASHBOARD_METRICS.length >= 15);
  const text = JSON.stringify(DASHBOARD_METRICS).toLowerCase();
  for (const forbidden of ['buy', 'sell', 'long signal', 'short signal', 'entry', 'stop loss', 'take profit']) assert.equal(text.includes(forbidden), false, forbidden);
  assert.ok(DASHBOARD_METRICS.every((metric) => metric.scope === 'exact_settlement' || metric.scope === 'spot_context'));
});

test('holder API DTO is derived from the persisted worker summary', () => {
  const market = {
    id: 'market-1', externalId: 'condition-1', slug: 'btc-up', title: 'BTC up?', question: 'BTC up?', status: 'OPEN',
    holderSyncedAt: new Date('2026-08-30T12:00:00.000Z'),
    holderData: {
      capturedAt: Date.parse('2026-08-30T11:59:00.000Z'),
      yesAumUsd: 600, noAumUsd: 400,
      smartYesAumUsd: 360, smartNoAumUsd: 120,
      retailYesAumUsd: 240, retailNoAumUsd: 280,
      totalAumUsd: 1000, holders: 25,
    },
  } as unknown as Market;
  const dto = persistedHoldersDto(market, {
    nowMs: Date.parse('2026-08-30T12:05:00.000Z'),
    maxAgeMs: 30 * 60_000,
  })!;
  assert.equal(dto.source, 'persisted_worker_summary');
  assert.equal(dto.synced_at, '2026-08-30T12:00:00.000Z');
  assert.equal(dto.outcomes.length, 2);
  assert.equal(dto.outcomes[0]!.aum_usd, 600);
  assert.equal(dto.outcomes[0]!.composition.large_wallets.aum_usd, 360);
  assert.equal(dto.freshness.status, 'fresh');
  assert.equal(dto.freshness.age_seconds, 360);
});

test('holder freshness is source-capture based and fails closed when stale', () => {
  const market = {
    id: 'market-1', externalId: 'condition-1', slug: 'btc-up', title: 'BTC up?', question: 'BTC up?', status: 'OPEN',
    holderSyncedAt: new Date('2026-08-30T12:59:50.000Z'),
    holderDataCapturedAt: new Date('2026-08-30T12:00:00.000Z'),
    holderSyncAttemptedAt: new Date('2026-08-30T12:59:50.000Z'), holderSyncStatus: 'AVAILABLE', holderSyncError: null,
    holderData: {
      capturedAt: Date.parse('2026-08-30T12:00:00.000Z'), yesAumUsd: 600, noAumUsd: 400,
      smartYesAumUsd: 360, smartNoAumUsd: 120, retailYesAumUsd: 240, retailNoAumUsd: 280,
      totalAumUsd: 1000, holders: 25,
    },
  } as unknown as Market;
  const dto = persistedHoldersDto(market, {
    nowMs: Date.parse('2026-08-30T13:00:00.000Z'),
    maxAgeMs: 30 * 60_000,
  })!;
  assert.equal(dto.freshness.status, 'stale');
  assert.equal(dto.freshness.reason_code, 'source_snapshot_too_old');
  assert.equal(dto.freshness.age_seconds, 3600);
  assert.equal(dto.freshness.upstream_lag_seconds, 3590);
});

test('holder distillation requires timestamped two-sided AUM and uses the older outcome timestamp', () => {
  const payload = {
    market: { conditionId: 'condition-1', slug: 'btc-up' },
    outcomes: {
      Yes: { summary: { capturedAt: '2026-08-30T12:00:20.000Z', aumUsd: 600, holders: 10, composition: {} } },
      No: { summary: { capturedAt: '2026-08-30T12:00:00.000Z', aumUsd: 400, holders: 8, composition: {} } },
    },
  } as MarketHolders;
  const distilled = distillHolderData(payload)!;
  assert.equal(distilled.capturedAt, Date.parse('2026-08-30T12:00:00.000Z'));
  assert.equal(distilled.totalAumUsd, 1000);
  const missingTimestamp = structuredClone(payload);
  missingTimestamp.outcomes.No!.summary.capturedAt = null;
  assert.equal(distillHolderData(missingTimestamp), null);
});

test('holder payload identity must match condition id or slug before persistence', () => {
  const market = { id: 'market-1', externalId: '0xabc', slug: 'btc-up' };
  const matching = { market: { conditionId: '0xAbC', slug: 'another-slug' }, outcomes: {} } as MarketHolders;
  const wrong = { market: { conditionId: '0xdef', slug: 'eth-up' }, outcomes: {} } as MarketHolders;
  assert.equal(holderPayloadMatchesMarket(matching, market), true);
  assert.equal(holderPayloadMatchesMarket(wrong, market), false);
});

test('exact-settlement holder selection prefers fresh source data over higher liquidity', () => {
  const nowMs = Date.parse('2026-08-30T13:00:00.000Z');
  const market = (id: string, capturedAt: string, liquidityUsd: number) => ({
    id, externalId: `condition-${id}`, slug: `btc-${id}`, title: `BTC ${id}?`, question: `BTC ${id}?`,
    status: 'OPEN', marketType: 'UP_DOWN', liquidityUsd,
    holderSyncedAt: new Date('2026-08-30T12:59:50.000Z'),
    holderDataCapturedAt: new Date(capturedAt), holderSyncAttemptedAt: new Date('2026-08-30T12:59:50.000Z'),
    holderSyncStatus: 'AVAILABLE', holderSyncError: null,
    holderData: {
      capturedAt: Date.parse(capturedAt), yesAumUsd: 600, noAumUsd: 400,
      smartYesAumUsd: 360, smartNoAumUsd: 120, retailYesAumUsd: 240, retailNoAumUsd: 280,
      totalAumUsd: 1000, holders: 25,
    },
  } as unknown as Market);
  const selected = selectBestHolderSnapshot([
    market('stale-deep', '2026-08-30T12:00:00.000Z', 1_000_000),
    market('fresh-thin', '2026-08-30T12:55:00.000Z', 1_000),
  ], { nowMs, maxAgeMs: 30 * 60_000 });
  assert.equal(selected?.market.id, 'fresh-thin');
  assert.equal(selected?.freshness.status, 'fresh');
});

test('exact-series shift uses the timestamped baseline without changing settlement identity', () => {
  const now = new Date('2026-08-31T12:00:00.000Z');
  const result = computeExactShiftWindow(
    { median: 101_000, observedAt: now },
    { median: 100_000, observedAt: new Date('2026-08-31T08:00:00.000Z') },
    4,
  );
  assert.equal(result.status, 'available');
  assert.equal(result.baseline_at, '2026-08-31T08:00:00.000Z');
  assert.equal(result.change_pct, 1);
  assert.equal(result.rate_pct_per_day, 6);
});

test('exact-series shift reports sparse history instead of widening the requested window', () => {
  const result = computeExactShiftWindow(
    { median: 101_000, observedAt: new Date('2026-08-31T12:00:00.000Z') },
    { median: 100_000, observedAt: new Date('2026-08-31T06:00:00.000Z') },
    4,
  );
  assert.equal(result.status, 'unavailable');
  assert.equal(result.reason_code, 'baseline_outside_tolerance');
  assert.equal(result.change_pct, null);
});

test('dashboard does not consume legacy aggregate analytics endpoints', () => {
  const source = readFileSync(new URL('../dashboard/components/Dashboard.tsx', import.meta.url), 'utf8');
  const panels = readFileSync(new URL('../dashboard/lib/panels.ts', import.meta.url), 'utf8');
  const forbidden = [
    '/assets/${a}/positioning',
    '/assets/${a}/smart-money',
    '/assets/${a}/sentiment',
    '/assets/${a}/skew',
    '/assets/${a}/levels',
    '/assets/${a}/cliffs',
    '/assets/${a}/tail-risk',
    '/assets/${a}/conviction',
    "['assets', '/assets']",
    "['regime', '/regime']",
    '/distribution-shift',
    '/featured-metrics',
  ];
  for (const endpoint of forbidden) assert.equal(source.includes(endpoint), false, endpoint);
  for (const fallback of ['ad?.repricing', 'ad?.smart', 'shift?.shiftPct']) {
    assert.equal(panels.includes(fallback), false, `legacy featured-metric fallback: ${fallback}`);
  }
});

test('cross-asset dashboard consumes one aligned endpoint instead of independent headline maturities', () => {
  const source = readFileSync(new URL('../dashboard/components/Dashboard.tsx', import.meta.url), 'utf8');
  assert.equal(source.includes('/cross-asset/market-states'), true);
  assert.equal(source.includes('Promise.all(ASSETS.map'), false);
  assert.equal(source.includes('/assets/${item}/market-state'), false);
});

test('dashboard navigation has one owner per measurement domain and persistent fit context', () => {
  const source = readFileSync(new URL('../dashboard/components/Dashboard.tsx', import.meta.url), 'utf8');
  for (const group of ['MARKET STRUCTURE', 'MARKET ACTIVITY', 'MARKET CONTEXT', 'QUALITY']) {
    assert.equal(source.includes(`group: '${group}'`), true, group);
  }
  for (const legacyView of ["view === 'volatility'", "view === 'positioning'", "view === 'smart'", "view === 'assets'", "view === 'divergences'"]) {
    assert.equal(source.includes(legacyView), false, legacyView);
  }
  for (const context of ['className="context-bar"', 'Exact settlement', 'Fit observed', 'Canonical fit', 'model_version']) {
    assert.equal(source.includes(context), true, context);
  }
  assert.equal((source.match(/renderHolders\(ad\.holders\)/g) || []).length, 1);
  assert.equal((source.match(/renderCrossAssetImplied\(gd\.alignedStates\)/g) || []).length, 1);
  assert.equal(source.includes("params.set('view', nextView)"), true);
  assert.equal(source.includes("params.set('series', nextSeries)"), true);
  assert.equal(source.includes('snapshot={ad.distribution}'), true);
});

test('model-health UI consumes statistical gates and preserves non-prescriptive semantics', () => {
  const service = readFileSync(new URL('../src/modules/insights/modelHealth.service.ts', import.meta.url), 'utf8');
  const panels = readFileSync(new URL('../dashboard/lib/panels.ts', import.meta.url), 'utf8');
  for (const invariant of [
    'MODEL_HEALTH_GATE_POLICY',
    'earliestIndependentByKey',
    'directional_interpretation_in_overall_gate: false',
    'recommendation: null',
  ]) assert.equal(service.includes(invariant), true, invariant);
  for (const evidence of ['gate_status', 'confidence_interval', 'p_value', 'diagnostic only']) {
    assert.equal(panels.includes(evidence), true, evidence);
  }
  assert.equal(panels.includes("r.verdict === 'calibrated'"), false);
  assert.equal(panels.includes('not proof that the model is calibrated'), true);
});

test('dashboard realtime is scoped invalidation, not a parallel metric path', () => {
  const dashboard = readFileSync(new URL('../dashboard/components/Dashboard.tsx', import.meta.url), 'utf8');
  const gateway = readFileSync(new URL('../src/realtime/ws.gateway.ts', import.meta.url), 'utf8');
  const core = readFileSync(new URL('../src/modules/insights/sentimentCore.service.ts', import.meta.url), 'utf8');
  const nextConfig = readFileSync(new URL('../dashboard/next.config.mjs', import.meta.url), 'utf8');
  for (const invariant of [
    "'measurements.updated'",
    "action: 'subscribe'",
    'assets: [asset]',
    'setRefreshTick((value) => value + 1)',
    'm.version !== 1',
  ]) assert.equal(dashboard.includes(invariant), true, invariant);
  assert.equal(dashboard.includes("m.event === 'signal.created'"), false);
  assert.equal(gateway.includes('channels: new Set()'), true);
  assert.equal(gateway.includes('stopFanout()'), true);
  assert.equal(core.includes('RealtimeEvents.MeasurementsUpdated'), true);
  assert.equal(nextConfig.includes("source: '/ws/:path*'"), true);
});

test('runtime contains no legacy signal or directional trade-candidate path', () => {
  for (const relative of [
    '../src/signals/signal.generator.ts',
    '../src/signals/signal.performance.ts',
    '../src/modules/signals/signals.routes.ts',
    '../src/modules/signals/signals.service.ts',
    '../src/analytics/divergence.engine.ts',
    '../src/analytics/divergenceCandidates.engine.ts',
  ]) assert.equal(existsSync(new URL(relative, import.meta.url)), false, relative);
  const runtime = [
    '../src/types/domain.ts',
    '../src/analytics/analytics.service.ts',
    '../src/queue/workers/analytics.worker.ts',
    '../prisma/seed.ts',
    '../scripts/ingest-once.ts',
    '../dashboard/components/Dashboard.tsx',
    '../dashboard/lib/panels.ts',
  ].map((relative) => readFileSync(new URL(relative, import.meta.url), 'utf8')).join('\n');
  for (const forbidden of ['SignalCreated', 'generateSignals', 'evaluateSignalOutcomes', 'detectDivergences', 'renderSignals', 'LEGACY_VIEWS']) {
    assert.equal(runtime.includes(forbidden), false, forbidden);
  }
});

test('cross-asset comparison fails closed unless settlement, cycle and model all match', () => {
  const base = {
    asset: 'BTC', bucket: 'daily', observedAt: new Date('2026-08-31T12:00:00.000Z'),
    expiresAt: new Date('2026-09-01T00:00:00.000Z'), modelVersion: 'model@1',
    spot: 100, tauYears: 0.002, params: { mu1: Math.log(100), sigma1: 0.05, mu2: Math.log(100), sigma2: 0.05, lambda: 1 },
    median: 100, p05: 90, p25: 95, p75: 105, p95: 110, sigmaMix: 0.05,
    sigmaRefSqrtTau: 0.04, dispersionGap: 0.01, drift: 0, skew5: 0,
    sentimentScore: 0, sentimentLabel: 'Neutral', conviction: 0.8, fitRmse: 0.01,
    nMarkets: 5, coverage: 0.5, dislocations: [], fitDiagnostics: null,
  } as unknown as ImpliedDistributionSnapshot;
  const row = (asset: string, change: Partial<ImpliedDistributionSnapshot> = {}) => ({ ...base, asset, ...change }) as ImpliedDistributionSnapshot;
  const aligned = crossAssetAlignmentDto(base, ['BTC', 'ETH', 'SOL', 'XRP'], [
    base,
    row('ETH'),
    row('SOL', { expiresAt: new Date('2026-09-02T00:00:00.000Z') }),
    row('XRP', { observedAt: new Date('2026-08-31T11:59:00.000Z') }),
  ]);
  assert.deepEqual(aligned.coverage, { available: 2, requested: 4, complete: false });
  assert.equal(aligned.rows.find((item) => item.asset === 'ETH')?.status, 'available');
  assert.equal(aligned.rows.find((item) => item.asset === 'SOL')?.reason_code, 'no_fit_at_exact_settlement_and_cycle');
  assert.equal(aligned.rows.find((item) => item.asset === 'XRP')?.reason_code, 'no_fit_at_exact_settlement_and_cycle');
  assert.equal(aligned.alignment.substitution, 'none');
  assert.equal(aligned.recommendation, null);
});

test('fit-input provenance preserves native quote, fitter transformation and timestamp', () => {
  const provenance = fitInputProvenance([{
    marketId: 'market-above', kind: 'ABOVE', strikes: [80_000],
    nativeP: 0.3, pRaw: 0.7, pDebiased: 0.72, complemented: true,
    bestBid: 0.29, bestAsk: 0.31, spread: 0.02,
    quoteObservedAtMs: Date.parse('2026-08-31T11:59:30.000Z'),
    weight: 0.6, tauYears: 0.01, tauHours: 87.66, expiryBucket: 'weekly',
    depthUsd: 12_000, oiUsd: 0, bullishSign: 1,
  }], Date.parse('2026-08-31T12:00:00.000Z'));
  assert.equal(provenance.constraint_count, 1);
  assert.equal(provenance.constraints[0]!.native_probability, 0.3);
  assert.equal(provenance.constraints[0]!.fit_probability_raw, 0.7);
  assert.equal(provenance.constraints[0]!.fit_probability_debiased, 0.72);
  assert.equal(provenance.constraints[0]!.complemented_to_fit_convention, true);
  assert.equal(provenance.constraints[0]!.quote_observed_at, '2026-08-31T11:59:30.000Z');
});

test('raw market DTO distinguishes display probability from canonical CLOB fit quote', () => {
  const market = {
    id: 'market-1', externalId: 'condition-1', source: 'polymarket', slug: 'btc-above-80k',
    title: 'Will BTC finish above $80,000?', question: 'Will BTC finish above $80,000?',
    category: 'CRYPTO_PRICE', marketType: 'HIT_PRICE', status: 'OPEN', asset: 'BTC',
    structure: { kind: 'HIT_PRICE', strike: 80_000, comparator: 'gte', basis: 'terminal' },
    rawProbability: 0.61, bestBid: 0.59, bestAsk: 0.6, depthWithin1cUsd: 20_000,
    bookUpdatedAt: new Date('2026-08-31T11:59:30.000Z'), volumeUsd: 50_000, liquidityUsd: 20_000,
    expiresAt: new Date('2026-09-01T00:00:00.000Z'), lastIngestedAt: new Date('2026-08-31T11:59:40.000Z'),
    referenceSource: null, referencePrice: null, referenceObservedAt: null, observationStartedAt: null,
    referenceWindowSeconds: null, barrierState: null, barrierCheckedThrough: null,
    barrierExtremePrice: null, barrierHitAt: null,
    updatedAt: new Date('2026-08-31T11:59:40.000Z'), createdAt: new Date('2026-08-30T00:00:00.000Z'),
  } as unknown as Market;
  const dto = toMarketDto(market);
  assert.equal(dto.provenance.displayed_probability.canonical_fit_input, false);
  assert.equal(dto.provenance.canonical_fit_quote?.value, 0.595);
  assert.equal(dto.provenance.canonical_fit_quote?.observed_at, '2026-08-31T11:59:30.000Z');
  assert.deepEqual(dto.provenance.event_semantics, market.structure);
});

test('distribution DTO exposes persisted fit inputs, spot source and actual model family', () => {
  const row = {
    asset: 'BTC', bucket: 'weekly', observedAt: new Date('2026-08-31T12:00:00.000Z'),
    expiresAt: new Date('2026-09-01T00:00:00.000Z'), spot: 77_000, tauYears: 0.002,
    params: { mu1: 11.25, sigma1: 0.05, mu2: 11.25, sigma2: 0.05, lambda: 1 },
    median: 77_000, p05: 70_000, p25: 74_000, p75: 80_000, p95: 84_000,
    sigmaMix: 0.05, sigmaRefSqrtTau: 0.04, dispersionGap: 0.01, drift: 0, skew5: 0,
    sentimentScore: 0, sentimentLabel: 'Neutral', conviction: 0.8, fitRmse: 0.01,
    nMarkets: 1, coverage: 0.5, dislocations: [], modelVersion: 'model@1',
    fitDiagnostics: {
      modelFamily: 'lognormal_2p',
      inputProvenance: { source: 'polymarket_clob', observed_at: '2026-08-31T12:00:00.000Z', constraint_count: 1, constraints: [{ market_id: 'market-1' }] },
      spotProvenance: { source: 'binance', observed_at: '2026-08-31T11:59:00.000Z', price: 77_000 },
    },
  } as unknown as ImpliedDistributionSnapshot;
  const dto = distributionDto(row);
  assert.equal(dto.distribution.family, 'lognormal_2p');
  assert.equal(dto.provenance.fit_inputs.constraint_count, 1);
  assert.equal(dto.provenance.spot_reference.source, 'binance');
  assert.equal(dto.provenance.fit_observed_at, '2026-08-31T12:00:00.000Z');
});
