import type { DistributionRecord } from './intelligence';
import { optionsCdf, optionsPdf, optionsSurvival, quantile } from '../../src/options/probability';

export type ChartMode = 'below' | 'above' | 'between' | 'outside' | 'percentile';
export type ChartDistribution = Pick<DistributionRecord, 'spot' | 'distribution' | 'measure'> & {
  quality?: { diagnostics?: unknown };
};
export function chartComponents(record: ChartDistribution) {
  const d = record.distribution;
  return (d.family === 'positive_lognormal_basis' ? d.components : [
    { mu: d.params.mu1, sigma: d.params.sigma1, weight: d.params.lambda },
    { mu: d.params.mu2, sigma: d.params.sigma2, weight: 1 - d.params.lambda },
  ]).filter(component => component.weight > 0);
}
export const chartQuantile = (record: ChartDistribution, p: number) => quantile(p, chartComponents(record));
export const chartPdf = (record: ChartDistribution, price: number) => optionsPdf(price, chartComponents(record));

/** Full fitted mass, never the area of a cropped/rendered polyline. */
export function chartProbability(record: ChartDistribution | null, mode: ChartMode, low: number, high?: number): number | null {
  if (!record || !Number.isFinite(low) || low <= 0) return null;
  const cs = chartComponents(record), below = optionsCdf(low, cs);
  if (mode === 'below' || mode === 'percentile') return below;
  if (mode === 'above') return optionsSurvival(low, cs);
  if (high == null || !Number.isFinite(high) || high <= low) return null;
  const value = mode === 'outside' ? below + optionsSurvival(high, cs) :
    below > 0.5 ? optionsSurvival(low, cs) - optionsSurvival(high, cs) : optionsCdf(high, cs) - below;
  return Math.max(0, Math.min(1, value));
}
export function chartExtrapolated(record: ChartDistribution | null, prices: number[]) {
  const diagnostics = record?.quality?.diagnostics as { strike_min?: number; strike_max?: number } | null;
  return !!diagnostics && diagnostics.strike_min != null && diagnostics.strike_max != null &&
    prices.some(price => price < diagnostics.strike_min! || price > diagnostics.strike_max!);
}
