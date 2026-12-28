import { test } from 'node:test';
import assert from 'node:assert/strict';
import { researchFixture } from '../../test/helpers/researchFixture.js';
import { researchRead } from '../../src/intelligence/research.js';
import { probability } from '../../src/intelligence/distributions.js';
import { chartProbability, chartQuantile, chartExtrapolated } from '../lib/researchChart.js';
import { IMPLIED_RANGE_BANDS } from '../../src/options/ranges.js';
import { mixtureCdf } from '../../src/analytics/sentimentCore/distribution.js';
import type { ChartDistribution } from '../lib/researchChart.js';

const fixture = researchFixture();
const current = researchRead(fixture.input, fixture.input.current_cutoff, fixture.current).evidence!;
test('interactive below/above readouts match the authoritative backend probability evaluator', () => {
  for (const price of [1, 60, 90, 100, 130, 1000]) {
    assert.equal(chartProbability(current, 'below', price), probability(current, price, 'lte').probability);
    assert.equal(chartProbability(current, 'above', price), probability(current, price, 'gt').probability);
    assert.ok(Math.abs(chartProbability(current, 'below', price)! + chartProbability(current, 'above', price)! - 1) < 1e-12);
  }
});
test('between/outside are complementary full-distribution probabilities, including extreme tails', () => {
  for (const [low, high] of [[60, 90], [90, 110], [500, 1000]]) {
    const inside = chartProbability(current, 'between', low!, high!)!, outside = chartProbability(current, 'outside', low!, high!)!;
    assert.ok(inside >= 0 && inside <= 1);
    assert.ok(Math.abs(inside + outside - 1) < 1e-12);
    assert.ok(Math.abs(inside - (probability(current, high!, 'lte').probability - probability(current, low!, 'lte').probability)) < 1e-12);
  }
});
test('range presets and percentile probes use the same fitted quantiles', () => {
  for (const { mass } of IMPLIED_RANGE_BANDS) {
    const low = chartQuantile(current, (1 - mass) / 2), high = chartQuantile(current, (1 + mass) / 2);
    assert.ok(Math.abs(chartProbability(current, 'between', low, high)! - mass) < 1e-8);
  }
  for (const p of [.001, .25, .5, .99]) assert.ok(Math.abs(chartProbability(current, 'percentile', chartQuantile(current, p))! - p) < 1e-8);
});
test('missing readings and invalid inputs cannot produce numeric chart probabilities', () => {
  assert.equal(chartProbability(null, 'below', 100), null);
  for (const value of [NaN, Infinity, 0, -1]) assert.equal(chartProbability(current, 'below', value), null);
  for (const upper of [undefined, NaN, Infinity, 90, 80]) assert.equal(chartProbability(current, 'between', 90, upper), null);
  assert.equal(chartExtrapolated(current, [1, 1000]), true);
  assert.equal(chartExtrapolated(current, [90, 100]), false);
});
test('prediction-market explorer preserves mixture probabilities, range mass and percentile prices', () => {
  const params = { mu1: Math.log(48000), sigma1: .08, mu2: Math.log(53000), sigma2: .14, lambda: .7 };
  const record: ChartDistribution = { spot: 49000, measure: 'prediction_market_implied', distribution: { family: 'mixture_lognormal', params } };
  for (const price of [20000, 48000, 52000, 90000]) {
    assert.ok(Math.abs(chartProbability(record, 'below', price)! - mixtureCdf(price, params)) < 1e-6);
    assert.ok(Math.abs(chartProbability(record, 'above', price)! + chartProbability(record, 'below', price)! - 1) < 1e-12);
  }
  for (const { mass } of IMPLIED_RANGE_BANDS) {
    const lower = chartQuantile(record, (1 - mass) / 2), upper = chartQuantile(record, (1 + mass) / 2);
    assert.ok(Math.abs(chartProbability(record, 'between', lower, upper)! - mass) < 1e-8);
    assert.ok(Math.abs(chartProbability(record, 'outside', lower, upper)! - (1 - mass)) < 1e-8);
  }
  assert.ok(Math.abs(chartProbability(record, 'below', chartQuantile(record, .95))! - .95) < 1e-8);
});
