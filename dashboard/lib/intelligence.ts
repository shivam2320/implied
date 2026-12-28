import type { DistributionRecord, probability, compare } from '../../src/intelligence/distributions';
import { mixturePdf } from './scenario';
export type { DistributionRecord };
export type ProbabilityResult = ReturnType<typeof probability>;
export type ComparisonResult = ReturnType<typeof compare>;
export type Source = 'paradex' | 'derive' | 'deribit' | 'delta-india' | 'delta-global' | 'polymarket';
export type Series = { expires_at: string; model_version: string; latest_observed_at: string; snapshots: number };
export type SeriesPage = { series: Series[]; next_offset: number | null };
export type HistoryPage = { distributions: DistributionRecord[]; next_cursor: string | null };
export type SourceState = { source: Source; status: string; observed_at: string | null; distribution_id: string | null; flags: string[] };
export type Status = { checked_at: string; ready: boolean; sources: SourceState[] };
export const sourceNames: Record<Source, string> = { paradex: 'Paradex', derive: 'Derive', deribit: 'Deribit', 'delta-india': 'Delta India', 'delta-global': 'Delta Global', polymarket: 'Polymarket' };
export const path = (route: string, query: Record<string, string>) => `/intelligence/BTC/${route}?${new URLSearchParams(query)}`;
export const seriesKey = (s: Series) => JSON.stringify([s.expires_at, s.model_version]);
export const utc = (value: string | null) => value ? new Date(value).toISOString().replace('T', ' ').replace('.000Z', ' UTC').replace('Z', ' UTC') : 'Unknown';
export const measureLabel = (measure: DistributionRecord['measure']) => measure === 'risk_neutral' ? 'Options-implied · risk-neutral' : 'Prediction-market-implied';
export const percent = (p: number) => p === 0 ? '0%' : p > 0.9999 && p < 1 ? '>99.99%' : p < 0.0001 ? `${(p * 100).toExponential(2)}%` : `${(p * 100).toFixed(2)}%`;
export const flagLabel = (flag: string) => ({
  model_dependent_tails: 'Tails depend on the fitted model', probability_uncertainty_unavailable: 'Calibrated probability interval unavailable',
  settlement_definition_unknown: 'Settlement identity is unverified', nonterminal_or_unknown_inputs: 'Contains touch/barrier or unknown contracts',
  stale: 'Input quotes are stale at the selected cutoff', expired: 'Contract had expired at the selected cutoff',
  unusable_fit: 'Fit does not meet probability-quality requirements', fit_quality_warning: 'Fit quality warning',
  quote_freshness_unverified: 'Input quote freshness could not be verified', threshold_extrapolated: 'Threshold is outside quoted strikes',
  future_quote: 'Input quote is later than the observation', quotes_rejected: 'Some input quotes were rejected',
  fit_outside_spread: 'Fit error exceeds quoted spreads',
  contract_identity_unknown: 'Recorded contract rules are incomplete',
  outside_retention_window: 'This cutoff is outside the retained historical window',
  snapshot_identity_mismatch: 'Contract set, settlement or model differs from the selected research question',
  options_volatility_not_applicable: 'Options IV and skew do not apply to prediction-market prices',
} as Record<string, string>)[flag] || flag.replace(/_/g, ' ');
export function errorMessage(error: unknown): string {
  const e = error as { status?: number; message?: string; details?: { reasons?: string[] } };
  if (e.status === 401) return 'API key not accepted. Update the dashboard API key, then retry.';
  if (e.status === 429) return 'Request limit reached. Wait a minute, then retry.';
  if (e.status === 503) return 'Distribution storage is unavailable. Retry shortly.';
  if (e.status != null && e.status >= 500) return 'Research service is unavailable. Check the API connection, then retry.';
  const reasons = e.details?.reasons?.map((s) => ({ expiry_mismatch: 'Expiries differ', settlement_mismatch_or_unknown: 'Settlement references differ or are unverified', observation_time_mismatch: 'Observations are more than 60 seconds apart', nonterminal_contract: 'A contract is not terminal', quality_unavailable: 'A fit is stale or unusable', same_source: 'Choose a different source' } as Record<string, string>)[s] || s).join('; ');
  return reasons || e.message || 'Unable to load measurements. Retry the request.';
}
/** Plot only: reuse the dashboard's lognormal density; probabilities come from the API. */
export function densityPoints(record: DistributionRecord) {
  const d = record.distribution;
  const cs = d.family === 'positive_lognormal_basis' ? d.components : [
    { mu: d.params.mu1, sigma: d.params.sigma1, weight: d.params.lambda },
    { mu: d.params.mu2, sigma: d.params.sigma2, weight: 1 - d.params.lambda },
  ];
  const active = cs.filter((c) => c.weight > 0);
  const lo = Math.max(-700, Math.min(...active.map((c) => c.mu - 4 * c.sigma)));
  const hi = Math.min(700, Math.max(...active.map((c) => c.mu + 4 * c.sigma)));
  return Array.from({ length: 241 }, (_, i) => {
    const price = Math.exp(lo + (hi - lo) * i / 240);
    const density = active.reduce((sum, c) => sum + c.weight * mixturePdf(price, { mu1: c.mu, mu2: c.mu, sigma1: c.sigma, sigma2: c.sigma, lambda: 1 }), 0);
    return { price, density };
  });
}
