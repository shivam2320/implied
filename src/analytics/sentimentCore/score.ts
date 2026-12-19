/**
 * Module 5 — Final score and conviction.
 *
 * Combines the distribution bias (Module 2) with spot-residual momentum (Module 4)
 * into the headline score, derives conviction from size × fit coherence, and
 * assembles the external output object. Change deltas and trend strength are
 * computed on the *pre-tanh* linear combination (A·bias + B·momentum_z) so they
 * stay linear and don't compress near the tails of tanh.
 */
import type { SentimentCoreConfig } from './config.js';
import { defaultSentimentCoreConfig } from './config.js';
import { IMPLIED_MODEL_VERSION } from './config.js';
import { clamp } from './numeric.js';
import { mixtureQuantile } from './distribution.js';
import type { BucketFit, Dislocation, EstimatorUncertainty, ExpiryBucket, FitDiagnostics, MarketConstraint } from './types.js';

export type SentimentLabel =
  | 'Strongly Bearish'
  | 'Bearish'
  | 'Neutral'
  | 'Bullish'
  | 'Strongly Bullish';

export interface SentimentChanges {
  '1h': number | null;
  '4h': number | null;
  '24h': number | null;
  trend_strength: number;
}

export interface SentimentCoreOutput {
  asset: string;
  bucket: ExpiryBucket;
  series_id: string | null;
  expires_at: string | null;
  bucket_market_count: number;
  score: number | null;
  label: SentimentLabel | null;
  bias: number | null;
  drift: number | null;
  skew5: number | null;
  momentum_z: number;
  repricing_total: number;
  acceleration: number;
  conviction: number;
  fit_rmse: number | null;
  n_markets: number;
  fit_diagnostics: FitDiagnostics | null;
  estimator_uncertainty: EstimatorUncertainty | null;
  coverage: number | null; // strike balance 0..0.5; low → drift/skew damped (one-sided ladder)
  dispersion_gap: number | null;
  dislocations: Dislocation[];
  input_provenance: FitInputProvenance;
  changes: SentimentChanges;
  // The fitted two-regime mixture θ + derived readouts, so the UI can draw the
  // implied-distribution curve every scalar above is a reading off. Null with no fit.
  distribution: FittedDistribution | null;
  ts: string;
}

export interface FitInputProvenance {
  source: 'polymarket_clob';
  observed_at: string;
  constraint_count: number;
  constraints: Array<{
    market_id: string;
    kind: MarketConstraint['kind'];
    strikes: readonly number[];
    native_probability: number;
    fit_probability_raw: number;
    fit_probability_debiased: number;
    complemented_to_fit_convention: boolean;
    best_bid: number | null;
    best_ask: number | null;
    spread: number | null;
    depth_within_1c_usd: number;
    weight: number;
    quote_observed_at: string | null;
    reference_source: string | null;
    reference_observed_at: string | null;
    barrier_checked_through: string | null;
    contract_metadata?: MarketConstraint['contractMetadata'] | null;
  }>;
}

export function fitInputProvenance(constraints: MarketConstraint[], nowMs: number): FitInputProvenance {
  const iso = (value?: number | null) => value == null || !Number.isFinite(value) ? null : new Date(value).toISOString();
  return {
    source: 'polymarket_clob',
    observed_at: new Date(nowMs).toISOString(),
    constraint_count: constraints.length,
    constraints: constraints.map((constraint) => ({
      market_id: constraint.marketId,
      kind: constraint.kind,
      strikes: [...constraint.strikes],
      native_probability: constraint.nativeP ?? constraint.pRaw,
      fit_probability_raw: constraint.pRaw,
      fit_probability_debiased: constraint.pDebiased,
      complemented_to_fit_convention: constraint.complemented ?? false,
      best_bid: constraint.bestBid ?? null,
      best_ask: constraint.bestAsk ?? null,
      spread: constraint.spread ?? null,
      depth_within_1c_usd: constraint.depthUsd,
      weight: constraint.weight,
      quote_observed_at: iso(constraint.quoteObservedAtMs),
      reference_source: constraint.referenceSource ?? null,
      reference_observed_at: iso(constraint.referenceObservedAtMs),
      barrier_checked_through: iso(constraint.barrierCheckedThroughMs),
      contract_metadata: constraint.contractMetadata ?? null,
    })),
  };
}

/** Everything the dashboard needs to render the implied-distribution curve. */
export interface FittedDistribution {
  model_family: 'mixture_lognormal_5p' | 'lognormal_2p';
  mu1: number;
  sigma1: number;
  mu2: number;
  sigma2: number;
  lambda: number;
  median: number; // price at F(K)=0.5
  sigma_mix: number; // std of ln(S_T)
  sigma_ref_sqrt_tau: number;
  tau_years: number;
  p05: number;
  p25: number;
  p75: number;
  p95: number;
  model_version: string;
}

/** score = tanh(A·bias + B·momentum_z); also returns the pre-tanh linear value. */
export function computeScore(
  bias: number,
  momentumZ: number,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): { linear: number; score: number } {
  const linear = cfg.score.A * bias + cfg.score.B * momentumZ;
  return { linear, score: Math.tanh(linear) };
}

export function labelFor(score: number, cfg: SentimentCoreConfig = defaultSentimentCoreConfig): SentimentLabel {
  const L = cfg.score.labels;
  if (score <= L.stronglyBearish) return 'Strongly Bearish';
  if (score <= L.bearish) return 'Bearish';
  if (score < L.bullish) return 'Neutral';
  if (score < L.stronglyBullish) return 'Bullish';
  return 'Strongly Bullish';
}

/** conviction = sqrt(size) · agreement — multiplicative so big-but-incoherent scores low. */
export function computeConviction(
  depthSum: number,
  oiSum: number,
  fitRmse: number,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): number {
  const size = Math.min(1, Math.log1p(Math.max(0, depthSum + oiSum)) / Math.log1p(cfg.score.sizeRefUsd));
  const agreement = Math.exp(-fitRmse / cfg.score.agreementRmseScale);
  return clamp(Math.sqrt(size) * agreement, 0, 1);
}

export interface PreTanhPoint {
  t: number;
  linear: number;
}

/** Change deltas + trend strength on the pre-tanh linear series. `history` ascending. */
export function computeChanges(
  linearNow: number,
  tNow: number,
  history: PreTanhPoint[],
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): SentimentChanges {
  void cfg;
  const changeOver = (windowMs: number): number | null => {
    const target = tNow - windowMs;
    let past: PreTanhPoint | null = null;
    for (const h of history) {
      if (h.t <= target) past = h;
      else break;
    }
    return past ? linearNow - past.linear : null;
  };
  const c1 = changeOver(3_600_000);
  const c4 = changeOver(4 * 3_600_000);
  const c24 = changeOver(24 * 3_600_000);
  const changes = [c1, c4, c24].filter((c): c is number => c != null);
  let trend = 0;
  if (changes.length) {
    const signSum = changes.reduce((a, c) => a + Math.sign(c), 0);
    const consistency = Math.abs(signSum) / changes.length;
    const avgMag = changes.reduce((a, c) => a + Math.abs(c), 0) / changes.length;
    trend = clamp(consistency * clamp(avgMag / 0.5, 0, 1), 0, 1);
  }
  return { '1h': c1, '4h': c4, '24h': c24, trend_strength: trend };
}

export interface AssembleInput {
  asset: string;
  bucket: ExpiryBucket;
  fit: BucketFit | null;
  fitCandidate?: BucketFit | null; // rejected attempt: expose diagnostics, never derived metrics
  momentumZ: number;
  repricingTotal: number;
  acceleration: number;
  constraints: MarketConstraint[]; // this bucket's constraints (for size + n_markets)
  bucketMarketCount?: number;
  history: PreTanhPoint[];
  nowMs: number;
  cfg?: SentimentCoreConfig;
}

/**
 * Assemble one bucket's output. A bucket with no valid fit (< 2 constraints)
 * returns `score: null`, `conviction: 0`, but with `n_markets` populated — the
 * bucket is never omitted.
 */
export function assembleBucketOutput(input: AssembleInput): SentimentCoreOutput {
  const cfg = input.cfg ?? defaultSentimentCoreConfig;
  const ts = new Date(input.nowMs).toISOString();
  const nMarkets = input.constraints.length;
  const inputProvenance = fitInputProvenance(input.constraints, input.nowMs);

  if (!input.fit) {
    const candidate = input.fitCandidate ?? null;
    return {
      asset: input.asset,
      bucket: input.bucket,
      series_id: candidate?.expiryMs == null ? null : `${input.asset}:${candidate.expiryMs}`,
      expires_at: candidate?.expiryMs == null ? null : new Date(candidate.expiryMs).toISOString(),
      bucket_market_count: input.bucketMarketCount ?? nMarkets,
      score: null,
      label: null,
      bias: null,
      drift: null,
      skew5: null,
      momentum_z: input.momentumZ,
      repricing_total: input.repricingTotal,
      acceleration: input.acceleration,
      conviction: 0,
      fit_rmse: candidate?.fitRmse ?? null,
      n_markets: nMarkets,
      fit_diagnostics: candidate?.diagnostics ?? null,
      estimator_uncertainty: null,
      coverage: candidate?.coverage ?? null,
      dispersion_gap: candidate?.dispersionGap ?? null,
      dislocations: candidate?.dislocations ?? [],
      input_provenance: inputProvenance,
      changes: { '1h': null, '4h': null, '24h': null, trend_strength: 0 },
      distribution: null,
      ts,
    };
  }

  const fit = input.fit;
  const { linear, score } = computeScore(fit.bias, input.momentumZ, cfg);
  const depthSum = input.constraints.reduce((a, c) => a + c.depthUsd, 0);
  const oiSum = input.constraints.reduce((a, c) => a + c.oiUsd, 0);
  const conviction = computeConviction(depthSum, oiSum, fit.fitRmse, cfg);
  const changes = computeChanges(linear, input.nowMs, input.history, cfg);

  return {
    asset: input.asset,
    bucket: input.bucket,
    series_id: fit.expiryMs == null ? null : `${input.asset}:${fit.expiryMs}`,
    expires_at: fit.expiryMs == null ? null : new Date(fit.expiryMs).toISOString(),
    bucket_market_count: input.bucketMarketCount ?? nMarkets,
    score,
    label: labelFor(score, cfg),
    bias: fit.bias,
    drift: fit.drift,
    skew5: fit.skew5,
    momentum_z: input.momentumZ,
    repricing_total: input.repricingTotal,
    acceleration: input.acceleration,
    conviction,
    fit_rmse: fit.fitRmse,
    n_markets: nMarkets,
    fit_diagnostics: fit.diagnostics,
    estimator_uncertainty: fit.estimatorUncertainty ?? null,
    coverage: fit.coverage,
    dispersion_gap: fit.dispersionGap,
    dislocations: fit.dislocations,
    input_provenance: inputProvenance,
    changes,
    distribution: {
      model_family: fit.modelFamily,
      mu1: fit.params.mu1,
      sigma1: fit.params.sigma1,
      mu2: fit.params.mu2,
      sigma2: fit.params.sigma2,
      lambda: fit.params.lambda,
      median: fit.medianF,
      sigma_mix: fit.sigmaMix,
      sigma_ref_sqrt_tau: fit.sigmaRefSqrtTau,
      tau_years: fit.tauYears,
      p05: mixtureQuantile(0.05, fit.params, fit.medianF),
      p25: mixtureQuantile(0.25, fit.params, fit.medianF),
      p75: mixtureQuantile(0.75, fit.params, fit.medianF),
      p95: mixtureQuantile(0.95, fit.params, fit.medianF),
      model_version: IMPLIED_MODEL_VERSION,
    },
    ts,
  };
}

const BUCKET_ORDER: ExpiryBucket[] = ['daily', 'weekly', 'monthly', 'longer'];

/** Headline = the shortest-dated bucket that has a valid (non-null) score. */
export function pickHeadline(outputs: SentimentCoreOutput[]): SentimentCoreOutput | null {
  for (const b of BUCKET_ORDER) {
    const o = outputs.find((x) => x.bucket === b && x.score != null);
    if (o) return o;
  }
  return null;
}
