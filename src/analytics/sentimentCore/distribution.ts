/**
 * Module 2 — Two-component log-normal mixture fit.
 *
 * Terminal price S_T is modelled as a mixture of two log-normals, θ = (μ1,σ1,μ2,
 * σ2,λ). We fit θ per (asset, exact settlement series) by weighted least squares against the
 * market constraints, plus a soft anchor pulling the mixture's log-vol toward an
 * options/realized reference (σ_ref·√τ). From the fitted surface we read median,
 * a vol-normalized drift, a matched-moneyness skew, and the composite bias.
 */
import type { SentimentCoreConfig } from './config.js';
import { defaultSentimentCoreConfig } from './config.js';
import type { BucketFit, Dislocation, FitResidual, MarketConstraint, MixtureParams } from './types.js';
import { bisect, clamp, levenbergMarquardt, normalCdf, normalSurvival } from './numeric.js';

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

/** Mixture survival P(S_T > K), evaluated directly for stable upper tails. */
export function mixtureSurvival(K: number, t: MixtureParams): number {
  if (K <= 0) return 1;
  const lnK = Math.log(K);
  return t.lambda * normalSurvival((lnK - t.mu1) / t.sigma1) +
    (1 - t.lambda) * normalSurvival((lnK - t.mu2) / t.sigma2);
}

/** Price K such that F(K)=q. Uses the same bisection implementation as the fitter. */
export function mixtureQuantile(q: number, t: MixtureParams, anchor: number): number {
  if (!(q > 0 && q < 1) || !(anchor > 0)) return NaN;
  const lnAnchor = Math.log(anchor);
  return Math.exp(bisect((lnK) => mixtureCdfLn(lnK, t), lnAnchor - 8, lnAnchor + 8, q));
}

/** Conditional mean E[S_T | S_T ≤ K] for the fitted lognormal mixture. */
export function mixtureLowerTailMean(K: number, t: MixtureParams): number | null {
  if (!(K > 0)) return null;
  const lnK = Math.log(K);
  const componentMoment = (mu: number, sigma: number) =>
    Math.exp(mu + 0.5 * sigma * sigma) * normalCdf((lnK - mu - sigma * sigma) / sigma);
  const mass = mixtureCdf(K, t);
  if (mass <= 0) return null;
  const partialMoment = t.lambda * componentMoment(t.mu1, t.sigma1) + (1 - t.lambda) * componentMoment(t.mu2, t.sigma2);
  return partialMoment / mass;
}

/**
 * The model's predicted *native market quote* for a constraint — same convention
 * as `pDebiased`, so `residual = modelQuote − pDebiased`:
 *   ABOVE / UP_DOWN : 1 − F(K)            (terminal probability)
 *   TOUCH_UP        : mixture GBM upper first-passage probability
 *   RANGE           : F(K2) − F(K1)
 *   DIP             : mixture GBM lower first-passage probability
 *
 * Each mixture component is interpreted as a GBM path regime whose terminal
 * log-return has mean μᵢ−ln(spot) and standard deviation σᵢ. This gives the
 * closed-form, drift-aware first-passage probability instead of treating a touch
 * quote as twice a terminal tail.
 */
export function modelQuote(c: MarketConstraint, t: MixtureParams, spot: number): number {
  switch (c.kind) {
    case 'ABOVE':
    case 'UP_DOWN':
      return mixtureSurvival(c.strikes[0]!, t);
    case 'TOUCH_UP':
      return mixtureTouchProbability(c.strikes[0]!, spot, t, 'up');
    case 'RANGE':
      return mixtureCdf(c.strikes[1]!, t) - mixtureCdf(c.strikes[0]!, t);
    case 'DIP':
      return mixtureTouchProbability(c.strikes[0]!, spot, t, 'down');
  }
}

type BarrierSide = 'up' | 'down';

function expTimesCdf(exponent: number, z: number): number {
  const p = normalCdf(z);
  if (p <= 0) return 0;
  return Math.exp(Math.min(700, exponent + Math.log(p)));
}

/** Closed-form first-passage probability for one GBM log-price component. */
function componentTouchProbability(strike: number, spot: number, mu: number, sigma: number, side: BarrierSide): number {
  if (!(strike > 0) || !(spot > 0) || !(sigma > 0)) return 0;
  const barrier = Math.log(strike / spot);
  if ((side === 'up' && barrier <= 0) || (side === 'down' && barrier >= 0)) return 1;
  const terminalMean = mu - Math.log(spot);
  const variance = sigma * sigma;
  if (side === 'up') {
    const direct = normalCdf((terminalMean - barrier) / sigma);
    const reflected = expTimesCdf((2 * terminalMean * barrier) / variance, (-terminalMean - barrier) / sigma);
    return clamp(direct + reflected, 0, 1);
  }
  const direct = normalCdf((barrier - terminalMean) / sigma);
  const reflected = expTimesCdf((2 * terminalMean * barrier) / variance, (barrier + terminalMean) / sigma);
  return clamp(direct + reflected, 0, 1);
}

/** First-passage probability under the two path-regime mixture. */
export function mixtureTouchProbability(strike: number, spot: number, t: MixtureParams, side: BarrierSide): number {
  return clamp(
    t.lambda * componentTouchProbability(strike, spot, t.mu1, t.sigma1, side) +
      (1 - t.lambda) * componentTouchProbability(strike, spot, t.mu2, t.sigma2, side),
    0,
    1,
  );
}

/**
 * The survival-curve point a ladder market implies from its *debiased* price:
 * S(K) = P(finish ≥ K). Encodes the market-kind → survival mapping in ONE place
 * (the same convention as `modelQuote`), so consumers (support/resistance) never
 * re-read raw prices or re-implement dip handling:
 *   ABOVE / UP_DOWN : S(K) = pDebiased
 *   TOUCH_UP / DIP  : null (barrier events are not terminal-survival points)
 *   RANGE           : not a single-threshold point → null
 * Touch contracts must be consumed as barrier events; converting them into terminal
 * probabilities would require an explicit path model and must never happen here.
 */
export function constraintSurvival(c: MarketConstraint): { strike: number; survival: number } | null {
  switch (c.kind) {
    case 'ABOVE':
    case 'UP_DOWN':
      return { strike: c.strikes[0]!, survival: c.pDebiased };
    case 'TOUCH_UP':
    case 'DIP':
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

/** Eigenvalues of a tiny real symmetric matrix via Jacobi rotations. */
function symmetricEigenvalues(matrix: number[][]): number[] {
  const a = matrix.map((row) => [...row]);
  const n = a.length;
  for (let sweep = 0; sweep < 100; sweep++) {
    let p = 0; let q = 1; let largest = 0;
    for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
      const v = Math.abs(a[i]![j]!);
      if (v > largest) { largest = v; p = i; q = j; }
    }
    if (largest < 1e-14) break;
    const app = a[p]![p]!; const aqq = a[q]![q]!; const apq = a[p]![q]!;
    const angle = 0.5 * Math.atan2(2 * apq, aqq - app);
    const c = Math.cos(angle); const s = Math.sin(angle);
    for (let k = 0; k < n; k++) {
      if (k === p || k === q) continue;
      const akp = a[k]![p]!; const akq = a[k]![q]!;
      a[k]![p] = a[p]![k] = c * akp - s * akq;
      a[k]![q] = a[q]![k] = s * akp + c * akq;
    }
    a[p]![p] = c * c * app - 2 * s * c * apq + s * s * aqq;
    a[q]![q] = s * s * app + 2 * s * c * apq + c * c * aqq;
    a[p]![q] = a[q]![p] = 0;
  }
  return a.map((row, i) => row[i]!).sort((x, y) => y - x);
}

function quoteJacobianSingularValues(
  constraints: MarketConstraint[], x: number[], toParams: (values: number[]) => MixtureParams,
  spot: number, stepScale: number,
): number[] {
  const columns: number[][] = [];
  for (let j = 0; j < x.length; j++) {
    const h = stepScale * (1 + Math.abs(x[j]!));
    const up = [...x]; const down = [...x]; up[j]! += h; down[j]! -= h;
    const upParams = toParams(up); const downParams = toParams(down);
    columns[j] = constraints.map((constraint) =>
      Math.sqrt(constraint.weight) *
      (modelQuote(constraint, upParams, spot) - modelQuote(constraint, downParams, spot)) / (2 * h));
  }
  const gram = Array.from({ length: x.length }, (_, i) => Array.from({ length: x.length }, (_, j) =>
    columns[i]!.reduce((sum, value, row) => sum + value * columns[j]![row]!, 0)));
  return symmetricEigenvalues(gram).map((value) => Math.sqrt(Math.max(0, value)));
}

/** Only gated fits may power distributions, scores, momentum, levels, or headlines. */
export function isFitUsable(fit: BucketFit | null): fit is BucketFit {
  return fit != null && fit.diagnostics.identification.status === 'identified' &&
    fit.diagnostics.qualityGate.status !== 'failed';
}

export interface FitBucketInput {
  spot: number;
  constraints: MarketConstraint[]; // already restricted to one bucket
  sigmaRef: number; // annualized reference vol (options IV or realized), resolved upstream
  warmStart?: MixtureParams | null;
  cfg?: SentimentCoreConfig;
}

type ModelFamily = BucketFit['modelFamily'];

interface FinalizeFitInput {
  input: FitBucketInput;
  usable: MarketConstraint[];
  modelFamily: ModelFamily;
  params: MixtureParams;
  parameterVector: number[];
  toParams: (values: number[]) => MixtureParams;
  bounds: Array<{ name: string; value: number; lo: number; hi: number }>;
  minEffectiveMarkets: number;
  iterations: number;
  solveMs: number;
  fallbackReasons?: string[];
}

function finalizeFit(args: FinalizeFitInput): BucketFit {
  const { input, usable, params, parameterVector, toParams } = args;
  const cfg = input.cfg ?? defaultSentimentCoreConfig;
  const { spot, sigmaRef } = input;
  const bucket = usable[0]!.expiryBucket;
  const exactExpiries = [...new Set(usable.map((c) => c.expiryMs).filter((x): x is number => x != null))];
  const expiryMs = exactExpiries[0] ?? null;
  const lnSpot = Math.log(spot);
  const tauBucket = usable.reduce((a, c) => a + c.tauYears, 0) / usable.length;
  const sigmaRefSqrtTau = sigmaRef * Math.sqrt(Math.max(tauBucket, 0));
  const residuals: FitResidual[] = usable.map((c) => {
    const mp = modelQuote(c, params, spot);
    return { marketId: c.marketId, modelP: mp, marketP: c.pDebiased, residual: mp - c.pDebiased, weight: c.weight };
  });
  const wsum = usable.reduce((a, c) => a + c.weight, 0);
  const weightSqSum = usable.reduce((a, c) => a + c.weight * c.weight, 0);
  const fitRmse = Math.sqrt(residuals.reduce((a, r) => a + r.weight * r.residual * r.residual, 0) / wsum);
  const effectiveMarkets = weightSqSum > 0 ? (wsum * wsum) / weightSqSum : 0;
  const weightHhi = wsum > 0 ? weightSqSum / (wsum * wsum) : 1;
  const maxAbsResidual = residuals.reduce((max, r) => Math.max(max, Math.abs(r.residual)), 0);
  const boundaryFlags: string[] = [];
  const flagBound = (name: string, value: number, lo: number, hi: number) => {
    const epsilon = Math.max(1e-7, (hi - lo) * 1e-4);
    if (Math.abs(value - lo) <= epsilon) boundaryFlags.push(`${name}:min`);
    if (Math.abs(value - hi) <= epsilon) boundaryFlags.push(`${name}:max`);
  };
  for (const bound of args.bounds) flagBound(bound.name, bound.value, bound.lo, bound.hi);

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
  const rawSkew5 = mixtureSurvival((1 + mUp) * spot, params) - mixtureCdf((1 - mUp) * spot, params);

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
  const constraintKinds = usable.reduce<Record<string, number>>((counts, c) => {
    counts[c.kind] = (counts[c.kind] ?? 0) + 1;
    return counts;
  }, {});

  const singularValues = quoteJacobianSingularValues(usable, parameterVector, toParams, spot, cfg.fit.solver.jacobianStep);
  const parameterCount = parameterVector.length;
  const largestSingular = singularValues[0] ?? 0;
  const rankCutoff = largestSingular * cfg.fit.identificationRankTolerance;
  const jacobianRank = singularValues.filter((value) => value > rankCutoff).length;
  const smallestSingular = singularValues[singularValues.length - 1] ?? 0;
  const conditionNumber = jacobianRank === parameterCount && smallestSingular > 0 ? largestSingular / smallestSingular : null;
  const fatalReasons: string[] = [];
  const warningReasons: string[] = [];
  if (effectiveMarkets + 1e-9 < args.minEffectiveMarkets) fatalReasons.push('effective_markets_below_parameter_count');
  if (jacobianRank < parameterCount) fatalReasons.push('market_quote_jacobian_rank_deficient');
  if (conditionNumber != null && conditionNumber > cfg.fit.maxIdentificationCondition) fatalReasons.push('market_quote_jacobian_ill_conditioned');
  // A bound can represent a legitimate effectively-one-component surface. Keep
  // the read visible, but mark it as a warning instead of making the API flicker
  // between present/absent as lambda touches 5% or 95%.
  if (boundaryFlags.length > 0) warningReasons.push('optimizer_parameter_on_boundary');
  if (!Number.isFinite(fitRmse) || fitRmse > cfg.fit.maxAcceptedRmse) fatalReasons.push('fit_rmse_above_limit');
  if (![params.mu1, params.sigma1, params.mu2, params.sigma2, params.lambda, medianF, sigmaMix].every(Number.isFinite)) {
    fatalReasons.push('non_finite_fit');
  }
  const reasons = [...fatalReasons, ...warningReasons];

  return {
    modelFamily: args.modelFamily,
    bucket,
    expiryMs,
    params,
    fitRmse,
    residuals,
    medianF,
    drift,
    skew5,
    bias,
    sigmaMix,
    sigmaRefSqrtTau,
    dispersionGap: sigmaMix - sigmaRefSqrtTau,
    nMarkets: usable.length,
    diagnostics: {
      modelFamily: args.modelFamily,
      ...(args.fallbackReasons ? { fallbackFrom: { modelFamily: 'mixture_lognormal_5p' as const, reasons: args.fallbackReasons } } : {}),
      effectiveMarkets, weightHhi, maxAbsResidual, boundaryFlags, constraintKinds,
      identification: {
        status: jacobianRank === parameterCount && effectiveMarkets + 1e-9 >= args.minEffectiveMarkets ? 'identified' : 'underidentified',
        jacobianRank,
        parameterCount,
        conditionNumber,
        singularValues,
      },
      qualityGate: {
        status: fatalReasons.length > 0 ? 'failed' : warningReasons.length > 0 ? 'warning' : 'passed',
        reasons,
      },
    },
    dislocations,
    tauYears: tauBucket,
    coverage,
    iterations: args.iterations,
    solveMs: args.solveMs,
  };
}

function fitMixtureCandidate(input: FitBucketInput, usable: MarketConstraint[]): BucketFit {
  const cfg = input.cfg ?? defaultSentimentCoreConfig;
  const lnSpot = Math.log(input.spot);
  const tau = usable.reduce((sum, c) => sum + c.tauYears, 0) / usable.length;
  const sigmaRefSqrtTau = input.sigmaRef * Math.sqrt(Math.max(tau, 0));
  const [sLo, sHi] = cfg.fit.sigmaBounds;
  const [lLo, lHi] = cfg.fit.lambdaBounds;
  const lower = [lnSpot - cfg.fit.muHalfWidth, sLo, lnSpot - cfg.fit.muHalfWidth, sLo, lLo];
  const upper = [lnSpot + cfg.fit.muHalfWidth, sHi, lnSpot + cfg.fit.muHalfWidth, sHi, lHi];
  const warm = input.warmStart;
  const x0 = warm ? [warm.mu1, warm.sigma1, warm.mu2, warm.sigma2, warm.lambda] : [
    lnSpot, clamp(cfg.fit.coldSigma1Factor * sigmaRefSqrtTau, sLo, sHi),
    lnSpot, clamp(cfg.fit.coldSigma2Factor * sigmaRefSqrtTau, sLo, sHi), cfg.fit.coldLambda,
  ];
  const sqrtGamma = Math.sqrt(cfg.fit.gamma);
  const residualFn = (x: number[]) => {
    const params = paramsFromVec(x);
    return [
      ...usable.map((c) => Math.sqrt(c.weight) * (modelQuote(c, params, input.spot) - c.pDebiased)),
      sqrtGamma * (mixtureLogStd(params) - sigmaRefSqrtTau),
    ];
  };
  const started = performance.now();
  const lm = levenbergMarquardt(residualFn, x0, lower, upper, cfg.fit.solver);
  return finalizeFit({
    input, usable, modelFamily: 'mixture_lognormal_5p', params: paramsFromVec(lm.x),
    parameterVector: lm.x, toParams: paramsFromVec, minEffectiveMarkets: cfg.fit.minEffectiveMarkets,
    bounds: ['mu1', 'sigma1', 'mu2', 'sigma2', 'lambda'].map((name, i) => ({ name, value: lm.x[i]!, lo: lower[i]!, hi: upper[i]! })),
    iterations: lm.iterations, solveMs: performance.now() - started,
  });
}

function singleParams(x: number[]): MixtureParams {
  return { mu1: x[0]!, sigma1: x[1]!, mu2: x[0]!, sigma2: x[1]!, lambda: 0.5 };
}

function fitSingleCandidate(input: FitBucketInput, usable: MarketConstraint[], fallbackReasons: string[]): BucketFit {
  const cfg = input.cfg ?? defaultSentimentCoreConfig;
  const lnSpot = Math.log(input.spot);
  const tau = usable.reduce((sum, c) => sum + c.tauYears, 0) / usable.length;
  const sigmaRefSqrtTau = input.sigmaRef * Math.sqrt(Math.max(tau, 0));
  const [sLo, sHi] = cfg.fit.sigmaBounds;
  const lower = [lnSpot - cfg.fit.muHalfWidth, sLo];
  const upper = [lnSpot + cfg.fit.muHalfWidth, sHi];
  const warm = input.warmStart;
  const x0 = warm
    ? [warm.lambda * warm.mu1 + (1 - warm.lambda) * warm.mu2, clamp(mixtureLogStd(warm), sLo, sHi)]
    : [lnSpot, clamp(sigmaRefSqrtTau, sLo, sHi)];
  const sqrtGamma = Math.sqrt(cfg.fit.gamma);
  const residualFn = (x: number[]) => {
    const params = singleParams(x);
    return [
      ...usable.map((c) => Math.sqrt(c.weight) * (modelQuote(c, params, input.spot) - c.pDebiased)),
      sqrtGamma * (x[1]! - sigmaRefSqrtTau),
    ];
  };
  const started = performance.now();
  const lm = levenbergMarquardt(residualFn, x0, lower, upper, cfg.fit.solver);
  return finalizeFit({
    input, usable, modelFamily: 'lognormal_2p', params: singleParams(lm.x),
    parameterVector: lm.x, toParams: singleParams, minEffectiveMarkets: cfg.fit.minEffectiveMarketsFallback,
    bounds: ['mu', 'sigma'].map((name, i) => ({ name, value: lm.x[i]!, lo: lower[i]!, hi: upper[i]! })),
    iterations: lm.iterations, solveMs: performance.now() - started, fallbackReasons,
  });
}

/**
 * Fit the richest locally identified model. The five-parameter mixture is tried
 * first; a two-parameter lognormal is used only when the mixture fails its gate
 * and the simpler surface independently passes its own rank/quality checks.
 */
export function fitBucket(input: FitBucketInput): BucketFit | null {
  const usable = input.constraints.filter((c) => c.weight > 0);
  if (usable.length < 2) return null;
  const exactExpiries = [...new Set(usable.map((c) => c.expiryMs).filter((x): x is number => x != null))];
  if (exactExpiries.length > 1) return null;
  let mixture: BucketFit | null = null;
  if (usable.length >= 5) {
    mixture = fitMixtureCandidate(input, usable);
    if (mixture.diagnostics.identification.status === 'identified' &&
        mixture.diagnostics.qualityGate.status !== 'failed') return mixture;
  }
  const fallbackReasons = mixture?.diagnostics.qualityGate.reasons ?? ['insufficient_constraints_for_5p'];
  return fitSingleCandidate(input, usable, fallbackReasons);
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
