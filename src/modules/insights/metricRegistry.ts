export type MetricProvenance = 'observed' | 'derived' | 'fitted';
export type MetricScope = 'exact_settlement' | 'spot_context';

export interface MetricDefinition {
  id: string;
  label: string;
  provenance: MetricProvenance;
  scope: MetricScope;
  unit: 'usd' | 'probability' | 'percent' | 'sigma' | 'count' | 'index';
  methodology: string;
  minimum_data: string;
}

export const DASHBOARD_CONTRACT_VERSION = 'exact-settlement-dashboard@3';

/**
 * Public contract for every measurement in the canonical exact-settlement
 * dashboard. Labels describe measurements, never actions or recommendations.
 */
export const DASHBOARD_METRICS: readonly MetricDefinition[] = [
  { id: 'spot', label: 'Spot reference', provenance: 'observed', scope: 'spot_context', unit: 'usd', methodology: 'Latest reference spot used when the fit was produced.', minimum_data: 'One valid reference-price observation.' },
  { id: 'crowd_implied_median', label: 'Crowd-implied median', provenance: 'fitted', scope: 'exact_settlement', unit: 'usd', methodology: 'P50 of the quality-gated lognormal-family terminal-price distribution recorded by model version and family.', minimum_data: 'A quality-gated exact-settlement fit.' },
  { id: 'probability_above_spot', label: 'P(finish above spot)', provenance: 'fitted', scope: 'exact_settlement', unit: 'probability', methodology: 'Survival probability of the fitted terminal distribution evaluated at fit-time spot.', minimum_data: 'A quality-gated exact-settlement fit and spot anchor.' },
  { id: 'expected_range_50', label: '50% expected range', provenance: 'fitted', scope: 'exact_settlement', unit: 'usd', methodology: 'P25 to P75 of the fitted terminal distribution.', minimum_data: 'A quality-gated exact-settlement fit.' },
  { id: 'expected_range_90', label: '90% expected range', provenance: 'fitted', scope: 'exact_settlement', unit: 'usd', methodology: 'P05 to P95 of the fitted terminal distribution.', minimum_data: 'A quality-gated exact-settlement fit.' },
  { id: 'annualized_dispersion', label: 'Annualized implied dispersion', provenance: 'fitted', scope: 'exact_settlement', unit: 'percent', methodology: 'Mixture log-return dispersion divided by square-root time to settlement.', minimum_data: 'A quality-gated fit with positive time to settlement.' },
  { id: 'dispersion_gap', label: 'Dispersion gap', provenance: 'derived', scope: 'exact_settlement', unit: 'percent', methodology: 'Fitted terminal log-width minus the realized-volatility reference width.', minimum_data: 'A fitted distribution and realized-volatility reference.' },
  { id: 'drift', label: 'Distribution drift', provenance: 'fitted', scope: 'exact_settlement', unit: 'sigma', methodology: 'Median displacement from spot normalized by fitted distribution width.', minimum_data: 'A quality-gated exact-settlement fit.' },
  { id: 'skew_5pct', label: '5% tail skew', provenance: 'fitted', scope: 'exact_settlement', unit: 'probability', methodology: 'P(finish above spot +5%) minus P(finish below spot -5%).', minimum_data: 'A quality-gated exact-settlement fit.' },
  { id: 'tail_probability', label: 'Downside threshold probability', provenance: 'fitted', scope: 'exact_settlement', unit: 'probability', methodology: 'Fitted terminal CDF evaluated at the displayed downside threshold.', minimum_data: 'A quality-gated exact-settlement fit.' },
  { id: 'expected_shortfall', label: 'Expected shortfall', provenance: 'fitted', scope: 'exact_settlement', unit: 'percent', methodology: 'Conditional mean terminal return below the displayed fitted quantile.', minimum_data: 'A quality-gated exact-settlement fit.' },
  { id: 'fit_rmse', label: 'Fit RMSE', provenance: 'derived', scope: 'exact_settlement', unit: 'probability', methodology: 'Root-mean-square probability residual across constraints used by the fit.', minimum_data: 'At least five usable constraints.' },
  { id: 'market_count', label: 'Fitted markets', provenance: 'observed', scope: 'exact_settlement', unit: 'count', methodology: 'Number of exact-settlement market constraints admitted to the fit.', minimum_data: 'One classified market constraint.' },
  { id: 'effective_markets', label: 'Effective markets', provenance: 'derived', scope: 'exact_settlement', unit: 'count', methodology: 'Weight-adjusted effective constraint count from the fit diagnostics.', minimum_data: 'A completed fit with constraint weights.' },
  { id: 'weight_hhi', label: 'Weight concentration', provenance: 'derived', scope: 'exact_settlement', unit: 'index', methodology: 'Herfindahl concentration of normalized fit weights.', minimum_data: 'A completed fit with constraint weights.' },
  { id: 'largest_residual', label: 'Largest residual', provenance: 'derived', scope: 'exact_settlement', unit: 'probability', methodology: 'Largest absolute model-minus-market probability residual.', minimum_data: 'A completed fit.' },
  { id: 'strike_coverage', label: 'Strike coverage', provenance: 'derived', scope: 'exact_settlement', unit: 'percent', methodology: 'Breadth and balance of usable strikes around spot.', minimum_data: 'Classified exact-settlement threshold markets.' },
  { id: 'quote_midpoint', label: 'CLOB midpoint', provenance: 'observed', scope: 'exact_settlement', unit: 'probability', methodology: 'Arithmetic midpoint of the latest executable best bid and ask.', minimum_data: 'Both a live best bid and best ask.' },
  { id: 'quote_depth', label: 'Depth within 1 cent', provenance: 'observed', scope: 'exact_settlement', unit: 'usd', methodology: 'Executable CLOB depth measured within one cent of the top of book.', minimum_data: 'A live CLOB book.' },
] as const;
