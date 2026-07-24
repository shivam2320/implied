/**
 * Volatility engine (v2) — reads from the sentiment fitted-distribution infra.
 *
 * It does NOT recompute distributions, deltas, or debiased prices: it consumes the
 * per-bucket fit (θ, σ_mix, σ_ref·√τ), the debiased mids, per-market weights, and
 * the bump-and-reprice delta machinery already produced by the sentiment pipeline.
 *
 * Two outputs per (asset, bucket):
 *   • Flow (0-100) — repricing intensity, spot-de-noised, log-odds, percentile-
 *     normalized per asset. Capital is split out as a separate confidence field.
 *   • Uncertainty — σ_mix / (σ_ref·√τ): the market's implied width vs options.
 *
 * All streaming state advances only forward (replay-safe).
 */
import type { SentimentCoreConfig } from './config.js';
import { defaultSentimentCoreConfig } from './config.js';
import type { BucketFit, ExpiryBucket, MarketConstraint, MixtureParams } from './types.js';
import { clamp, ewmaUpdate, logit, mean, percentileRank, stddev } from './numeric.js';
import { marketDeltaLogit } from './momentum.js';

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

export type FlowState = 'Expansion' | 'Compression' | 'Stable';
export type FlowLabel = 'Very Low' | 'Low' | 'Normal' | 'High' | 'Extreme';
export type UncertaintyBand = 'Low' | 'Normal' | 'Elevated' | 'High' | 'Extreme';

export interface VolatilityOutput {
  bucket: ExpiryBucket;
  flow_score: number | null; // 0-100 percentile of raw_blend, or null if no ingredients
  flow_label: FlowLabel | null;
  flow_state: FlowState;
  flow_confidence: number; // 0-1, size/participation (multiplicative, not in the score)
  warming_up: boolean;
  active_ingredients: string[];
  repricing_total: number; // raw |Δlogit|/hr aggregate (reference)
  repricing_residual: number; // spot-de-noised |resid|/hr aggregate (drives the score)
  acceleration: number | null; // fast−slow EWMA of residual intensity (null until both EWMAs seeded)
  term_disagreement: number | null; // up/down term-structure spread (null when < min expiries — hide, don't zero)
  uncertainty: number | null; // σ_mix / (σ_ref·√τ)
  uncertainty_band: UncertaintyBand | null;
  options_divergence: number | null;
  changes: { '1h': number | null; '4h': number | null; '24h': number | null };
  ts: string;
}

// ─── Proximity / strike helpers ──────────────────────────────────────────────────

function representativeStrike(c: MarketConstraint, spot: number): number {
  if (c.kind === 'RANGE') return ((c.strikes[0] ?? spot) + (c.strikes[1] ?? spot)) / 2;
  return c.strikes[0] ?? spot; // UP_DOWN session open ≈ spot
}

/** Gaussian proximity weight: 1 at spot, decaying with relative distance. */
function ntmWeight(strike: number, spot: number, cfg: SentimentCoreConfig): number {
  if (spot <= 0) return 0;
  const d = Math.abs(strike - spot) / spot;
  return Math.exp(-(d * d) / (2 * cfg.volatility.ntmSigma * cfg.volatility.ntmSigma));
}

// ─── Fix 1 + 7: spot-residual repricing in log-odds ──────────────────────────────

export interface BucketRepricing {
  repricingTotal: number; // Σ w·|Δlogit| / Σ w, per hour
  repricingResidual: number; // Σ w·|Δlogit − δ_logit·ΔS| / Σ w, per hour
  measured: boolean; // at least one market had a prior logit
  newLogits: Record<string, number>; // logit(pDebiased) now, for the next bar
}

/**
 * Per-bucket repricing intensity. Reuses the fit params + `marketDeltaLogit` to
 * strip the spot-explained part in log-odds space. A market with no prior logit
 * contributes nothing this bar (same skip rule as sentiment momentum) but its
 * current logit is recorded for next time.
 */
export function bucketRepricing(
  cons: MarketConstraint[],
  params: MixtureParams | null,
  spot: number,
  prevLogits: Record<string, number>,
  dS: number,
  dtHours: number,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): BucketRepricing {
  const eps = cfg.debias.logitEps;
  const dt = Math.max(dtHours, cfg.momentum.barMinutes / 60);
  const newLogits: Record<string, number> = {};
  let wSum = 0;
  let totalNum = 0;
  let residNum = 0;
  let measured = false;

  for (const c of cons) {
    const prox = ntmWeight(representativeStrike(c, spot), spot, cfg);
    if (prox < cfg.volatility.ntmFloor) continue;
    const lNow = logit(clamp(c.pDebiased, eps, 1 - eps));
    newLogits[c.marketId] = lNow;
    const prev = prevLogits[c.marketId];
    if (prev == null) continue; // no baseline → no contribution this bar
    const dLogit = lNow - prev;
    const deltaLogit = params ? marketDeltaLogit(c, params, spot, cfg) : 0;
    const resid = dLogit - deltaLogit * dS;
    const w = Math.max(0, c.weight) * prox;
    if (w <= 0) continue;
    wSum += w;
    totalNum += w * Math.abs(dLogit);
    residNum += w * Math.abs(resid);
    measured = true;
  }

  return {
    repricingTotal: wSum > 0 ? totalNum / wSum / dt : 0,
    repricingResidual: wSum > 0 ? residNum / wSum / dt : 0,
    measured,
    newLogits,
  };
}

// ─── Fix 6: term-structure disagreement ──────────────────────────────────────────

/**
 * Do up/down odds form a coherent term structure across expiries? Fit P(up) ~
 * log(horizon) by weighted least squares; return the weighted std of residuals.
 * Null (unmeasurable) when fewer than the configured number of up/down expiries —
 * NOT zero (Fix 5: excluded from the blend, not entered as 0).
 */
export function termDisagreement(
  cons: MarketConstraint[],
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): number | null {
  const pts: Array<{ x: number; p: number; w: number }> = [];
  const horizons = new Set<number>();
  for (const c of cons) {
    if (c.kind !== 'UP_DOWN') continue;
    const days = c.tauYears * 365.25;
    if (days <= 0) continue;
    horizons.add(Math.round(days * 10) / 10);
    pts.push({ x: Math.log(days), p: c.pDebiased, w: Math.max(1e-6, c.weight) });
  }
  if (horizons.size < cfg.volatility.minDisagreementExpiries) return null;

  const W = pts.reduce((a, q) => a + q.w, 0);
  const mx = pts.reduce((a, q) => a + q.w * q.x, 0) / W;
  const my = pts.reduce((a, q) => a + q.w * q.p, 0) / W;
  let sxx = 0;
  let sxy = 0;
  for (const q of pts) {
    sxx += q.w * (q.x - mx) ** 2;
    sxy += q.w * (q.x - mx) * (q.p - my);
  }
  if (sxx <= 1e-9) return null; // no spread across expiries → undefined
  const slope = sxy / sxx;
  const intercept = my - slope * mx;
  let varNum = 0;
  for (const q of pts) varNum += q.w * (q.p - (intercept + slope * q.x)) ** 2;
  return Math.sqrt(varNum / W);
}

// ─── Fix 5 + 6: renormalized blend over measurable ingredients ───────────────────

export interface Ingredients {
  residualIntensity: number | null;
  acceleration: number | null;
  termDisagreement: number | null;
}

export interface Blend {
  rawBlend: number | null;
  activeIngredients: string[];
}

/** Weighted mean over ONLY the measurable ingredients (excluded, never zeroed). */
export function blendIngredients(ing: Ingredients, cfg: SentimentCoreConfig = defaultSentimentCoreConfig): Blend {
  const w = cfg.volatility.weights;
  const parts: Array<{ name: string; x: number; w: number }> = [];
  if (ing.residualIntensity != null) parts.push({ name: 'residual_intensity', x: ing.residualIntensity, w: w.residualIntensity });
  if (ing.acceleration != null) parts.push({ name: 'acceleration', x: ing.acceleration, w: w.acceleration });
  if (ing.termDisagreement != null) parts.push({ name: 'term_disagreement', x: ing.termDisagreement, w: w.termDisagreement });
  if (parts.length === 0) return { rawBlend: null, activeIngredients: [] };
  const wSum = parts.reduce((a, p) => a + p.w, 0);
  const rawBlend = parts.reduce((a, p) => a + p.w * p.x, 0) / wSum;
  return { rawBlend, activeIngredients: parts.map((p) => p.name) };
}

// ─── Fix 3: confidence (capital, split out of the score) ─────────────────────────

export function flowConfidence(
  depthUsd: number,
  volume24hUsd: number,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): number {
  return Math.min(1, Math.log1p(Math.max(0, depthUsd + volume24hUsd)) / Math.log1p(cfg.volatility.capRefUsd));
}

// ─── Fix 2: uncertainty ratio + bands ────────────────────────────────────────────

export function uncertaintyRatio(fit: BucketFit, cfg: SentimentCoreConfig = defaultSentimentCoreConfig): {
  value: number;
  band: UncertaintyBand;
} | null {
  if (fit.sigmaRefSqrtTau <= 0) return null;
  const value = fit.sigmaMix / fit.sigmaRefSqrtTau;
  const b = cfg.volatility.uncertaintyBands;
  const band: UncertaintyBand =
    value < b.low ? 'Low' : value < b.normal ? 'Normal' : value < b.elevated ? 'Elevated' : value < b.high ? 'High' : 'Extreme';
  return { value, band };
}

// ─── Fix 4: percentile score + warm-up ───────────────────────────────────────────

export function flowLabelFor(score: number, cfg: SentimentCoreConfig = defaultSentimentCoreConfig): FlowLabel {
  const L = cfg.volatility.flowLabels;
  return score < L.veryLow ? 'Very Low' : score < L.low ? 'Low' : score < L.normal ? 'Normal' : score < L.high ? 'High' : 'Extreme';
}

function historySpanDays(history: Array<{ t: number; v: number }>): number {
  if (history.length < 2) return 0;
  return (history[history.length - 1]!.t - history[0]!.t) / DAY_MS;
}

/** flow_score = percentile-rank of raw_blend within the asset's trailing history × 100, ramped in. */
export function percentileScore(
  rawBlendNow: number,
  history: Array<{ t: number; v: number }>,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): { flowScore: number; warmingUp: boolean } {
  const pct = percentileRank(rawBlendNow, history.map((h) => h.v)) * 100;
  const spanDays = historySpanDays(history);
  const ramp = clamp(spanDays / cfg.volatility.warmupDays, 0, 1);
  return { flowScore: pct * ramp, warmingUp: ramp < 1 };
}

// ─── Fix 9: flow vs options divergence ───────────────────────────────────────────

function zScore(value: number, sample: number[]): number {
  const sd = stddev(sample);
  if (sd < 1e-12) return 0;
  return (value - mean(sample)) / sd;
}

/**
 * z(raw_blend) − z(24h change in σ_ref), each against its own trailing history.
 * Positive → the prediction-market crowd is churning more than options imply.
 */
export function optionsDivergence(
  rawBlendNow: number,
  rawBlendHist: Array<{ t: number; v: number }>,
  sigmaRefNow: number,
  sigmaRefHist: Array<{ t: number; v: number }>,
  nowMs: number,
): number | null {
  if (rawBlendHist.length < 5 || sigmaRefHist.length < 5) return null;
  // 24h change in σ_ref vs the nearest reading ~24h ago.
  const target = nowMs - DAY_MS;
  let past: number | null = null;
  for (const h of sigmaRefHist) {
    if (h.t <= target) past = h.v;
    else break;
  }
  if (past == null) return null;
  const dSigmaNow = sigmaRefNow - past;
  const dSigmaHist = sigmaRefHist.slice(1).map((h, i) => h.v - sigmaRefHist[i]!.v);
  const zFlow = zScore(rawBlendNow, rawBlendHist.map((h) => h.v));
  const zVol = zScore(dSigmaNow, dSigmaHist);
  return zFlow - zVol;
}

// ─── Fix 8: Expansion/Compression hysteresis state machine ───────────────────────

export interface FlowStateInput {
  score: number;
  accel: number;
  disagreementElevated: boolean;
}

/** Decide the next flow state with enter/exit bands + dwell (Fix 8). Pure. */
export function nextFlowState(
  cur: FlowState,
  pendingState: FlowState | null,
  pendingCount: number,
  input: FlowStateInput,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): { flowState: FlowState; pendingState: FlowState | null; pendingCount: number } {
  const h = cfg.volatility.hysteresis;
  const rising = input.accel > 0;
  let desired: FlowState = cur;
  if (cur === 'Expansion') {
    if (input.score < h.expansionExit) desired = 'Stable';
  } else if (cur === 'Compression') {
    if (input.score > h.compressionExit) desired = 'Stable';
  } else {
    // Stable → try to enter one of the regimes.
    if (input.score >= h.expansionEnter && input.accel > 0 && (input.disagreementElevated || rising)) desired = 'Expansion';
    else if (input.score <= h.compressionEnter && input.accel < 0) desired = 'Compression';
  }

  if (desired === cur) return { flowState: cur, pendingState: null, pendingCount: 0 };
  // Require the desired change to hold for `dwellCycles` consecutive cycles.
  const count = pendingState === desired ? pendingCount + 1 : 1;
  if (count >= h.dwellCycles) return { flowState: desired, pendingState: null, pendingCount: 0 };
  return { flowState: cur, pendingState: desired, pendingCount: count };
}

// ─── Changes on the pre-percentile raw_blend ─────────────────────────────────────

function changeOver(nowVal: number, nowMs: number, history: Array<{ t: number; v: number }>, windowMs: number): number | null {
  const target = nowMs - windowMs;
  let past: number | null = null;
  for (const h of history) {
    if (h.t <= target) past = h.v;
    else break;
  }
  return past == null ? null : nowVal - past;
}
export function rawBlendChanges(nowVal: number, nowMs: number, history: Array<{ t: number; v: number }>) {
  return {
    '1h': changeOver(nowVal, nowMs, history, HOUR_MS),
    '4h': changeOver(nowVal, nowMs, history, 4 * HOUR_MS),
    '24h': changeOver(nowVal, nowMs, history, 24 * HOUR_MS),
  };
}

// ─── Per-bucket streaming state ──────────────────────────────────────────────────

export interface VolBucketState {
  prevLogits: Record<string, number>;
  fastEwma: number | null; // EWMA of intensity (90m)
  slowEwma: number | null; // EWMA of intensity (8h)
  rawBlendHistory: Array<{ t: number; v: number }>; // trailing 30d, for percentile + changes + divergence
  sigmaRefHistory: Array<{ t: number; v: number }>; // trailing 30d σ_ref, for options divergence
  flowState: FlowState;
  pendingState: FlowState | null;
  pendingCount: number;
  lastBarMs: number | null;
}

export function initVolBucketState(): VolBucketState {
  return {
    prevLogits: {},
    fastEwma: null,
    slowEwma: null,
    rawBlendHistory: [],
    sigmaRefHistory: [],
    flowState: 'Stable',
    pendingState: null,
    pendingCount: 0,
    lastBarMs: null,
  };
}

export interface ComputeVolInput {
  bucket: ExpiryBucket;
  fit: BucketFit | null;
  cons: MarketConstraint[]; // this bucket's debiased constraints
  spot: number;
  dS: number; // spot change since last bar
  depthUsd: number;
  volume24hUsd: number;
  state: VolBucketState;
  nowMs: number;
  cfg?: SentimentCoreConfig;
}

/** Full per-bucket volatility for one bar. Returns the output + advanced state. */
export function computeBucketVolatility(input: ComputeVolInput): { output: VolatilityOutput; state: VolBucketState } {
  const cfg = input.cfg ?? defaultSentimentCoreConfig;
  const { bucket, fit, cons, spot, dS, state, nowMs } = input;
  const dtHours = state.lastBarMs == null ? cfg.momentum.barMinutes / 60 : (nowMs - state.lastBarMs) / HOUR_MS;

  // Fix 1+7: repricing (logit residual).
  const rep = bucketRepricing(cons, fit?.params ?? null, spot, state.prevLogits, dS, dtHours, cfg);

  // Fix 6: ingredients. Intensity → EWMAs for acceleration.
  const intensity = rep.measured ? rep.repricingResidual : null;
  const dtMin = state.lastBarMs == null ? cfg.momentum.barMinutes : (nowMs - state.lastBarMs) / 60_000;
  const fastEwma = intensity == null ? state.fastEwma : ewmaUpdate(state.fastEwma, intensity, dtMin, cfg.momentum.accelFastMin);
  const slowEwma = intensity == null ? state.slowEwma : ewmaUpdate(state.slowEwma, intensity, dtMin, cfg.momentum.accelSlowMin);
  const acceleration = fastEwma != null && slowEwma != null ? fastEwma - slowEwma : null;
  const termDis = termDisagreement(cons, cfg);

  const { rawBlend, activeIngredients } = blendIngredients(
    { residualIntensity: intensity, acceleration, termDisagreement: termDis },
    cfg,
  );

  // Fix 4: percentile score (ranked against PRIOR history, before appending now).
  const scored = rawBlend == null ? null : percentileScore(rawBlend, state.rawBlendHistory, cfg);
  const flowScore = scored?.flowScore ?? null;

  // Fix 8: hysteresis state machine.
  const disagreementElevated = termDis != null && termDis >= cfg.volatility.disagreementElevated;
  const sm =
    flowScore == null
      ? { flowState: state.flowState, pendingState: state.pendingState, pendingCount: state.pendingCount }
      : nextFlowState(
          state.flowState,
          state.pendingState,
          state.pendingCount,
          { score: flowScore, accel: acceleration ?? 0, disagreementElevated },
          cfg,
        );

  // Fix 2: uncertainty.
  const unc = fit ? uncertaintyRatio(fit, cfg) : null;
  // Fix 3: confidence.
  const confidence = flowConfidence(input.depthUsd, input.volume24hUsd, cfg);
  // Fix 9: options divergence.
  const sigmaRefNow = fit ? fit.sigmaRefSqrtTau : null;
  const divergence =
    rawBlend != null && sigmaRefNow != null
      ? optionsDivergence(rawBlend, state.rawBlendHistory, sigmaRefNow, state.sigmaRefHistory, nowMs)
      : null;
  // Changes on raw_blend (pre-percentile).
  const changes = rawBlend != null ? rawBlendChanges(rawBlend, nowMs, state.rawBlendHistory) : { '1h': null, '4h': null, '24h': null };

  // Advance state.
  const cutoff = nowMs - cfg.volatility.percentileWindowDays * DAY_MS;
  const rawBlendHistory =
    rawBlend == null ? state.rawBlendHistory : [...state.rawBlendHistory, { t: nowMs, v: rawBlend }].filter((h) => h.t >= cutoff);
  const sigmaRefHistory =
    sigmaRefNow == null ? state.sigmaRefHistory : [...state.sigmaRefHistory, { t: nowMs, v: sigmaRefNow }].filter((h) => h.t >= cutoff);
  const newState: VolBucketState = {
    prevLogits: rep.newLogits,
    fastEwma,
    slowEwma,
    rawBlendHistory,
    sigmaRefHistory,
    flowState: sm.flowState,
    pendingState: sm.pendingState,
    pendingCount: sm.pendingCount,
    lastBarMs: nowMs,
  };

  const output: VolatilityOutput = {
    bucket,
    flow_score: flowScore == null ? null : Math.round(flowScore * 10) / 10,
    flow_label: flowScore == null ? null : flowLabelFor(flowScore, cfg),
    flow_state: sm.flowState,
    flow_confidence: Math.round(confidence * 1000) / 1000,
    warming_up: scored?.warmingUp ?? true,
    active_ingredients: activeIngredients,
    repricing_total: rep.repricingTotal,
    repricing_residual: rep.repricingResidual,
    acceleration: acceleration == null ? null : Math.round(acceleration * 1e6) / 1e6,
    term_disagreement: termDis == null ? null : Math.round(termDis * 1000) / 1000,
    uncertainty: unc ? Math.round(unc.value * 1000) / 1000 : null,
    uncertainty_band: unc ? unc.band : null,
    options_divergence: divergence == null ? null : Math.round(divergence * 1000) / 1000,
    changes,
    ts: new Date(nowMs).toISOString(),
  };

  return { output, state: newState };
}
