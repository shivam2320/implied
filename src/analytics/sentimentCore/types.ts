/**
 * Shared types for the distribution-fitted sentiment pipeline.
 */

export type ConstraintKind = 'UP_DOWN' | 'ABOVE' | 'RANGE' | 'DIP';
export type ExpiryBucket = 'daily' | 'weekly' | 'monthly' | 'longer';

/**
 * A single market's contribution to the distribution fit.
 *
 * Sign / convention notes (verified & documented per Module 4 requirement):
 *   • `pRaw` is the market's native quote used directly by the fit's constraint
 *     form (see `distribution.ts`): UP side for UP_DOWN, YES for ABOVE, inside
 *     prob for RANGE, and the *touch* probability for DIP.
 *   • "down" UP_DOWN quotes are physically flipped to the up side in Module 1, so
 *     the fit and momentum both see an up-convention quote.
 *   • DIP is NOT flipped (that would break the reflection constraint F(K)=p/2), so
 *     it carries `bullishSign = -1`; momentum orients every market to bullish via
 *     `bullishSign` rather than mutating `pRaw`.
 */
export interface MarketConstraint {
  marketId: string;
  kind: ConstraintKind;
  strikes: readonly number[]; // (K,) or (K1,K2) or (S_open,)
  pRaw: number; // book mid, fit convention (see above)
  pDebiased: number; // filled by Module 3; == pRaw until then
  weight: number;
  tauYears: number; // time to expiry, in years
  tauHours: number; // convenience: time to expiry, in hours
  expiryBucket: ExpiryBucket;
  depthUsd: number;
  oiUsd: number;
  bullishSign: 1 | -1 | 0; // native-quote-up → bullish (+1), bearish (-1), neutral (0)
}

/** Mixture parameters θ = (μ1, σ1, μ2, σ2, λ). */
export interface MixtureParams {
  mu1: number;
  sigma1: number;
  mu2: number;
  sigma2: number;
  lambda: number;
}

/** Per-market residual from a fit. */
export interface FitResidual {
  marketId: string;
  modelP: number;
  marketP: number;
  residual: number; // modelP − marketP (native quote units)
  weight: number;
}

export interface Dislocation {
  marketId: string;
  modelP: number;
  marketP: number;
  residual: number;
  weight: number;
}

/** Result of fitting one (asset, bucket). */
export interface BucketFit {
  bucket: ExpiryBucket;
  params: MixtureParams;
  fitRmse: number;
  residuals: FitResidual[];
  medianF: number;
  drift: number;
  skew5: number;
  bias: number;
  sigmaMix: number;
  sigmaRefSqrtTau: number;
  deribitDivergence: number; // σ_mix − σ_ref·√τ
  nMarkets: number;
  dislocations: Dislocation[];
  tauYears: number;
  coverage: number; // strike-balance 0..0.5 (0 = one-sided ladder → drift/skew damped)
  iterations: number; // solver iterations (for logging)
  solveMs: number; // solver wall time (for logging)
}
