import { test } from 'node:test';
import assert from 'node:assert/strict';
import { probabilityMoves, questionHistory, questionScope, readSavedQuestions, savedProbability } from '../dashboard/lib/probabilityChanges.js';
import type { DistributionRecord } from '../dashboard/lib/intelligence.js';
const make = (hour: number, median = 100): DistributionRecord => ({
  id: String(hour), asset: 'BTC', source: 'derive', model_version: 'v1',
  observed_at: `2026-12-09T${String(hour).padStart(2, '0')}:00:00.000Z`,
  expires_at: '2026-12-31T08:00:00.000Z', measure: 'risk_neutral', settlement_reference: 'derive:BTC-USD:twap-30m:USDC:universe-1', event_type: 'terminal',
  spot: 100, distribution: { family: 'positive_lognormal_basis', components: [{ mu: Math.log(median), sigma: .2, weight: 1 }] },
  quality: { usable: true, flags: [], diagnostics: {} }, inputs: [],
} as unknown as DistributionRecord);
const earlier = make(1), current = make(2, 110);
test('ranked moves reuse fixed thresholds, rank absolute changes and reject incompatible records', () => {
  const moves = probabilityMoves(current, earlier);
  assert.ok(moves.length > 5 && moves.length <= 21);
  for (let i = 0; i < moves.length; i++) {
    const m = moves[i]!;
    assert.equal(m.before, savedProbability(earlier, { threshold: m.threshold, operator: 'gt' }));
    assert.equal(m.now, savedProbability(current, { threshold: m.threshold, operator: 'gt' }));
    assert.ok(m.change > 0);
    if (i) assert.ok(Math.abs(moves[i - 1]!.change) >= Math.abs(m.change));
  }
  for (const override of [{ source: 'deribit' }, { settlement_reference: null }, { expires_at: '2027-01-01T08:00:00Z' }, { event_type: 'mixed_or_unknown' }]) {
    assert.deepEqual(probabilityMoves(current, { ...earlier, ...override } as DistributionRecord), []);
  }
  assert.ok(probabilityMoves(make(2), earlier).every((m) => m.change === 0));
});
test('saved question storage is bounded, validated and scoped to the exact contract/model', () => {
  assert.deepEqual(readSavedQuestions('broken'), []);
  assert.deepEqual(readSavedQuestions('{"threshold":100}'), []);
  assert.deepEqual(readSavedQuestions('[null,{}, {"threshold":-1,"operator":"gt"},{"threshold":100,"operator":"touch"},{"threshold":100,"operator":"gt"}]'), [{ threshold: 100, operator: 'gt' }]);
  assert.equal(readSavedQuestions(JSON.stringify(Array(30).fill({ threshold: 100, operator: 'lte' }))).length, 20);
  assert.equal(questionScope(current), questionScope(earlier));
  assert.notEqual(questionScope(current), questionScope({ ...current, settlement_reference: 'other' }));
  assert.notEqual(questionScope(current), questionScope({ ...current, model_version: 'v2' }));
});
test('question history excludes newer and incompatible snapshots and preserves flags', () => {
  const stale = { ...earlier, quality: { ...earlier.quality, flags: ['stale'] } };
  const history = questionHistory(current, [current, make(3), stale, { ...make(0), source: 'deribit' }], { threshold: 100, operator: 'gt' });
  assert.deepEqual(history.map((r) => r.id), ['2', '1']);
  assert.deepEqual(history[1]!.flags, ['stale']);
  assert.ok(history[0]!.probability! > history[1]!.probability!);
});
test('saved probabilities match known medians and retain small tail probabilities', () => {
  assert.ok(Math.abs(savedProbability(earlier, { threshold: 100, operator: 'gt' })! - .5) < 1e-6);
  assert.ok(savedProbability(earlier, { threshold: 100 * Math.exp(-1.6), operator: 'lte' })! > 0);
  assert.ok(savedProbability(earlier, { threshold: 100 * Math.exp(1.6), operator: 'gt' })! > 0);
  assert.equal(savedProbability({ ...earlier, event_type: 'mixed_or_unknown' }, { threshold: 100, operator: 'gt' }), null);
  assert.equal(savedProbability(earlier, { threshold: NaN, operator: 'gt' }), null);
});
