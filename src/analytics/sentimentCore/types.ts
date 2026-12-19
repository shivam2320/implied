/**
 * Shared types for the distribution-fitted sentiment pipeline.
 */

export type ConstraintKind = 'UP_DOWN' | 'ABOVE' | 'TOUCH_UP' | 'RANGE' | 'DIP';
export type ExpiryBucket = 'daily' | 'weekly' | 'monthly' | 'longer';

/**
 * A single market's contribution to the distribution fit.
 *
 * Sign / convention notes (verified & documented per Module 4 requirement):
 *   • `pRaw` is the market's native quote used directly by the fit's constraint
 *     form (see `distribution.ts`): UP side for UP_DOWN, terminal YES for ABOVE,
 *     inside prob for RANGE, and native barrier probability for TOUCH_UP / DIP.
 *   • "down" UP_DOWN quotes are physically flipped to the up side in Module 1, so
 *     the fit and momentum both see an up-convention quote.
 *   • Touch quotes are not binary complements of terminal probabilities. DIP
 *     carries `bullishSign = -1`; TOUCH_UP carries +1.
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
  expiryMs?: number; // exact settlement timestamp; optional only for legacy/test fixtures
  expiryBucket: ExpiryBucket;
  depthUsd: number;
  oiUsd: number;
  bullishSign: 1 | -1 | 0; // native-quote-up → bullish (+1), bearish (-1), neutral (0)
  // Immutable audit fields copied from the exact point-in-time input. `pRaw`
  // may be complemented into the fitter's ABOVE convention; `nativeP` never is.
  nativeP?: number;
  complemented?: boolean;
  bestBid?: number;
  bestAsk?: number;
  spread?: number;
  quoteObservedAtMs?: number;
  referenceSource?: string | null;
  referenceObservedAtMs?: number | null;
  barrierCheckedThroughMs?: number | null;
  contractMetadata?: { title: string; ruleText: string | null; expiresAt: string };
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

export interface FitDiagnostics {
  modelFamily: 'mixture_lognormal_5p' | 'lognormal_2p';
  fallbackFrom?: {
    modelFamily: 'mixture_lognormal_5p';
    reasons: string[];
  };
  effectiveMarkets: number; // Kish effective sample size from normalized fit weights
  weightHhi: number; // sum(normalized weight²); 1/n is evenly weighted, 1 is one-market dominated
  maxAbsResidual: number; // largest native-quote |model − market| residual
  boundaryFlags: string[]; // fitted parameters sitting on optimizer bounds
  constraintKinds: Record<string, number>; // raw composition: terminal, touch, range, session-close
  identification: {
    status: 'identified' | 'underidentified';
    jacobianRank: number; // local rank of market quotes with respect to the five free parameters
    parameterCount: number;
    conditionNumber: number | null; // null when rank-deficient
    singularValues: number[];
  };
  qualityGate: {
    status: 'passed' | 'warning' | 'failed';
    reasons: string[];
  };
}

/** Result of fitting one (asset, bucket). */
export interface BucketFit {
  modelFamily: 'mixture_lognormal_5p' | 'lognormal_2p';
  bucket: ExpiryBucket;
  expiryMs: number | null; // exact settlement shared by every constraint in this fit
  params: MixtureParams;
  fitRmse: number;
  residuals: FitResidual[];
  medianF: number;
  drift: number;
  skew5: number;
  bias: number;
  sigmaMix: number;
  sigmaRefSqrtTau: number;
  dispersionGap: number; // σ_mix − σ_ref·√τ
  nMarkets: number;
  diagnostics: FitDiagnostics;
  dislocations: Dislocation[];
  tauYears: number;
  coverage: number; // strike-balance 0..0.5 (0 = one-sided ladder → drift/skew damped)
  iterations: number; // solver iterations (for logging)
  solveMs: number; // solver wall time (for logging)
  estimatorUncertainty?: EstimatorUncertainty | null;
}

export interface UncertaintyInterval { low: number; high: number }
export interface EstimatorUncertainty {
  method: 'bayesian_constraint_bootstrap';
  attempts: number;
  successful: number;
  median: UncertaintyInterval;
  p05: UncertaintyInterval;
  p95: UncertaintyInterval;
  probability_above_spot: UncertaintyInterval;
  probability_down_10pct: UncertaintyInterval;
  probability_up_10pct: UncertaintyInterval;
}
