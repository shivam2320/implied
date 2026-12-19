import { test } from 'node:test';
import assert from 'node:assert/strict';
import { densityPoints, errorMessage, percent, path } from '../dashboard/lib/intelligence.js';
import type { DistributionRecord } from '../dashboard/lib/intelligence.js';

test('density preview preserves the fitted mixture and does not confuse density with probability', () => {
  const record = { distribution: { family: 'mixture_lognormal', params: { mu1: Math.log(100), mu2: Math.log(100), sigma1: .2, sigma2: .2, lambda: .3 } } } as DistributionRecord;
  const points = densityPoints(record);
  assert.equal(points.length, 241);
  assert.ok(points.every((p, i) => Number.isFinite(p.density) && p.density >= 0 && (i === 0 || p.price > points[i - 1]!.price)));
  const mass = points.slice(1).reduce((sum, p, i) => sum + (p.price - points[i]!.price) * (p.density + points[i]!.density) / 2, 0);
  assert.ok(Math.abs(mass - 1) < .001);
  const basis = { distribution: { family: 'positive_lognormal_basis', components: [{ mu: Math.log(100), sigma: .2, weight: 1 }] } } as DistributionRecord;
  densityPoints(basis).forEach((p, i) => { assert.equal(p.price, points[i]!.price); assert.ok(Math.abs(p.density - points[i]!.density) < 1e-14); });
});

test('UI preserves very small nonzero probabilities and explains incompatible contracts', () => {
  assert.notEqual(percent(1e-100), '0%');
  assert.equal(percent(.999999), '>99.99%');
  assert.equal(percent(0), '0%'); assert.equal(percent(.5), '50.00%');
  assert.match(errorMessage({ status: 401 }), /API key/);
  assert.match(errorMessage({ details: { reasons: ['expiry_mismatch', 'settlement_mismatch_or_unknown'] } }), /Expiries differ; Settlement/);
  const url = path('series', { model_version: 'v1+a&b', as_of: '2026-12-09T07:00:00+01:00' });
  assert.equal(new URL(url, 'http://localhost').searchParams.get('model_version'), 'v1+a&b');
});
