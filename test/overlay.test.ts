import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { OptionsDistributionSnapshot, Prisma } from '@prisma/client';
import { optionsFixture } from './helpers/optionsFixture.js';
import { fitOptionsDistribution, optionsCdf, optionsSurvival } from '../src/options/distribution.js';
import { fromOptions, probability } from '../src/intelligence/distributions.js';
import { buildOverlay, intervalProbability } from '../src/intelligence/overlay.js';

function record(at = Date.now() - 10_000) {
  const fit = fitOptionsDistribution(optionsFixture(at))!;
  const row: OptionsDistributionSnapshot = { id: 'overlay-test', source: 'deribit', asset: 'BTC',
    expiresAt: new Date(fit.expires_at), observedAt: new Date(at), recordedAt: new Date(at),
    modelVersion: fit.model_version, settlementReference: fit.settlement_reference, payload: fit as unknown as Prisma.JsonValue };
  return { row, fit, record: fromOptions(row, new Date()) };
}
test('versioned overlay preserves identity and density units; probabilities and cropped tails reconcile', () => {
  const { record: value, fit } = record();
  const contract = buildOverlay(value, new Date().toISOString());
  assert.equal(contract.contract_version, '1');
  assert.equal(contract.snapshot.id, value.id);
  assert.equal(contract.density_unit, '1/(USD/BTC)');
  assert.ok(!('inputs' in contract.snapshot));
  const domain = contract.plot!.domain;
  assert.ok(Math.abs(domain.probability + domain.lower_tail + domain.upper_tail - 1) < 1e-12);
  assert.ok(domain.probability < 1);
  assert.ok(Math.abs(intervalProbability(80, 120, fit.distribution.components) -
    (probability(value, 120, 'lte').probability - probability(value, 80, 'lte').probability)) < 1e-12);
  assert.ok(Math.abs(optionsCdf(contract.plot!.quantiles.p05, fit.distribution.components) - .05) < 1e-8);
  assert.ok(Math.abs(optionsCdf(contract.plot!.quantiles.p95, fit.distribution.components) - .95) < 1e-8);
  assert.equal(contract.availability, 'available');
  assert.equal(Date.parse(contract.valid_until), Date.parse(value.observed_at) + 180_000);
});
test('stale/expired snapshots are labelled and unusable fits never provide plotting data', () => {
  const { row } = record();
  const staleAt = new Date(row.observedAt.getTime() + 180_001);
  assert.equal(buildOverlay(fromOptions(row, staleAt), staleAt.toISOString()).availability, 'stale');
  const expiredAt = new Date(row.expiresAt.getTime() + 1);
  assert.equal(buildOverlay(fromOptions(row, expiredAt), expiredAt.toISOString()).availability, 'expired');
  const unusable = fromOptions(row, new Date());
  unusable.quality.usable = false;
  const rejected = buildOverlay(unusable, new Date().toISOString());
  assert.equal(rejected.availability, 'unusable');
  assert.equal(rejected.plot, null);
  unusable.source = 'derive';
  assert.throws(() => buildOverlay(unusable, new Date().toISOString()), /BTC Deribit/);
});
test('interval evaluation preserves small upper-tail mass and rejects invalid intervals', () => {
  const components = [{ mu: Math.log(100), sigma: .2, weight: 1 }];
  assert.ok(intervalProbability(600, 650, components) > 0);
  assert.equal(intervalProbability(600, 650, components), optionsSurvival(600, components) - optionsSurvival(650, components));
  for (const [low, high] of [[0, 100], [100, 90], [100, Infinity], [NaN, 200]]) {
    assert.throws(() => intervalProbability(low!, high!, components), /Invalid price interval/);
  }
});
