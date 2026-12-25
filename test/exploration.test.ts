import { test } from 'node:test';
import assert from 'node:assert/strict';
import { historyCutoffs, empiricalRank, compatibleReadings, postEventReading } from '../src/intelligence/exploration.js';
import { eventInput } from '../src/intelligence/exploration.schema.js';
import { researchRead } from '../src/intelligence/research.js';
import { researchFixture } from './helpers/researchFixture.js';

test('history grid includes the exact end, bounds work and never smooths requested cutoffs', () => {
  const end = '2026-01-10T00:00:00.123Z', start = '2026-01-09T23:00:00.000Z';
  assert.deepEqual(historyCutoffs(start, end, 60), [start, '2026-01-10T00:00:00.000Z', end]);
  assert.throws(() => historyCutoffs(end, start, 60));
  assert.throws(() => historyCutoffs('2025-01-01T00:00:00Z', end, 1440));
  assert.throws(() => historyCutoffs('2025-12-01T00:00:00Z', end, 60));
  assert.throws(() => historyCutoffs(start, new Date(Date.now() + 60000).toISOString(), 1440));
});
test('empirical percentiles use midranks, exclude missing values and enforce coverage', () => {
  assert.equal(empiricalRank(10, Array(20).fill(10)).percentile, 50);
  assert.equal(empiricalRank(50, Array.from({ length: 20 }, (_, i) => i)).percentile, 100);
  assert.equal(empiricalRank(-1, Array.from({ length: 20 }, (_, i) => i)).percentile, 0);
  assert.equal(empiricalRank(5, [null, ...Array(19).fill(5)]).percentile, null);
  assert.equal(empiricalRank(null, Array(20).fill(10)).percentile, null);
  assert.equal(empiricalRank(5, [...Array(10).fill(0), ...Array(10).fill(5)]).percentile, 75);
});
test('cross-venue gate preserves exact identity, model, measure, observation time and quality', () => {
  const now = Date.now(), a = researchFixture('cross-test', now, 'derive'), b = researchFixture('cross-test', now, 'paradex');
  const left = researchRead(a.input, a.input.current_cutoff, a.current);
  const right = researchRead(b.input, b.input.current_cutoff, b.current);
  assert.deepEqual(compatibleReadings(left, right, 100, 'lte').reasons, []);
  const mismatch = structuredClone(right);
  mismatch.evidence!.settlement_reference = 'different-index:USD';
  assert.ok(compatibleReadings(left, mismatch, 100, 'lte').reasons.includes('settlement_mismatch_or_unknown'));
  const model = structuredClone(right); model.evidence!.model_version = 'another-fit';
  assert.deepEqual(compatibleReadings(left, model, 100, 'lte').reasons, ['model_mismatch']);
  const lagged = structuredClone(right); lagged.evidence!.observed_at = new Date(now - 120000).toISOString();
  assert.ok(compatibleReadings(left, lagged, 100, 'lte').reasons.includes('observation_time_mismatch'));
  const stale = { ...right, status: 'unavailable' as const, reasons: ['stale'] };
  assert.equal(compatibleReadings(left, stale, 100, 'lte').difference_pp, null);
});
test('event study cannot reuse a pre-event observation as a post-event reading', () => {
  const f = researchFixture(), reading = researchRead(f.input, f.input.current_cutoff, f.current);
  const rejected = postEventReading(reading, f.input.current_cutoff);
  assert.equal(rejected.status, 'unavailable'); assert.equal(rejected.probability, null);
  assert.equal(rejected.context, null); assert.ok(rejected.reasons.includes('no_post_event_observation'));
  assert.equal(postEventReading(reading, new Date(f.current.observedAt.getTime() - 1).toISOString()).status, 'eligible');
  assert.equal(eventInput.safeParse({ source: f.input.source, expires_at: f.input.expires_at, model_version: f.input.model_version,
    settlement_reference: f.input.settlement_reference, threshold: 100, operator: 'lte', as_of: f.input.current_cutoff,
    event_name: 'Event', event_at: f.input.reference_cutoff, event_url: 'javascript:alert(1)' }).success, false);
});
