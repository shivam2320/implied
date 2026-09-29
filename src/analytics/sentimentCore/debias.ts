/**
 * Module 3 — Debiasing (single log-odds expansion).
 *
 * On Polymarket YES + NO ≈ $1, so a favorite trading below its true value and its
 * longshot complement trading above are the *same* distortion, seen from two
 * sides — not two independent effects. Capital-cost (tenor-dependent) and the
 * favorite-longshot bias (tenor-independent) are both this one shape. So we
 * correct them with a single monotone map that *expands* log-odds away from 0.5:
 *
 *   logit(p_true) = α + β(τ)·logit(p_market),   β(τ) = β0 + β1·τ,   β > 1
 *
 * Favorites get lifted (0.97 → ~0.98), longshots get cut (0.03 → ~0.018), and the
 * effect widens with tenor. Calibration:
 *   • β1 (tenor-dependent = capital cost) — from near-certainty markets (mid>0.97):
 *     how much extra expansion each year of tenor needs to pull favorites to ~1.
 *   • α, β0 (tenor-independent = plain FLB) — from resolved-market history
 *     (short-tenor only, so capital cost doesn't contaminate): logit(realized
 *     frequency) regressed on logit(mid).
 * Cold start is a no-op at short tenor and a mild expansion at long tenor.
 */
import type { SentimentCoreConfig } from './config.js';
import { defaultSentimentCoreConfig } from './config.js';
import { clamp, logit, sigmoid } from './numeric.js';
import type { MarketConstraint } from './types.js';

/** θ of the log-odds expansion. */
export interface DebiasParams {
  alpha: number;
  beta0: number;
  beta1: number;
}

export function coldDebiasParams(cfg: SentimentCoreConfig = defaultSentimentCoreConfig): DebiasParams {
  return { alpha: cfg.debias.coldAlpha, beta0: cfg.debias.coldBeta0, beta1: cfg.debias.coldBeta1 };
}

/** Apply the expansion to one price. Monotone increasing in p; clamped. */
export function debiasPrice(
  p: number,
  tauYears: number,
  params: DebiasParams,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): number {
  const eps = cfg.debias.logitEps;
  const lp = logit(clamp(p, eps, 1 - eps));
  const beta = params.beta0 + params.beta1 * Math.max(0, tauYears);
  const lt = params.alpha + beta * lp;
  return clamp(sigmoid(lt), cfg.debias.pCapLow, cfg.debias.pCapHigh);
}

/** Fill `pDebiased` on each constraint (returns new objects; pRaw untouched). */
export function applyDebias(
  constraints: MarketConstraint[],
  params: DebiasParams,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): MarketConstraint[] {
  return constraints.map((c) => ({ ...c, pDebiased: debiasPrice(c.pRaw, c.tauYears, params, cfg) }));
}

// ─── Calibration ─────────────────────────────────────────────────────────────────

/** Near-certainty market sample (mid above the threshold), for the β1 fit. */
export interface YieldSample {
  tauYears: number;
  mid: number;
}

/** Resolved-market sample: the mid ~24h before resolution and the 0/1 outcome. */
export interface ResolvedSample {
  p: number;
  outcome: 0 | 1;
  tauYears?: number; // original tenor; used to keep the FLB fit short-tenor only
  observedAtMs?: number;
  resolvedAtMs?: number;
}

export interface DebiasCalibrationReport {
  params: DebiasParams;
  mode: 'cold_start' | 'partially_learned' | 'learned';
  flb: { source: 'cold_start' | 'learned'; samples: number; minimum: number };
  tenor: { source: 'cold_start' | 'learned'; samples: number; minimum: number };
}

/**
 * Fit the tenor-independent part (α, β0) from resolved history: bin by log-odds,
 * take each bin's realized frequency, and regress logit(freq) on logit(mid). Only
 * short-tenor markets are used (capital cost is negligible there). Returns null on
 * insufficient data (→ cold start).
 */
export function calibrateFlb(
  samples: ResolvedSample[],
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): { alpha: number; beta0: number } | null {
  const eps = cfg.debias.logitEps;
  const usable = samples.filter((s) => s.tauYears == null || s.tauYears <= cfg.debias.flbMaxTauYears);
  if (usable.length < cfg.debias.flbMinResolved) return null;

  // Decile bins by log-odds; each bin contributes (mean logit(mid), logit(freq)).
  const sorted = [...usable].sort((a, b) => a.p - b.p);
  const bins = 10;
  const per = Math.floor(sorted.length / bins);
  if (per < 5) return null;
  const xs: number[] = [];
  const ys: number[] = [];
  const ws: number[] = [];
  for (let b = 0; b < bins; b++) {
    const slice = sorted.slice(b * per, b === bins - 1 ? sorted.length : (b + 1) * per);
    if (slice.length === 0) continue;
    const meanLp = slice.reduce((a, s) => a + logit(clamp(s.p, eps, 1 - eps)), 0) / slice.length;
    const freq = clamp(slice.reduce((a, s) => a + s.outcome, 0) / slice.length, 0.02, 0.98);
    xs.push(meanLp);
    ys.push(logit(freq));
    ws.push(slice.length);
  }
  const fit = weightedLinReg(xs, ys, ws);
  if (!fit) return null;
  // β0 must expand (>0); keep it sane.
  return { alpha: fit.intercept, beta0: clamp(fit.slope, 0.5, 3) };
}

/**
 * Fit the tenor-dependent part (β1) from near-certainty markets. Each favorite
 * "should" sit at the anchor prob; the shortfall it hasn't been lifted by α+β0 is
 * attributed to tenor. Least-squares through origin of that shortfall on (τ·logit):
 *   (logit(anchor) − α − β0·L) = β1·(τ·L),   L = logit(mid)
 */
export function calibrateBeta1(
  samples: YieldSample[],
  ab: { alpha: number; beta0: number },
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): number | null {
  const eps = cfg.debias.logitEps;
  const near = samples.filter((s) => s.mid > cfg.debias.nearCertaintyMid && s.tauYears > 0);
  if (near.length < cfg.debias.minNearCert) return null;
  const anchor = logit(cfg.debias.beta1AnchorProb);
  let sxx = 0;
  let sxy = 0;
  for (const s of near) {
    const L = logit(clamp(s.mid, eps, 1 - eps));
    const X = s.tauYears * L;
    const Y = anchor - ab.alpha - ab.beta0 * L;
    sxx += X * X;
    sxy += X * Y;
  }
  if (sxx <= 0) return null;
  return clamp(sxy / sxx, 0, cfg.debias.maxBeta1);
}

/**
 * Full calibration: α, β0 from resolved history (or cold start), then β1 from the
 * near-certainty universe (or cold start). Each part falls back independently.
 */
export function calibrateDebias(
  nearCertainty: YieldSample[],
  resolved: ResolvedSample[],
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): DebiasParams {
  return calibrateDebiasWithReport(nearCertainty, resolved, cfg).params;
}

export function calibrateDebiasWithReport(
  nearCertainty: YieldSample[],
  resolved: ResolvedSample[],
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): DebiasCalibrationReport {
  const cold = coldDebiasParams(cfg);
  const flb = calibrateFlb(resolved, cfg);
  const alpha = flb?.alpha ?? cold.alpha;
  const beta0 = flb?.beta0 ?? cold.beta0;
  const tenor = calibrateBeta1(nearCertainty, { alpha, beta0 }, cfg);
  const params = { alpha, beta0, beta1: tenor ?? cold.beta1 };
  const flbLearned = flb != null;
  const tenorLearned = tenor != null;
  return {
    params,
    mode: flbLearned && tenorLearned ? 'learned' : flbLearned || tenorLearned ? 'partially_learned' : 'cold_start',
    flb: { source: flbLearned ? 'learned' : 'cold_start', samples: resolved.filter((s) => s.tauYears == null || s.tauYears <= cfg.debias.flbMaxTauYears).length, minimum: cfg.debias.flbMinResolved },
    tenor: { source: tenorLearned ? 'learned' : 'cold_start', samples: nearCertainty.filter((s) => s.mid > cfg.debias.nearCertaintyMid && s.tauYears > 0).length, minimum: cfg.debias.minNearCert },
  };
}

/** Expanding-window, strictly out-of-sample FLB check. */
export function rollingFlbValidation(
  samples: ResolvedSample[],
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): { n: number; raw_brier: number | null; calibrated_brier: number | null; improvement: number | null } {
  const ordered = samples.filter((s) => s.resolvedAtMs != null).sort((a, b) => a.resolvedAtMs! - b.resolvedAtMs!);
  let rawLoss = 0; let calibratedLoss = 0; let n = 0;
  for (let i = cfg.debias.flbMinResolved; i < ordered.length; i++) {
    const fit = calibrateFlb(ordered.slice(0, i), cfg);
    if (!fit) continue;
    const sample = ordered[i]!;
    const calibrated = debiasPrice(sample.p, 0, { alpha: fit.alpha, beta0: fit.beta0, beta1: 0 }, cfg);
    rawLoss += (sample.p - sample.outcome) ** 2;
    calibratedLoss += (calibrated - sample.outcome) ** 2;
    n += 1;
  }
  if (!n) return { n: 0, raw_brier: null, calibrated_brier: null, improvement: null };
  const raw = rawLoss / n; const calibrated = calibratedLoss / n;
  return { n, raw_brier: raw, calibrated_brier: calibrated, improvement: raw - calibrated };
}

/** Weighted OLS of y on x. Returns null for degenerate input. */
function weightedLinReg(xs: number[], ys: number[], ws: number[]): { slope: number; intercept: number } | null {
  const W = ws.reduce((a, b) => a + b, 0);
  if (W <= 0 || xs.length < 2) return null;
  const mx = xs.reduce((a, x, i) => a + ws[i]! * x, 0) / W;
  const my = ys.reduce((a, y, i) => a + ws[i]! * y, 0) / W;
  let sxx = 0;
  let sxy = 0;
  for (let i = 0; i < xs.length; i++) {
    const dx = xs[i]! - mx;
    sxx += ws[i]! * dx * dx;
    sxy += ws[i]! * dx * (ys[i]! - my);
  }
  if (sxx <= 1e-12) return null;
  const slope = sxy / sxx;
  return { slope, intercept: my - slope * mx };
}
