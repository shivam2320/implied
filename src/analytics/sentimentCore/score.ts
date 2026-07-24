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
import { clamp } from './numeric.js';
import type { BucketFit, Dislocation, ExpiryBucket, MarketConstraint } from './types.js';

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
  coverage: number | null; // strike balance 0..0.5; low → drift/skew damped (one-sided ladder)
  deribit_divergence: number | null;
  dislocations: Dislocation[];
  changes: SentimentChanges;
  // The fitted two-regime mixture θ + derived readouts, so the UI can draw the
  // implied-distribution curve every scalar above is a reading off. Null with no fit.
  distribution: FittedDistribution | null;
  ts: string;
}

/** Everything the dashboard needs to render the implied-distribution curve. */
export interface FittedDistribution {
  mu1: number;
  sigma1: number;
  mu2: number;
  sigma2: number;
  lambda: number;
  median: number; // price at F(K)=0.5
  sigma_mix: number; // std of ln(S_T)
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
  momentumZ: number;
  repricingTotal: number;
  acceleration: number;
  constraints: MarketConstraint[]; // this bucket's constraints (for size + n_markets)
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

  if (!input.fit) {
    return {
      asset: input.asset,
      bucket: input.bucket,
      score: null,
      label: null,
      bias: null,
      drift: null,
      skew5: null,
      momentum_z: input.momentumZ,
      repricing_total: input.repricingTotal,
      acceleration: input.acceleration,
      conviction: 0,
      fit_rmse: null,
      n_markets: nMarkets,
      coverage: null,
      deribit_divergence: null,
      dislocations: [],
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
    coverage: fit.coverage,
    deribit_divergence: fit.deribitDivergence,
    dislocations: fit.dislocations,
    changes,
    distribution: {
      mu1: fit.params.mu1,
      sigma1: fit.params.sigma1,
      mu2: fit.params.mu2,
      sigma2: fit.params.sigma2,
      lambda: fit.params.lambda,
      median: fit.medianF,
      sigma_mix: fit.sigmaMix,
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
