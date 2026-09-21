/**
 * Sentiment-core configuration.
 *
 * Every tunable constant for the distribution-fitted sentiment pipeline lives
 * here — nothing is hardcoded in the module bodies (see cross-cutting req #2).
 * These are algorithm tunables (not deployment/env config), so they live in code
 * as a single frozen object; individual values can be overridden per-process by
 * passing a partial override to the pipeline entrypoints.
 */

export interface SentimentCoreConfig {
  inputs: {
    depthRefUsd: number; // depth within ±1¢ that saturates the size term
    bookAgeHalflifeHours: number; // exp(-age/halflife) freshness decay
    spreadCap: number; // spread (prob units) at/above which weight → 0
    maxSpread: number; // exclude a market if spread ≥ this
    minTauMinutes: number; // exclude a market with less time-to-expiry than this
    maxBookAgeHours: number; // exclude if no book change in this many hours
    intradayMinHours: number; // event/intraday horizon floor for inclusion
  };
  buckets: {
    daily: [number, number]; // [minDays, maxDays)
    weekly: [number, number];
    monthly: [number, number];
    longer: [number, number];
  };
  fit: {
    gamma: number; // vol-anchoring regularization weight
    sigmaBounds: [number, number];
    lambdaBounds: [number, number];
    muHalfWidth: number; // μ ∈ ln(spot) ± this
    refitIntervalSec: number;
    coldSigma1Factor: number; // σ1 = factor · σ_ref·√τ on cold start
    coldSigma2Factor: number;
    coldLambda: number;
    skewMoneyness: number; // ±5% strikes for the risk-reversal skew
    driftTauFloorHours: number; // floor τ in the drift denominator (σ_ref·√τ→0 near expiry amplifies median noise)
    fallbackAnnualVol: number; // σ_ref used when neither options IV nor realized vol resolves
    dislocationThreshold: number; // |residual| beyond which a market is a dislocation
    minEffectiveMarkets: number; // must cover the five free parameters after weight concentration
    minEffectiveMarketsFallback: number; // two-parameter lognormal fallback
    identificationRankTolerance: number; // singular values below max·tol do not identify a parameter direction
    maxIdentificationCondition: number; // reject numerically fragile full-rank fits
    maxAcceptedRmse: number; // native probability-unit fit error ceiling
    bootstrapSamples: number; // deterministic Bayesian-bootstrap refits
    bootstrapMinSuccessful: number; // suppress intervals below this count
    // Strike-coverage guard: with a one-sided ladder the median (drift) and skew are
    // under-determined, so the directional read is damped by how balanced coverage is.
    coverageBalanceRef: number; // minority-side weight fraction at which we fully trust drift/skew
    atmBand: number; // strikes within ±this of spot pin the median directly (count both sides)
    driftTanhGain: number; // bias = 0.5·tanh(gain·drift) + 0.5·skew5
    biasDriftWeight: number;
    biasSkewWeight: number;
    solver: {
      maxIterations: number;
      ftol: number;
      xtol: number;
      jacobianStep: number;
      initialLambda: number;
      lambdaUp: number;
      lambdaDown: number;
    };
  };
  debias: {
    // Single log-odds expansion: logit(p_true) = alpha + (beta0 + beta1·τ)·logit(p).
    nearCertaintyMid: number; // mids above this define the near-certainty universe (β1 fit)
    coldAlpha: number; // cold-start α (0 → no tenor-independent shift)
    coldBeta0: number; // cold-start β0 (1.0 → identity at short tenor)
    coldBeta1: number; // cold-start β1 (0.15 → mild expansion at long tenor)
    pCapLow: number; // clamp p_true floor
    pCapHigh: number; // clamp p_true ceiling
    logitEps: number; // clamp p into [eps, 1−eps] before logit
    flbMinResolved: number; // resolved markets needed to fit α, β0
    flbMaxTauYears: number; // only short-tenor resolved markets feed the FLB fit
    minNearCert: number; // near-certainty markets needed to fit β1
    beta1AnchorProb: number; // the "true" prob a near-certainty favorite is pulled toward
    maxBeta1: number; // cap on the fitted β1
  };
  momentum: {
    residualMethod: 'linear_current_fit' | 'exact_previous_fit'; // beta challenger; linear remains the rollback/fallback
    timeCounterfactual: 'off' | 'frozen_diffusion'; // candidate only; off until out-of-sample validation
    spotBump: number; // ±fraction bump for the finite-difference delta
    tauFadeHours: number; // markets fade over this horizon (tau/hours, capped at 1)
    ewmaHalflifeMin: number; // momentum EWMA halflife
    zWindowDays: number; // trailing window for the z-score std
    zStdFloor: number; // floor on the trailing std
    zRampDays: number; // ramp momentum_z in over this many days of history (cold-start guard)
    zCap: number; // clamp |momentum_z| so one noisy bar can't dominate the score
    accelFastMin: number; // fast EWMA halflife for acceleration
    accelSlowMin: number; // slow EWMA halflife for acceleration
    barMinutes: number; // cadence of the residual bars
    deltaTauCorrection: {
      a: number; // max fractional reduction at expiry; a = 0 disables the correction
      bHours: number; // decay scale in hours
    };
  };
  score: {
    A: number; // score = tanh(A·bias + B·momentum_z)
    B: number;
    sizeRefUsd: number; // depth+oi that saturates the size term
    agreementRmseScale: number; // agreement = exp(-rmse/scale)
    changeHistoryDays: number; // how long the pre-tanh linear series is retained
    labels: {
      stronglyBearish: number;
      bearish: number;
      bullish: number;
      stronglyBullish: number;
    };
  };
  volatility: {
    ntmSigma: number; // Gaussian proximity width (rel. distance from spot)
    ntmFloor: number; // drop markets with proximity weight below this
    weights: { residualIntensity: number; acceleration: number; termDisagreement: number };
    capRefUsd: number; // depth+24h-volume that saturates flow_confidence
    percentileWindowDays: number; // trailing window the flow_score percentile is ranked against
    warmupDays: number; // ramp flow_score in over this many days of history
    minDisagreementExpiries: number; // term-disagreement needs at least this many up/down expiries
    disagreementElevated: number; // term_disagreement above this counts as "elevated" for Expansion
    // flow_score (0-100 percentile) label edges.
    flowLabels: { veryLow: number; low: number; normal: number; high: number };
    // uncertainty = σ_mix/(σ_ref·√τ) band edges.
    uncertaintyBands: { low: number; normal: number; elevated: number; high: number };
    hysteresis: {
      expansionEnter: number;
      expansionExit: number;
      compressionEnter: number;
      compressionExit: number;
      dwellCycles: number; // condition must hold this many consecutive cycles to switch
    };
  };
  levels: {
    // Per-bucket ±band around spot; strikes beyond are excluded. (No hourly bucket:
    // sub-2h markets are filtered platform-wide, so hourly S/R is always null.)
    bandPct: Record<'daily' | 'weekly' | 'monthly' | 'longer', number>;
    // Per-bucket near-certainty tiers for a strike to be a level.
    tiers: Record<'daily' | 'weekly' | 'monthly' | 'longer', { decent: number; strong: number; veryStrong: number }>;
    isotonicFlag: number; // |raw − isotonic| beyond this → a monotonicity dislocation
    cliffMergeMinDensity: number; // min step density (mass per price-fraction) to join a wall run
    cliffMaxSpanPct: number; // a merged wall wider than this (of spot) is slope, not a cliff
    cliffMassFloor: number; // merged wall needs at least this much total mass
    overroundFlag: number; // |Σp − 1| beyond this on a range group → an overround dislocation
    rangeNoCutoff: { decent: number; strong: number; veryStrong: number };
  };
}

export const defaultSentimentCoreConfig: SentimentCoreConfig = {
  inputs: {
    depthRefUsd: 7500,
    bookAgeHalflifeHours: 4,
    spreadCap: 0.04,
    maxSpread: 0.04,
    minTauMinutes: 30,
    maxBookAgeHours: 4,
    intradayMinHours: 2,
  },
  buckets: {
    daily: [0, 2],
    weekly: [2, 10],
    monthly: [10, 45],
    longer: [45, Infinity],
  },
  fit: {
    gamma: 0.1,
    sigmaBounds: [0.005, 3.0],
    lambdaBounds: [0.05, 0.95],
    muHalfWidth: 1.5,
    refitIntervalSec: 60,
    coldSigma1Factor: 0.7,
    coldSigma2Factor: 1.5,
    coldLambda: 0.7,
    skewMoneyness: 0.05,
    driftTauFloorHours: 2,
    fallbackAnnualVol: 0.6,
    dislocationThreshold: 0.05,
    minEffectiveMarkets: 5,
    minEffectiveMarketsFallback: 2,
    identificationRankTolerance: 1e-6,
    maxIdentificationCondition: 1e8,
    maxAcceptedRmse: 0.1,
    bootstrapSamples: 24,
    bootstrapMinSuccessful: 8,
    coverageBalanceRef: 0.15,
    atmBand: 0.02,
    driftTanhGain: 2.0,
    biasDriftWeight: 0.5,
    biasSkewWeight: 0.5,
    solver: {
      maxIterations: 100,
      ftol: 1e-10,
      xtol: 1e-10,
      jacobianStep: 1e-6,
      initialLambda: 1e-3,
      lambdaUp: 10,
      lambdaDown: 10,
    },
  },
  debias: {
    nearCertaintyMid: 0.97,
    coldAlpha: 0,
    coldBeta0: 1.0,
    coldBeta1: 0.15,
    pCapLow: 0.005,
    pCapHigh: 0.995,
    logitEps: 1e-4,
    flbMinResolved: 500,
    flbMaxTauYears: 10 / 365.25, // ~10 days
    minNearCert: 20,
    beta1AnchorProb: 0.995,
    maxBeta1: 3,
  },
  momentum: {
    // Beta residual: freeze the previous accepted surface and reprice the full
    // finite spot move. The pipeline falls back to linear_current_fit until a
    // previous surface/spot exists, so cold starts remain safe.
    residualMethod: 'exact_previous_fit',
    // Part B candidate. `frozen_diffusion` shrinks the previous fitted return
    // distribution from the previous remaining horizon to the current horizon.
    // Keep off until its clock-only validation beats the spot-only counterfactual.
    timeCounterfactual: 'off',
    spotBump: 0.0025,
    tauFadeHours: 6,
    ewmaHalflifeMin: 90,
    zWindowDays: 7,
    zStdFloor: 1e-6,
    zRampDays: 1,
    zCap: 3,
    accelFastMin: 90,
    accelSlowMin: 480,
    barMinutes: 5,
    // Near-expiry correction for the legacy LINEAR fallback only. Exact previous-fit
    // repricing is a pure frozen-surface counterfactual and does not use this
    // historical scaling. Bump-and-reprice is measurably too steep close to
    // expiry: the real price→odds slope divided by curve delta is ~0.71 inside 6h but
    // ~0.99 beyond a day. delta is multiplied by 1 − a·exp(−tauHours/bHours), which is
    // ~1 far from expiry so long-horizon deltas are left alone. Fitted on Sep 2025–Apr
    // 2026 and validated on held-out May–Jul 2026 (near-expiry ratio 0.737 → 0.916, far
    // horizon unchanged to within 0.007). Set a = 0 to disable. See research/.
    deltaTauCorrection: { a: 0.2364, bHours: 10.13 },
  },
  score: {
    A: 1.0,
    B: 0.4,
    sizeRefUsd: 2_000_000,
    agreementRmseScale: 0.04,
    changeHistoryDays: 2,
    labels: {
      stronglyBearish: -0.5,
      bearish: -0.15,
      bullish: 0.15,
      stronglyBullish: 0.5,
    },
  },
  volatility: {
    ntmSigma: 0.1,
    ntmFloor: 0.05,
    weights: { residualIntensity: 0.6, acceleration: 0.2, termDisagreement: 0.2 },
    capRefUsd: 500_000,
    percentileWindowDays: 30,
    warmupDays: 3,
    minDisagreementExpiries: 3,
    disagreementElevated: 0.1,
    flowLabels: { veryLow: 20, low: 40, normal: 60, high: 80 },
    uncertaintyBands: { low: 0.8, normal: 1.2, elevated: 1.6, high: 2.2 },
    hysteresis: {
      expansionEnter: 65,
      expansionExit: 55,
      compressionEnter: 35,
      compressionExit: 45,
      dwellCycles: 3,
    },
  },
  levels: {
    bandPct: { daily: 0.15, weekly: 0.25, monthly: 0.4, longer: 0.4 },
    tiers: {
      daily: { decent: 0.85, strong: 0.9, veryStrong: 0.98 },
      weekly: { decent: 0.8, strong: 0.85, veryStrong: 0.95 },
      monthly: { decent: 0.75, strong: 0.8, veryStrong: 0.9 },
      longer: { decent: 0.75, strong: 0.8, veryStrong: 0.9 },
    },
    isotonicFlag: 0.04,
    cliffMergeMinDensity: 3.0,
    cliffMaxSpanPct: 0.08,
    cliffMassFloor: 0.1,
    overroundFlag: 0.03,
    rangeNoCutoff: { decent: 0.7, strong: 0.98, veryStrong: 0.995 },
  },
};

/** Deep-merge a partial override onto the defaults (one level of nesting). */
export function resolveConfig(override?: DeepPartial<SentimentCoreConfig>): SentimentCoreConfig {
  if (!override) return defaultSentimentCoreConfig;
  const base = defaultSentimentCoreConfig;
  const out = structuredClone(base) as SentimentCoreConfig;
  for (const k of Object.keys(override) as Array<keyof SentimentCoreConfig>) {
    Object.assign(out[k] as object, override[k]);
  }
  return out;
}

export type DeepPartial<T> = { [P in keyof T]?: Partial<T[P]> };

/** Bump whenever the fitted-distribution mathematics or output semantics change. */
export const IMPLIED_MODEL_VERSION = 'adaptive-lognormal-first-passage-identified@8';
