import type { SpotReference } from './referencePrice.js';

export const OPTIONS_SOURCES = ['deribit', 'derive', 'paradex', 'delta-india', 'delta-global'] as const;
export type OptionsSource = typeof OPTIONS_SOURCES[number];
export const OPTIONS_SOURCE_NAMES: Record<OptionsSource, string> = {
  deribit: 'Deribit', derive: 'Derive', paradex: 'Paradex', 'delta-india': 'Delta India', 'delta-global': 'Delta Global',
};

/** Premiums are USD per one unit of underlying, regardless of contract size. */
export interface OptionQuote {
  instrument: string;
  strike: number;
  type: 'call' | 'put';
  bid: number;
  ask: number;
  observedAt: number;
}

export interface OptionChain {
  source: OptionsSource;
  asset: string;
  expiresAt: number;
  observedAt: number;
  spot: number;
  spotReference?: SpotReference | null;
  forward: number | null;
  discountFactor: number;
  settlementReference: string;
  quotes: OptionQuote[];
}

export interface DensityComponent { mu: number; sigma: number; weight: number }

export interface OptionsDistribution {
  source: OptionsSource;
  asset: string;
  series_id: string;
  observed_at: string;
  expires_at: string;
  settlement_reference: string;
  measure: 'risk_neutral';
  method: 'breeden_litzenberger';
  model_version: string;
  spot: number;
  spot_reference?: SpotReference | null;
  forward: number;
  discount_factor: number;
  distribution: {
    family: 'positive_lognormal_basis';
    components: DensityComponent[];
    median: number;
    p05: number;
    p25: number;
    p75: number;
    p95: number;
    probability_above_spot: number;
    points: Array<{ price: number; density: number; cumulative: number }>;
  };
  quality: {
    quote_count: number;
    strike_count: number;
    rejected_quotes: number;
    oldest_quote_at: string;
    rmse_usd: number;
    spread_normalized_rmse: number;
    strike_min: number;
    strike_max: number;
    extrapolated_probability: number;
    forward_source: 'exchange' | 'put_call_parity';
  };
  inputs: OptionQuote[];
  assumptions: string[];
}
