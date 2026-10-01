import assert from 'node:assert/strict';
import test from 'node:test';
import {
  contractProbability,
  mixtureCdf,
  mixtureQuantile,
  portfolioSummary,
  transformMixture,
  type MixtureParams,
  type ScenarioContract,
} from '../dashboard/lib/scenario.js';

const params: MixtureParams = { mu1: Math.log(100), sigma1: 0.1, mu2: Math.log(110), sigma2: 0.16, lambda: 0.65 };
const median = mixtureQuantile(0.5, params);

test('neutral scenario reproduces the canonical mixture', () => {
  const transformed = transformMixture(params, median, 0, 1);
  assert.deepEqual(transformed, params);
  for (const price of [70, 90, 100, 120, 150]) assert.equal(mixtureCdf(price, transformed), mixtureCdf(price, params));
});

test('median shift and width controls move only their named dimensions', () => {
  const shifted = transformMixture(params, median, 5, 1);
  assert.ok(Math.abs(mixtureQuantile(0.5, shifted) / median - 1.05) < 1e-6);
  const wider = transformMixture(params, median, 0, 1.5);
  assert.ok(Math.abs(mixtureQuantile(0.5, wider) / median - 1) < 1e-6);
  assert.equal(wider.lambda, params.lambda);
  assert.equal(wider.sigma1, params.sigma1 * 1.5);
});

test('terminal event probabilities use exact contract semantics', () => {
  const above: ScenarioContract = { id: 'a', title: 'above', kind: 'above', strike: 105 };
  const below: ScenarioContract = { id: 'b', title: 'below', kind: 'below', strike: 105 };
  const range: ScenarioContract = { id: 'r', title: 'range', kind: 'range', lower: 95, upper: 115 };
  assert.ok(Math.abs(contractProbability(above, params) + contractProbability(below, params) - 1) < 1e-12);
  assert.ok(Math.abs(contractProbability(range, params) - (mixtureCdf(115, params) - mixtureCdf(95, params))) < 1e-12);
});

test('portfolio expectation equals quantity times scenario probability less entry', () => {
  const contract: ScenarioContract = { id: 'a', title: 'above', kind: 'above', strike: 105 };
  const quantity = 25;
  const entryPrice = 0.42;
  const result = portfolioSummary([{ id: 'p', contractId: contract.id, side: 'yes', quantity, entryPrice }], new Map([[contract.id, contract]]), params);
  const expected = quantity * (contractProbability(contract, params) - entryPrice);
  assert.ok(Math.abs(result.expectedPnl - expected) < 1e-8);
  assert.ok(Math.abs(result.maxProfit - quantity * (1 - entryPrice)) < 1e-10);
  assert.ok(Math.abs(result.maxLoss + quantity * entryPrice) < 1e-10);
});

test('NO position uses the complementary event probability and payoff', () => {
  const contract: ScenarioContract = { id: 'a', title: 'above', kind: 'above', strike: 105 };
  const quantity = 10;
  const entryPrice = 0.55;
  const result = portfolioSummary([{ id: 'p', contractId: contract.id, side: 'no', quantity, entryPrice }], new Map([[contract.id, contract]]), params);
  const noProbability = 1 - contractProbability(contract, params);
  assert.ok(Math.abs(result.expectedPnl - quantity * (noProbability - entryPrice)) < 1e-8);
  assert.ok(Math.abs(result.maxProfit - quantity * (1 - entryPrice)) < 1e-10);
  assert.ok(Math.abs(result.maxLoss + quantity * entryPrice) < 1e-10);
});
