/**
 * Module 2 — Two-component log-normal mixture fit.
 *
 * Terminal price S_T is modelled as a mixture of two log-normals, θ = (μ1,σ1,μ2,
 * σ2,λ). We fit θ per (asset, expiry bucket) by weighted least squares against the
 * market constraints, plus a soft anchor pulling the mixture's log-vol toward an
 * options/realized reference (σ_ref·√τ). From the fitted surface we read median,
 * a vol-normalized drift, a matched-moneyness skew, and the composite bias.
 */
import type { SentimentCoreConfig } from './config.js';
import { defaultSentimentCoreConfig } from './config.js';
import type { BucketFit, Dislocation, FitResidual, MarketConstraint, MixtureParams } from './types.js';
import { bisect, clamp, levenbergMarquardt, normalCdf } from './numeric.js';

/** Mixture CDF evaluated at a log-price. */
function mixtureCdfLn(lnK: number, t: MixtureParams): number {
  return (
    t.lambda * normalCdf((lnK - t.mu1) / t.sigma1) +
    (1 - t.lambda) * normalCdf((lnK - t.mu2) / t.sigma2)
  );
}

/** Mixture CDF F(K). */
export function mixtureCdf(K: number, t: MixtureParams): number {
  if (K <= 0) return 0;
  return mixtureCdfLn(Math.log(K), t);
}

/**
 * The model's predicted *native market quote* for a constraint — same convention
 * as `pDebiased`, so `residual = modelQuote − pDebiased`:
 *   ABOVE / UP_DOWN : 1 − F(K)        (P of finishing above the strike / open)
 *   RANGE           : F(K2) − F(K1)
 *   DIP             : 2·F(K)          (reflection: quoted touch prob = 2·F(K))
 */
export function modelQuote(c: MarketConstraint, t: MixtureParams): number {
  switch (c.kind) {
    case 'ABOVE':
    case 'UP_DOWN':
      return 1 - mixtureCdf(c.strikes[0]!, t);
    case 'RANGE':
      return mixtureCdf(c.strikes[1]!, t) - mixtureCdf(c.strikes[0]!, t);
    case 'DIP':
      return 2 * mixtureCdf(c.strikes[0]!, t);
  }
}

/**
 * The survival-curve point a ladder market implies from its *debiased* price:
 * S(K) = P(finish ≥ K). Encodes the market-kind → survival mapping in ONE place
 * (the same convention as `modelQuote`), so consumers (support/resistance) never
 * re-read raw prices or re-implement dip handling:
 *   ABOVE / UP_DOWN : S(K) = pDebiased            (K = strike / session open)
 *   DIP             : S(K) = 1 − pDebiased/2      (reflection: touch → terminal)
 *   RANGE           : not a single-threshold point → null
 * A future DIP listing is therefore handled here, correctly, with no change to the
 * levels module.
 */
export function constraintSurvival(c: MarketConstraint): { strike: number; survival: number } | null {
  switch (c.kind) {
    case 'ABOVE':
    case 'UP_DOWN':
      return { strike: c.strikes[0]!, survival: c.pDebiased };
    case 'DIP':
      return { strike: c.strikes[0]!, survival: 1 - c.pDebiased / 2 };
    case 'RANGE':
      return null;
  }
}

/** Std of ln(S_T) under the mixture (analytic from mixture moments). */
export function mixtureLogStd(t: MixtureParams): number {
  const m = t.lambda * t.mu1 + (1 - t.lambda) * t.mu2;
  const ex2 =
    t.lambda * (t.sigma1 * t.sigma1 + t.mu1 * t.mu1) +
    (1 - t.lambda) * (t.sigma2 * t.sigma2 + t.mu2 * t.mu2);
  return Math.sqrt(Math.max(0, ex2 - m * m));
}

function paramsFromVec(x: number[]): MixtureParams {
  return { mu1: x[0]!, sigma1: x[1]!, mu2: x[2]!, sigma2: x[3]!, lambda: x[4]! };
}

export interface FitBucketInput {
  spot: number;
  constraints: MarketConstraint[]; // already restricted to one bucket
  sigmaRef: number; // annualized reference vol (options IV or realized), resolved upstream
  warmStart?: MixtureParams | null;
  cfg?: SentimentCoreConfig;
}

/**
 * Fit one (asset, bucket). Returns null when fewer than 2 constraints (or all
 * weightless). Deterministic given identical inputs.
 */
export function fitBucket(input: FitBucketInput): BucketFit | null {
  const cfg = input.cfg ?? defaultSentimentCoreConfig;
  const { spot, constraints, sigmaRef } = input;
  const usable = constraints.filter((c) => c.weight > 0);
  if (usable.length < 2) return null;

  const bucket = usable[0]!.expiryBucket;
  const lnSpot = Math.log(spot);
  const tauBucket = usable.reduce((a, c) => a + c.tauYears, 0) / usable.length;
  const sigmaRefSqrtTau = sigmaRef * Math.sqrt(Math.max(tauBucket, 0));

  const [sLo, sHi] = cfg.fit.sigmaBounds;
  const [lLo, lHi] = cfg.fit.lambdaBounds;
  const lower = [lnSpot - cfg.fit.muHalfWidth, sLo, lnSpot - cfg.fit.muHalfWidth, sLo, lLo];
  const upper = [lnSpot + cfg.fit.muHalfWidth, sHi, lnSpot + cfg.fit.muHalfWidth, sHi, lHi];

  const warm = input.warmStart;
  const x0 = warm
    ? [warm.mu1, warm.sigma1, warm.mu2, warm.sigma2, warm.lambda]
    : [
        lnSpot,
        clamp(cfg.fit.coldSigma1Factor * sigmaRefSqrtTau, sLo, sHi),
        lnSpot,
        clamp(cfg.fit.coldSigma2Factor * sigmaRefSqrtTau, sLo, sHi),
        cfg.fit.coldLambda,
      ];

  const sqrtGamma = Math.sqrt(cfg.fit.gamma);
  const residualFn = (x: number[]): number[] => {
    const t = paramsFromVec(x);
    const r = usable.map((c) => Math.sqrt(c.weight) * (modelQuote(c, t) - c.pDebiased));
    // Soft vol anchor as an extra least-squares residual.
    r.push(sqrtGamma * (mixtureLogStd(t) - sigmaRefSqrtTau));
    return r;
  };

  const solveStart = performance.now();
  const lm = levenbergMarquardt(residualFn, x0, lower, upper, cfg.fit.solver);
  const solveMs = performance.now() - solveStart;
  const params = paramsFromVec(lm.x);

  // Per-market residuals (native quote units) + weighted RMSE (markets only).
  const residuals: FitResidual[] = usable.map((c) => {
    const mp = modelQuote(c, params);
    return { marketId: c.marketId, modelP: mp, marketP: c.pDebiased, residual: mp - c.pDebiased, weight: c.weight };
  });
  const wsum = usable.reduce((a, c) => a + c.weight, 0);
  const fitRmse = Math.sqrt(residuals.reduce((a, r) => a + r.weight * r.residual * r.residual, 0) / wsum);

  const dislocations: Dislocation[] = residuals
    .filter((r) => Math.abs(r.residual) > cfg.fit.dislocationThreshold)
    .map((r) => ({ marketId: r.marketId, modelP: r.modelP, marketP: r.marketP, residual: r.residual, weight: r.weight }));

  // Derived surface quantities.
  const medianLnK = bisect((lnK) => mixtureCdfLn(lnK, params), lnSpot - 8, lnSpot + 8, 0.5);
  const medianF = Math.exp(medianLnK);
  // Drift normalizes by σ_ref·√τ, which collapses to 0 as τ→0 and turns tiny median
  // noise into huge swings in the final hour (P1: <1h drift spanned ±1.7 on pure
  // quote noise). Floor τ for the drift denominator only — the true σ_ref·√τ above
  // is still used for the vol ratio / divergence, which genuinely shrink near expiry.
  const tauFloorYears = cfg.fit.driftTauFloorHours / (365.25 * 24);
  const driftDenom = Math.max(sigmaRef * Math.sqrt(Math.max(tauBucket, tauFloorYears)), 1e-6);
  const rawDrift = Math.log(medianF / spot) / driftDenom;
  const mUp = cfg.fit.skewMoneyness;
  const rawSkew5 = 1 - mixtureCdf((1 + mUp) * spot, params) - mixtureCdf((1 - mUp) * spot, params);

  // Strike-coverage guard: a one-sided ladder (e.g. long-dated markets that are all
  // "above $X" upside strikes with no downside or at-the-money markets) leaves the
  // median under-determined and the fitted center floats up. Damp the directional
  // read by how balanced the strikes are around spot.
  const coverage = strikeCoverageBalance(usable, spot, cfg.fit.atmBand);
  const coverageFactor = clamp(coverage / cfg.fit.coverageBalanceRef, 0, 1);
  const drift = rawDrift * coverageFactor;
  const skew5 = rawSkew5 * coverageFactor;
  const bias =
    cfg.fit.biasDriftWeight * Math.tanh(cfg.fit.driftTanhGain * drift) + cfg.fit.biasSkewWeight * skew5;

  const sigmaMix = mixtureLogStd(params);

  return {
    bucket,
    params,
    fitRmse,
    residuals,
    medianF,
    drift,
    skew5,
    bias,
    sigmaMix,
    sigmaRefSqrtTau,
    deribitDivergence: sigmaMix - sigmaRefSqrtTau,
    nMarkets: usable.length,
    dislocations,
    tauYears: tauBucket,
    coverage,
    iterations: lm.iterations,
    solveMs,
  };
}

/** Representative strike for coverage: RANGE midpoint, else the strike / session open. */
function representativeStrike(c: MarketConstraint): number | null {
  if (c.kind === 'RANGE') return ((c.strikes[0] ?? 0) + (c.strikes[1] ?? 0)) / 2;
  return c.strikes[0] ?? null;
}

/**
 * How balanced the strike ladder is around spot, in [0, 0.5]. Strikes within ±band
 * of spot (and UP_DOWN markets, which sit at spot) pin the median directly, so they
 * count toward *both* sides. 0 = fully one-sided (median under-determined); 0.5 =
 * evenly bracketed.
 */
function strikeCoverageBalance(cons: MarketConstraint[], spot: number, band: number): number {
  if (spot <= 0) return 0;
  let up = 0;
  let down = 0;
  for (const c of cons) {
    const s = representativeStrike(c);
    if (s == null) continue;
    const rel = (s - spot) / spot;
    if (Math.abs(rel) <= band) {
      up += c.weight;
      down += c.weight;
    } else if (rel > 0) up += c.weight;
    else down += c.weight;
  }
  const total = up + down;
  return total > 0 ? Math.min(up, down) / total : 0;
}
