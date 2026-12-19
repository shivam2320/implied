import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateQuestion, fitChanges, historyBlocker, historyOverlay, qualityChanges, quoteChanges, summaryOf } from '../dashboard/lib/distributionHistory.js';
import type { DistributionRecord, ProbabilityResult } from '../dashboard/lib/intelligence.js';
const make = (time: string, mu = Math.log(100)): DistributionRecord => ({
  id: time, asset: 'BTC', source: 'deribit', model_version: 'v1', observed_at: time, recorded_at: time,
  expires_at: '2026-12-31T08:00:00.000Z', measure: 'risk_neutral', settlement_reference: 'test:USD:terminal', event_type: 'terminal',
  spot: 100, distribution: { family: 'positive_lognormal_basis', components: [{ mu, sigma: .2, weight: 1 }] },
  quality: { usable: true, flags: [], diagnostics: { quote_count: 2 } }, inputs: [],
} as unknown as DistributionRecord);
const previous = make('2026-12-09T01:00:00.000Z');
const current = make('2026-12-09T02:00:00.000Z', Math.log(110));
test('historical replay holds contract, model, measure and temporal order fixed', () => {
  assert.equal(historyBlocker(current, previous), null);
  for (const override of [{ source: 'polymarket' }, { expires_at: '2027-01-01T00:00:00Z' }, { model_version: 'v2' }, { measure: 'prediction_market_implied' }, { settlement_reference: null }, { settlement_reference: 'other' }, { event_type: 'mixed_or_unknown' }, { observed_at: current.observed_at }, { quality: { ...previous.quality, usable: false } }]) {
    assert.ok(historyBlocker(current, { ...previous, ...override } as DistributionRecord));
  }
  assert.equal(historyBlocker(current, { ...previous, quality: { ...previous.quality, flags: ['stale'] } }), null, 'historical staleness is flagged, not confused with a current live comparison');
});
test('stored-model summaries and overlay preserve the earlier distribution', () => {
  assert.ok(Math.abs(summaryOf(current).median - 110) < 1e-4);
  const old = summaryOf(previous), overlay = historyOverlay(previous);
  assert.ok(old.p05 < old.median && old.p95 > old.median);
  assert.equal(overlay.domain.min, old.p01); assert.equal(overlay.domain.max, old.p99);
  assert.ok(overlay.points.length > 100);
});
test('range replay queries identical fixed thresholds with each supplied availability cutoff', async () => {
  const calls: URL[] = [];
  const read = async (url: string) => { const u = new URL(url, 'http://local'); calls.push(u); return { probability: u.searchParams.get('threshold') === '90' ? .2 : .7, quality_flags: ['stale'] } as ProbabilityResult; };
  const q = { kind: 'between' as const, threshold: null, lower: 90, upper: 120, valid: true };
  const result = await evaluateQuestion(previous, previous.recorded_at!, q, read);
  assert.ok(Math.abs(result.probability - .5) < 1e-12);
  assert.ok(calls.every((u) => u.searchParams.get('as_of') === previous.recorded_at && u.searchParams.get('operator') === 'lte'));
  assert.deepEqual(result.flags, ['stale']);
  assert.ok(Math.abs((await evaluateQuestion(current, current.recorded_at!, { ...q, kind: 'outside' }, read)).probability - .5) < 1e-12);
  await assert.rejects(evaluateQuestion(current, current.recorded_at!, { ...q, upper: 80 }, read));
});
test('input changes match instrument identities and distinguish additions/removals from repricing', () => {
  const before = { ...previous, inputs: [{ instrument: 'shared', bid: 8, ask: 12 }, { instrument: 'gone', bid: 1, ask: 3 }] };
  const now = { ...current, inputs: [{ instrument: 'shared', bid: 12, ask: 16 }, { instrument: 'new', bid: 20, ask: 22 }], quality: { ...current.quality, flags: ['fit_outside_spread'], diagnostics: { quote_count: 3 } } };
  const change = quoteChanges(now, before);
  assert.equal(change.matched, 1); assert.equal(change.added, 1); assert.equal(change.removed, 1);
  assert.equal(change.changes[0]!.change, 4);
  assert.deepEqual(qualityChanges(now, before), { added: ['fit_outside_spread'], cleared: [] });
  assert.deepEqual(fitChanges(now, before), [{ label: 'Quotes', before: 2, now: 3 }]);
});

test('upper-tail range changes retain small probabilities without CDF cancellation', async () => {
  const read = async (url: string) => { const u = new URL(url, 'http://local'); assert.equal(u.searchParams.get('operator'), 'gt'); return { probability: u.searchParams.get('threshold') === '1000' ? 1e-30 : 1e-40, quality_flags: [] } as unknown as ProbabilityResult; };
  const answer = await evaluateQuestion(current, current.recorded_at!, { kind: 'between', lower: 1000, upper: 2000, threshold: null, valid: true }, read);
  assert.ok(answer.probability > 0 && answer.probability < 1e-30);
});
