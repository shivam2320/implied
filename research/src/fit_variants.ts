/**
 * research/ — RESEARCH COPY of the bucket fit, with tail-shape variants.
 *
 * PRODUCTION IS NOT MODIFIED. This is a variant under test. It deliberately re-uses
 * production's mixture CDF, market-quote mapping, moment helpers and LM solver by
 * import, so the ONLY thing that differs from production is what each variant is
 * supposed to change: the parameter BOUNDS and the least-squares RESIDUALS.
 *
 * Variants (Step 2, cheapest first):
 *   baseline  exactly production's fitBucket (asserted equal in `verify_baseline.ts`)
 *   A         loosen component 2: let mu2 sit further BELOW spot and sigma2 go wider,
 *             so the big-move bell is allowed to be a downside crash bell
 *   B         A's bounds + a soft DOWNSIDE SKEW anchor pulling the mixture's log-skew
 *             toward a negative target (crypto crashes harder than it moons)
 *
 * Variants A and B keep the two-component lognormal SHAPE, so production's
 * `modelQuote`, `mixtureCdf` and `marketDelta` apply unchanged to the fitted params --
 * which is what lets the delta check swap only the delta column.
 */
import {
  modelQuote,
  mixtureCdf,
  mixtureLogStd,
} from '../../src/analytics/sentimentCore/distribution.js';
import { levenbergMarquardt, clamp } from '../../src/analytics/sentimentCore/numeric.js';
import { defaultSentimentCoreConfig as CFG } from '../../src/analytics/sentimentCore/config.js';
import type { SentimentCoreConfig } from '../../src/analytics/sentimentCore/config.js';
import type { MarketConstraint, MixtureParams } from '../../src/analytics/sentimentCore/types.js';

export type VariantName = 'baseline' | 'A' | 'B' | 'B2' | 'W';

export interface VariantSpec {
  name: VariantName;
  /** Extra downward room for mu2, in log units, beyond production's muHalfWidth. */
  mu2ExtraDown: number;
  /** Upper bound for sigma2 (production uses cfg.fit.sigmaBounds[1] for both). */
  sigma2Hi: number;
  /** Weight on the downside-skew anchor residual. 0 disables it (variants baseline/A). */
  skewGamma: number;
  /** Target log-skew of ln(S_T). Negative = fatter left tail. */
  skewTarget: number;
  /**
   * Multiplier on the soft vol anchor's target (sigma_ref*sqrt(tau)). >1 pulls the
   * whole fitted distribution WIDER rather than skewing it. This separates the two
   * candidate root causes: skew fattens the left tail only; width lowers the peak
   * density everywhere, which is what a too-steep delta would need.
   */
  volAnchorMult: number;
}

export const VARIANTS: Record<VariantName, VariantSpec> = {
  baseline: { name: 'baseline', mu2ExtraDown: 0, sigma2Hi: CFG.fit.sigmaBounds[1], skewGamma: 0, skewTarget: 0, volAnchorMult: 1 },
  A: { name: 'A', mu2ExtraDown: 1.5, sigma2Hi: 6.0, skewGamma: 0, skewTarget: 0, volAnchorMult: 1 },
  B: { name: 'B', mu2ExtraDown: 1.5, sigma2Hi: 6.0, skewGamma: 0.05, skewTarget: -0.6, volAnchorMult: 1 },
  // Dose-response: same shape change as B, pushed ~3x harder. If tail and delta share a
  // root cause, this should move BOTH scoreboards further in the same direction.
  B2: { name: 'B2', mu2ExtraDown: 1.5, sigma2Hi: 6.0, skewGamma: 0.15, skewTarget: -1.5, volAnchorMult: 1 },
  // Width, not skew: the delta over-steepness is worst where sigma*sqrt(tau) collapses.
  W: { name: 'W', mu2ExtraDown: 1.5, sigma2Hi: 6.0, skewGamma: 0, skewTarget: 0, volAnchorMult: 1.5 },
};

/**
 * Skewness of ln(S_T) under the two-component normal mixture. Production has
 * `mixtureLogStd` (2nd moment) but no 3rd moment, so this is research-local.
 *   E[(X-m)^3] = Σ w_i [ (mu_i-m)^3 + 3 (mu_i-m) sigma_i^2 ]
 */
export function mixtureLogSkew(t: MixtureParams): number {
  const w1 = t.lambda;
  const w2 = 1 - t.lambda;
  const m = w1 * t.mu1 + w2 * t.mu2;
  const d1 = t.mu1 - m;
  const d2 = t.mu2 - m;
  const third = w1 * (d1 ** 3 + 3 * d1 * t.sigma1 ** 2) + w2 * (d2 ** 3 + 3 * d2 * t.sigma2 ** 2);
  const sd = mixtureLogStd(t);
  return sd > 1e-9 ? third / sd ** 3 : 0;
}

function paramsFromVec(x: number[]): MixtureParams {
  return { mu1: x[0]!, sigma1: x[1]!, mu2: x[2]!, sigma2: x[3]!, lambda: x[4]! };
}

export interface VariantFitInput {
  spot: number;
  constraints: MarketConstraint[];
  sigmaRef: number;
  warmStart?: MixtureParams | null;
  cfg?: SentimentCoreConfig;
}

export interface VariantFit {
  params: MixtureParams;
  fitRmse: number;
  sigmaMix: number;
  logSkew: number;
  nMarkets: number;
  iterations: number;
  /** Diagnostics: did the variant-relevant bounds actually bind at the solution? */
  atSigma2Hi: boolean;
  atMu2Lo: boolean;
}

/**
 * Fit one bucket under a variant. Mirrors production `fitBucket`'s residual structure
 * exactly (weighted quote residuals + soft vol anchor); the variant changes only the
 * box and, for B, appends one extra anchor residual.
 */
export function fitBucketVariant(input: VariantFitInput, v: VariantSpec): VariantFit | null {
  const cfg = input.cfg ?? CFG;
  const { spot, constraints, sigmaRef } = input;
  const usable = constraints.filter((c) => c.weight > 0);
  if (usable.length < 2) return null;

  const lnSpot = Math.log(spot);
  const tauBucket = usable.reduce((a, c) => a + c.tauYears, 0) / usable.length;
  const sigmaRefSqrtTau = v.volAnchorMult * sigmaRef * Math.sqrt(Math.max(tauBucket, 0));

  const [sLo, sHi] = cfg.fit.sigmaBounds;
  const [lLo, lHi] = cfg.fit.lambdaBounds;
  const hw = cfg.fit.muHalfWidth;
  // Component 1 (the calm bell) is untouched. Component 2 (the big-move bell) is the
  // one the variants free up on the downside.
  const lower = [lnSpot - hw, sLo, lnSpot - hw - v.mu2ExtraDown, sLo, lLo];
  const upper = [lnSpot + hw, sHi, lnSpot + hw, v.sigma2Hi, lHi];

  const warm = input.warmStart;
  const x0 = warm
    ? [warm.mu1, warm.sigma1, warm.mu2, warm.sigma2, warm.lambda]
    : [
        lnSpot,
        clamp(cfg.fit.coldSigma1Factor * sigmaRefSqrtTau, sLo, sHi),
        lnSpot,
        clamp(cfg.fit.coldSigma2Factor * sigmaRefSqrtTau, sLo, v.sigma2Hi),
        cfg.fit.coldLambda,
      ];

  const sqrtGamma = Math.sqrt(cfg.fit.gamma);
  const sqrtSkewGamma = Math.sqrt(v.skewGamma);
  const residualFn = (x: number[]): number[] => {
    const t = paramsFromVec(x);
    const r = usable.map((c) => Math.sqrt(c.weight) * (modelQuote(c, t) - c.pDebiased));
    r.push(sqrtGamma * (mixtureLogStd(t) - sigmaRefSqrtTau));
    if (v.skewGamma > 0) r.push(sqrtSkewGamma * (mixtureLogSkew(t) - v.skewTarget));
    return r;
  };

  const lm = levenbergMarquardt(residualFn, x0, lower, upper, cfg.fit.solver);
  const params = paramsFromVec(lm.x);

  const wsum = usable.reduce((a, c) => a + c.weight, 0);
  const fitRmse = Math.sqrt(
    usable.reduce((a, c) => {
      const d = modelQuote(c, params) - c.pDebiased;
      return a + c.weight * d * d;
    }, 0) / wsum,
  );

  return {
    params,
    fitRmse,
    sigmaMix: mixtureLogStd(params),
    logSkew: mixtureLogSkew(params),
    nMarkets: usable.length,
    iterations: lm.iterations,
    atSigma2Hi: params.sigma2 >= v.sigma2Hi - 1e-6,
    atMu2Lo: params.mu2 <= lnSpot - hw - v.mu2ExtraDown + 1e-6,
  };
}

/** PIT: where the realized terminal price fell in the fitted distribution. */
export function pit(terminalSpot: number, params: MixtureParams): number {
  return mixtureCdf(terminalSpot, params);
}
