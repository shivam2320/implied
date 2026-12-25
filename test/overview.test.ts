import { test } from 'node:test';
import assert from 'node:assert/strict';
import { researchFixture } from './helpers/researchFixture.js';
import { assembleResearch, researchRead } from '../src/intelligence/research.js';
import { buildMarketOverview } from '../src/intelligence/overview.js';
import { probability } from '../src/intelligence/distributions.js';
import { optionsCdf } from '../src/options/distribution.js';

const fixture = researchFixture();
const reference = () => researchRead(fixture.input, fixture.input.reference_cutoff, fixture.reference);
const current = () => researchRead(fixture.input, fixture.input.current_cutoff, fixture.current);
const overview = () => buildMarketOverview(assembleResearch(fixture.input, reference(), current()));

test('overview fixes outcome prices to reference spot and ranks reconciled changes', () => {
  const result = overview();
  assert.equal(result.grid.anchor_spot, 100);
  assert.equal(result.grid.anchor_cutoff, fixture.input.reference_cutoff);
  assert.deepEqual(result.outcomes.map(r => r.threshold).sort((a, b) => a - b), [80, 90, 110, 120]);
  for (const [i, row] of result.outcomes.entries()) {
    const before = probability(reference().evidence!, row.threshold, row.operator).probability;
    const after = probability(current().evidence!, row.threshold, row.operator).probability;
    assert.equal(row.reference_probability, before);
    assert.equal(row.current_probability, after);
    assert.equal(row.change_pp, (after - before) * 100);
    if (i) assert.ok(Math.abs(result.outcomes[i - 1]!.change_pp!) >= Math.abs(row.change_pp!));
  }
  assert.ok(result.brief.headline.includes(String(result.outcomes[0]!.threshold)));
  assert.equal(result.brief.statements.length, 2);
});

test('1/2/3 sigma-equivalent bands contain the claimed central probability mass', () => {
  const result = overview();
  for (const side of ['reference', 'current'] as const) {
    const distribution = result.comparison[side].evidence!.distribution;
    assert.equal(distribution.family, 'positive_lognormal_basis');
    if (distribution.family !== 'positive_lognormal_basis') return;
    assert.equal(result.ranges[side].length, 3);
    assert.deepEqual(result.ranges[side].map(band => Number((band.mass * 100).toFixed(2))), [68.27, 95.45, 99.73]);
    for (const band of result.ranges[side]) {
      assert.ok(Math.abs(optionsCdf(band.high, distribution.components) - optionsCdf(band.low, distribution.components) - band.mass) < 1e-8);
      assert.ok(Math.abs(optionsCdf(band.low, distribution.components) - (1 - band.mass) / 2) < 1e-8);
    }
  }
});

test('missing reference allows current ranges but never a ranked change or directional brief', () => {
  const missing = researchRead(fixture.input, fixture.input.reference_cutoff, null);
  const result = buildMarketOverview(assembleResearch(fixture.input, missing, current()));
  assert.equal(result.grid.reference_available, false);
  assert.equal(result.grid.anchor_spot, 95);
  assert.equal(result.ranges.reference.length, 0);
  assert.equal(result.ranges.current.length, 3);
  assert.ok(result.outcomes.every(row => row.reference_probability === null && row.change_pp === null));
  assert.match(result.brief.headline, /unavailable/);
});

test('stale or rejected current observation cannot supply current ranges or changes', () => {
  for (const unavailable of [
    researchRead(fixture.input, new Date(Date.parse(fixture.input.current_cutoff) + 200000).toISOString(), fixture.current),
    researchRead(fixture.input, fixture.input.current_cutoff, fixture.current, {
      id: 'rejected', status: 'rejected', reason: 'fit_failed', observed_at: fixture.input.current_cutoff, recorded_at: fixture.input.current_cutoff,
    }),
  ]) {
    const result = buildMarketOverview(assembleResearch(fixture.input, reference(), unavailable));
    assert.equal(result.ranges.current.length, 0);
    assert.ok(result.outcomes.every(row => row.current_probability === null && row.change_pp === null));
    assert.match(result.brief.headline, /unavailable/);
  }
});

test('no eligible observations yields no invented levels, ranges or probabilities', () => {
  const result = buildMarketOverview(assembleResearch(fixture.input,
    researchRead(fixture.input, fixture.input.reference_cutoff, null),
    researchRead(fixture.input, fixture.input.current_cutoff, null)));
  assert.equal(result.grid.anchor_spot, null);
  assert.deepEqual(result.outcomes, []);
  assert.deepEqual(result.ranges, { reference: [], current: [] });
});
