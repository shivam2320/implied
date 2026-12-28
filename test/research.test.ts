import { test } from 'node:test';
import assert from 'node:assert/strict';
import { researchFixture } from './helpers/researchFixture.js';
import { assembleResearch, researchRead, checkResearchTimes, exportResearch, verifyFindingArithmetic } from '../src/intelligence/research.js';
import { researchInput, type ResearchFinding } from '../src/intelligence/research.schema.js';
import { OPTIONS_SOURCES, OPTIONS_SOURCE_NAMES } from '../src/options/types.js';

const fixture = researchFixture();
test('all supported options venues retain source provenance and reproduce frozen findings', () => {
  for (const source of OPTIONS_SOURCES) {
    const f = researchFixture(`venue-${source}`, Date.now(), source);
    assert.equal(researchInput.parse(f.input).source, source);
    const c = assembleResearch(f.input, researchRead(f.input, f.input.reference_cutoff, f.reference), researchRead(f.input, f.input.current_cutoff, f.current));
    assert.equal(c.status, 'eligible', `${source}: ${c.reasons.join(',')}`);
    assert.ok(c.note.startsWith(`The ${OPTIONS_SOURCE_NAMES[source]} options-implied`));
    assert.equal(verifyFindingArithmetic({ id: '00000000-0000-4000-8000-000000000001', created_at: new Date().toISOString(), comparison: c }).probabilities_checked, 2);
    const wrongSource = source === 'deribit' ? 'derive' : 'deribit';
    const wrong = researchRead({ ...f.input, source: wrongSource }, f.input.current_cutoff, f.current);
    assert.deepEqual(wrong.reasons, ['snapshot_identity_mismatch']);
    assert.equal(wrong.probability, null);
  }
});
function comparison() {
  return assembleResearch(fixture.input, researchRead(fixture.input, fixture.input.reference_cutoff, fixture.reference),
    researchRead(fixture.input, fixture.input.current_cutoff, fixture.current));
}
function packet(): ResearchFinding {
  return { id: '00000000-0000-4000-8000-000000000001', created_at: new Date().toISOString(), comparison: comparison() };
}
test('fixed reporting cutoffs reconcile probability change and same-snapshot context', () => {
  const c = comparison();
  assert.equal(c.status, 'eligible');
  assert.ok(c.change_pp! > 0);
  assert.equal(c.change_pp, (c.current.probability! - c.reference.probability!) * 100);
  assert.equal(c.reference.snapshot!.id, fixture.reference.id);
  assert.equal(c.current.evidence!.distribution.family, 'positive_lognormal_basis');
  assert.ok(c.current.quality_flags.includes('spot_freshness_unverified'));
  assert.ok(Math.abs(c.context_changes.spot_percent! + 5) < 1e-10);
  assert.equal(c.context_changes.atm_iv_vp, (c.current.context!.atm_iv! - c.reference.context!.atm_iv!) * 100);
  assert.match(c.note, /percentage points/);
  assert.match(c.note, new RegExp(c.request.reference_cutoff));
});
test('reporting eligibility rejects stale, expired, missing, corrupt and unknown-provenance evidence', () => {
  const { input, current } = fixture;
  const at = input.current_cutoff;
  const missing = researchRead(input, at, null);
  assert.deepEqual(missing.reasons, ['no_snapshot_available_by_cutoff']);
  assert.ok(researchRead(input, new Date(current.observedAt.getTime() + 180001).toISOString(), current).reasons.includes('stale'));
  assert.ok(researchRead(input, input.expires_at, current).reasons.includes('expired_at_cutoff'));
  assert.ok(researchRead(input, at, { ...current, payload: {} }).reasons.includes('invalid_snapshot'));
  const legacy = structuredClone(current);
  (legacy.payload as Record<string, unknown>).spot_reference = null;
  assert.ok(researchRead(input, at, legacy).reasons.includes('spot_reference_unknown'));
  const unknownTime = researchRead(input, at, { ...current, recordedAt: null });
  assert.ok(unknownTime.reasons.includes('availability_time_unknown'));
  const wrong = researchRead({ ...input, model_version: 'other' }, at, current);
  assert.deepEqual(wrong.reasons, ['snapshot_identity_mismatch']);
  const rejected = researchRead(input, at, current, { id: 'rejected', status: 'rejected', reason: 'fit_failed',
    observed_at: at, recorded_at: at });
  assert.ok(rejected.reasons.includes('collection_rejected'));
  for (const value of [missing, unknownTime, wrong, rejected]) {
    assert.equal(value.probability, null);
    const c = assembleResearch(input, researchRead(input, input.reference_cutoff, fixture.reference), value);
    assert.equal(c.status, 'unavailable'); assert.equal(c.change_pp, null);
    assert.match(c.note, /No publishable/);
  }
});
test('newer quote times, unusable fits and stale receipt evidence fail the same reporting policy', () => {
  for (const mutate of [
    (p: any) => { p.inputs[0].observedAt = fixture.current.observedAt.getTime() + 1; },
    (p: any) => { p.quality.spread_normalized_rmse = 4; },
    (p: any) => { p.spot_reference.received_at = new Date(fixture.current.observedAt.getTime() - 190000).toISOString(); },
  ]) {
    const row = structuredClone(fixture.current); mutate(row.payload);
    const result = researchRead(fixture.input, fixture.input.current_cutoff, row);
    assert.equal(result.status, 'unavailable');
    assert.equal(result.probability, null);
  }
});
test('input validation, complement and threshold extrapolation are explicit', () => {
  assert.throws(() => checkResearchTimes({ ...fixture.input, current_cutoff: fixture.input.reference_cutoff }));
  assert.throws(() => checkResearchTimes({ ...fixture.input, current_cutoff: new Date(Date.now() + 10000).toISOString() }));
  assert.equal(researchInput.safeParse({ ...fixture.input, threshold: Infinity }).success, false);
  assert.equal(researchInput.safeParse({ ...fixture.input, source: 'polymarket' }).success, true);
  assert.equal(researchInput.safeParse({ ...fixture.input, source: 'unsupported' }).success, false);
  const above = researchRead({ ...fixture.input, operator: 'gt' }, fixture.input.current_cutoff, fixture.current);
  assert.ok(Math.abs(above.probability! + comparison().current.probability! - 1) < 1e-12);
  const tail = researchRead({ ...fixture.input, threshold: 1000 }, fixture.input.current_cutoff, fixture.current);
  assert.ok(tail.quality_flags.includes('threshold_extrapolated'));
});
test('frozen JSON reproduces offline; CSV and Markdown carry matching original evidence', () => {
  const finding = packet(), c = finding.comparison;
  const json = exportResearch(finding, 'json');
  assert.equal(verifyFindingArithmetic(JSON.parse(json)).probabilities_checked, 2);
  const csv = exportResearch(finding, 'csv'), markdown = exportResearch(finding, 'markdown');
  for (const value of [fixture.reference.id, fixture.current.id, c.request.reference_cutoff,
    c.reference.snapshot!.recorded_at!, c.note]) {
    assert.ok(csv.includes(value)); assert.ok(markdown.includes(value));
  }
  assert.ok(csv.includes(String(c.change_pp)));
  assert.match(csv, /reference_quality_flags,current_quality_flags/);
  const tampered = JSON.parse(json);
  tampered.comparison.current.probability += .01;
  assert.throws(() => verifyFindingArithmetic(tampered), /verification failed/);
  const injection = packet(); injection.comparison.request.settlement_reference = '=IMPORTXML("x")';
  assert.ok(exportResearch(injection, 'csv').includes(`"'=IMPORTXML`));
});
