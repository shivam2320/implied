import { normalCdf, normalSurvivalStable } from '../analytics/sentimentCore/numeric.js';
import type { DensityComponent } from './types.js';

/** Shared by the probability API and interactive charts; no fitter or storage dependencies. */
export function optionsCdf(price: number, components: DensityComponent[]): number {
  if (price <= 0) return 0;
  return components.reduce((sum, c) => sum + c.weight * normalCdf((Math.log(price) - c.mu) / c.sigma), 0);
}

/** Direct survival evaluation avoids cancellation for small upper-tail probabilities. */
export function optionsSurvival(price: number, components: DensityComponent[]): number {
  if (price <= 0) return 1;
  return components.reduce((sum, c) => sum + c.weight * normalSurvivalStable((Math.log(price) - c.mu) / c.sigma), 0);
}

export function optionsPdf(price: number, components: DensityComponent[]): number {
  if (price <= 0) return 0;
  return components.reduce((sum, c) => sum + c.weight * Math.exp(-0.5 * ((Math.log(price) - c.mu) / c.sigma) ** 2) / (price * c.sigma * Math.sqrt(2 * Math.PI)), 0);
}

export function quantile(p: number, cs: DensityComponent[]): number {
  let lo = 0;
  let hi = Math.exp(Math.max(...cs.map((c) => c.mu + 10 * c.sigma)));
  for (let i = 0; i < 70; i++) {
    const mid = (lo + hi) / 2;
    if (optionsCdf(mid, cs) < p) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}
