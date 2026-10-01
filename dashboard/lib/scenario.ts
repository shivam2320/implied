export type MixtureParams = {
  mu1: number;
  sigma1: number;
  mu2: number;
  sigma2: number;
  lambda: number;
};

export type ScenarioContract =
  | { id: string; title: string; kind: 'above'; strike: number }
  | { id: string; title: string; kind: 'below'; strike: number }
  | { id: string; title: string; kind: 'range'; lower: number; upper: number };

export type ScenarioPosition = {
  id: string;
  contractId: string;
  side: 'yes' | 'no';
  quantity: number;
  entryPrice: number;
};

export type PayoffRegion = {
  lower: number;
  upper: number;
  probability: number;
  pnl: number;
};

const SQRT_TWO = Math.SQRT2;
const SQRT_TWO_PI = Math.sqrt(2 * Math.PI);

function erf(value: number): number {
  const sign = value < 0 ? -1 : 1;
  const x = Math.abs(value);
  const t = 1 / (1 + 0.3275911 * x);
  const approximation = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return sign * approximation;
}

function normalCdf(value: number): number {
  return 0.5 * (1 + erf(value / SQRT_TWO));
}

export function isMixtureParams(value: unknown): value is MixtureParams {
  if (!value || typeof value !== 'object') return false;
  const params = value as Record<string, unknown>;
  return ['mu1', 'sigma1', 'mu2', 'sigma2', 'lambda'].every((key) => Number.isFinite(params[key]))
    && Number(params.sigma1) > 0
    && Number(params.sigma2) > 0
    && Number(params.lambda) >= 0
    && Number(params.lambda) <= 1;
}

export function mixtureCdf(price: number, params: MixtureParams): number {
  if (price <= 0) return 0;
  const logPrice = Math.log(price);
  return params.lambda * normalCdf((logPrice - params.mu1) / params.sigma1)
    + (1 - params.lambda) * normalCdf((logPrice - params.mu2) / params.sigma2);
}

export function mixturePdf(price: number, params: MixtureParams): number {
  if (price <= 0) return 0;
  const logPrice = Math.log(price);
  const lognormal = (mu: number, sigma: number) => {
    const z = (logPrice - mu) / sigma;
    return Math.exp(-0.5 * z * z) / (price * sigma * SQRT_TWO_PI);
  };
  return params.lambda * lognormal(params.mu1, params.sigma1)
    + (1 - params.lambda) * lognormal(params.mu2, params.sigma2);
}

export function mixtureQuantile(probability: number, params: MixtureParams): number {
  if (probability <= 0) return 0;
  if (probability >= 1) return Number.POSITIVE_INFINITY;
  let lower = Math.exp(Math.min(params.mu1 - 10 * params.sigma1, params.mu2 - 10 * params.sigma2));
  let upper = Math.exp(Math.max(params.mu1 + 10 * params.sigma1, params.mu2 + 10 * params.sigma2));
  for (let index = 0; index < 80; index += 1) {
    const midpoint = (lower + upper) / 2;
    if (mixtureCdf(midpoint, params) < probability) lower = midpoint;
    else upper = midpoint;
  }
  return (lower + upper) / 2;
}

/**
 * Applies an affine transform in log-price space around the fitted median.
 * A zero shift and width 1 reproduce the canonical distribution exactly.
 */
export function transformMixture(
  params: MixtureParams,
  median: number,
  medianShiftPct: number,
  widthMultiplier: number,
): MixtureParams {
  if (!(median > 0) || !(widthMultiplier > 0)) return params;
  const anchor = Math.log(median);
  const shiftedMedian = median * (1 + medianShiftPct / 100);
  if (!(shiftedMedian > 0)) return params;
  const shiftedAnchor = Math.log(shiftedMedian);
  return {
    mu1: shiftedAnchor + widthMultiplier * (params.mu1 - anchor),
    sigma1: params.sigma1 * widthMultiplier,
    mu2: shiftedAnchor + widthMultiplier * (params.mu2 - anchor),
    sigma2: params.sigma2 * widthMultiplier,
    lambda: params.lambda,
  };
}

export function contractProbability(contract: ScenarioContract, params: MixtureParams): number {
  if (contract.kind === 'above') return 1 - mixtureCdf(contract.strike, params);
  if (contract.kind === 'below') return mixtureCdf(contract.strike, params);
  return Math.max(0, mixtureCdf(contract.upper, params) - mixtureCdf(contract.lower, params));
}

export function contractSettlesYes(contract: ScenarioContract, price: number): boolean {
  if (contract.kind === 'above') return price >= contract.strike;
  if (contract.kind === 'below') return price <= contract.strike;
  return price >= contract.lower && price <= contract.upper;
}

function positionPnl(position: ScenarioPosition, contract: ScenarioContract, price: number): number {
  const settlesYes = contractSettlesYes(contract, price);
  const wins = position.side === 'yes' ? settlesYes : !settlesYes;
  const payout = wins ? position.quantity : 0;
  return payout - position.quantity * position.entryPrice;
}

export function payoffRegions(
  positions: ScenarioPosition[],
  contractsById: Map<string, ScenarioContract>,
  params: MixtureParams,
): PayoffRegion[] {
  const boundaries = new Set<number>([0]);
  for (const position of positions) {
    const contract = contractsById.get(position.contractId);
    if (!contract) continue;
    if (contract.kind === 'range') {
      boundaries.add(contract.lower);
      boundaries.add(contract.upper);
    } else boundaries.add(contract.strike);
  }
  const sorted = [...boundaries].filter((value) => Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
  const endpoints = [...sorted, Number.POSITIVE_INFINITY];
  const regions: PayoffRegion[] = [];
  for (let index = 0; index < endpoints.length - 1; index += 1) {
    const lower = endpoints[index]!;
    const upper = endpoints[index + 1]!;
    const sample = Number.isFinite(upper) ? (lower + upper) / 2 : Math.max(lower * 1.5, lower + 1);
    let pnl = 0;
    for (const position of positions) {
      const contract = contractsById.get(position.contractId);
      if (contract) pnl += positionPnl(position, contract, sample);
    }
    const probability = (Number.isFinite(upper) ? mixtureCdf(upper, params) : 1) - mixtureCdf(lower, params);
    regions.push({ lower, upper, probability: Math.max(0, probability), pnl });
  }
  return regions;
}

export function portfolioSummary(
  positions: ScenarioPosition[],
  contractsById: Map<string, ScenarioContract>,
  params: MixtureParams,
) {
  const regions = payoffRegions(positions, contractsById, params);
  const netCost = positions.reduce((sum, position) => sum + position.quantity * position.entryPrice, 0);
  const expectedPnl = regions.reduce((sum, region) => sum + region.probability * region.pnl, 0);
  const profitProbability = regions.reduce((sum, region) => sum + (region.pnl > 1e-9 ? region.probability : 0), 0);
  const values = regions.map((region) => region.pnl);
  return {
    regions,
    netCost,
    expectedPnl,
    profitProbability,
    maxProfit: values.length ? Math.max(...values) : 0,
    maxLoss: values.length ? Math.min(...values) : 0,
  };
}
