/**
 * Module 4 — Spot-residual momentum.
 *
 * The idea: strip out the belief change that is merely mechanical (spot moved, so
 * price-conditional markets reprice) and keep the *residual* — traders changing
 * their minds beyond what spot explains. Per market we compute a delta by
 * bump-and-reprice against the fitted mixture, subtract delta·ΔS from the observed
 * Δp, orient to bullish, weight by liquidity and a time-to-expiry fade, aggregate,
 * and EWMA-smooth. The z-score normalizes by trailing volatility of the signal.
 *
 * Stateful but replay-safe: state advances only via `updateMomentum(state, bar)`
 * with monotnon-decreasing timestamps, so a backtest replays identical bars.
 */
import type { SentimentCoreConfig } from './config.js';
import { defaultSentimentCoreConfig } from './config.js';
import type { MarketConstraint, MixtureParams } from './types.js';
import { modelQuote } from './distribution.js';
import { clamp, ewmaUpdate, logit, stddev } from './numeric.js';

const MIN_MS = 60_000;
const DAY_MS = 86_400_000;

/**
 * Near-expiry steepness correction, f(τ) = 1 − a·exp(−τ/b). Bump-and-reprice is
 * measurably too steep close to expiry; f scales delta down there and tends to 1 far
 * out, so long-horizon deltas are untouched. `a = 0` disables it exactly.
 */
function tauCorrection(tauHours: number, cfg: SentimentCoreConfig): number {
  const { a, bHours } = cfg.momentum.deltaTauCorrection;
  if (a <= 0) return 1;
  return 1 - a * Math.exp(-Math.max(tauHours, 0) / bHours);
}

/**
 * Bump-and-reprice delta: sensitivity of the market's native quote to spot, under
 * a sticky-moneyness bump (shift both μ's by ln(1±bump)), scaled by the near-expiry
 * correction. Units: probability per $.
 */
export function marketDelta(
  c: MarketConstraint,
  params: MixtureParams,
  spot: number,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): number {
  const bump = cfg.momentum.spotBump;
  const up = Math.log(1 + bump);
  const down = Math.log(1 - bump);
  const shift = (d: number): MixtureParams => ({ ...params, mu1: params.mu1 + d, mu2: params.mu2 + d });
  const qUp = modelQuote(c, shift(up), spot * (1 + bump));
  const qDown = modelQuote(c, shift(down), spot * (1 - bump));
  return ((qUp - qDown) / (2 * bump * spot)) * tauCorrection(c.tauHours, cfg);
}

/**
 * Like `marketDelta` but in LOG-ODDS space: sensitivity of logit(model price) to
 * spot. Used by the volatility engine so repricing residuals live in logit units
 * (a 0.90→0.95 move counts more than 0.50→0.55, no ad-hoc tail weighting). Units:
 * logit per $.
 */
export function marketDeltaLogit(
  c: MarketConstraint,
  params: MixtureParams,
  spot: number,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): number {
  const bump = cfg.momentum.spotBump;
  const eps = cfg.debias.logitEps;
  const shift = (d: number): MixtureParams => ({ ...params, mu1: params.mu1 + d, mu2: params.mu2 + d });
  const lUp = logit(clamp(modelQuote(c, shift(Math.log(1 + bump)), spot * (1 + bump)), eps, 1 - eps));
  const lDown = logit(clamp(modelQuote(c, shift(Math.log(1 - bump)), spot * (1 - bump)), eps, 1 - eps));
  return ((lUp - lDown) / (2 * bump * spot)) * tauCorrection(c.tauHours, cfg);
}

/**
 * Counterfactual probability move caused by spot alone over a finite interval.
 *
 * The previous return-distribution shape is frozen, while its terminal-price
 * distribution is translated by ln(toSpot / fromSpot). This is the finite-move
 * counterpart of `marketDelta * dS`: it preserves curvature for digital/range
 * payoffs and also passes both spot endpoints to path-dependent quote functions.
 * No live call site uses this yet; it is exported for champion/challenger replay.
 */
export function marketExactSpotMove(
  c: MarketConstraint,
  params: MixtureParams,
  fromSpot: number,
  toSpot: number,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): number {
  if (!(fromSpot > 0) || !(toSpot > 0)) return NaN;
  if (fromSpot === toSpot) return 0;
  const shift = Math.log(toSpot / fromSpot);
  const translated = { ...params, mu1: params.mu1 + shift, mu2: params.mu2 + shift };
  const fromQuote = modelQuote(c, params, fromSpot);
  const toQuote = modelQuote(c, translated, toSpot);
  return (toQuote - fromQuote) * tauCorrection(c.tauHours, cfg);
}

/** Log-odds version of `marketExactSpotMove`, used by residual validation. */
export function marketExactSpotMoveLogit(
  c: MarketConstraint,
  params: MixtureParams,
  fromSpot: number,
  toSpot: number,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): number {
  if (!(fromSpot > 0) || !(toSpot > 0)) return NaN;
  if (fromSpot === toSpot) return 0;
  const eps = cfg.debias.logitEps;
  const shift = Math.log(toSpot / fromSpot);
  const translated = { ...params, mu1: params.mu1 + shift, mu2: params.mu2 + shift };
  const fromLogit = logit(clamp(modelQuote(c, params, fromSpot), eps, 1 - eps));
  const toLogit = logit(clamp(modelQuote(c, translated, toSpot), eps, 1 - eps));
  return (toLogit - fromLogit) * tauCorrection(c.tauHours, cfg);
}

/** One market's data for a single bar. */
export interface MarketBarEntry {
  weight: number;
  tauHours: number;
  bullishSign: 1 | -1 | 0;
  deltaI: number; // from marketDelta
  dP: number; // change in debiased mid over the bar
  dS: number; // change in spot over the bar
}

export interface BarAggregate {
  residAgg: number; // Σ w·fade·sign·(Δp − delta·ΔS) / Σ w·fade
  rawAgg: number; // Σ w·fade·sign·Δp / Σ w·fade   (no delta subtraction)
  denom: number;
}

function tauFade(tauHours: number, cfg: SentimentCoreConfig): number {
  return Math.min(1, Math.max(0, tauHours) / cfg.momentum.tauFadeHours);
}

/**
 * Collapse a bar's per-market residuals into scalar aggregates. Directionally
 * neutral markets (RANGE, sign 0) carry no momentum signal and are dropped from
 * both numerator and denominator so they don't dilute the read.
 */
export function barAggregate(
  entries: MarketBarEntry[],
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): BarAggregate {
  let residNum = 0;
  let rawNum = 0;
  let denom = 0;
  for (const e of entries) {
    if (e.bullishSign === 0) continue;
    const fade = tauFade(e.tauHours, cfg);
    const w = e.weight * fade;
    if (w <= 0) continue;
    const resid = e.dP - e.deltaI * e.dS;
    residNum += w * e.bullishSign * resid;
    rawNum += w * e.bullishSign * e.dP;
    denom += w;
  }
  return {
    residAgg: denom > 0 ? residNum / denom : 0,
    rawAgg: denom > 0 ? rawNum / denom : 0,
    denom,
  };
}

// ─── Streaming state ─────────────────────────────────────────────────────────────

export interface MomentumState {
  momentumEwma: number | null; // EWMA of residAgg (hl 90m) — this is momentum_raw
  slowEwma: number | null; // EWMA of residAgg (hl 8h) — for acceleration
  rawEwma: number | null; // EWMA of rawAgg (hl 90m) — repricing_total
  history: Array<{ t: number; v: number }>; // momentum_raw over time, for z-score std
  lastBarMs: number | null;
}

export function initMomentumState(): MomentumState {
  return { momentumEwma: null, slowEwma: null, rawEwma: null, history: [], lastBarMs: null };
}

/** Advance the momentum state by one bar. Pure: returns a new state. */
export function updateMomentum(
  state: MomentumState,
  barMs: number,
  agg: BarAggregate,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): MomentumState {
  const dtMin = state.lastBarMs == null ? cfg.momentum.barMinutes : (barMs - state.lastBarMs) / MIN_MS;
  const momentumEwma = ewmaUpdate(state.momentumEwma, agg.residAgg, dtMin, cfg.momentum.ewmaHalflifeMin);
  const slowEwma = ewmaUpdate(state.slowEwma, agg.residAgg, dtMin, cfg.momentum.accelSlowMin);
  const rawEwma = ewmaUpdate(state.rawEwma, agg.rawAgg, dtMin, cfg.momentum.ewmaHalflifeMin);
  const cutoff = barMs - cfg.momentum.zWindowDays * DAY_MS;
  const history = [...state.history, { t: barMs, v: momentumEwma }].filter((h) => h.t >= cutoff);
  return { momentumEwma, slowEwma, rawEwma, history, lastBarMs: barMs };
}

export interface MomentumOutput {
  momentumRaw: number;
  momentumZ: number;
  acceleration: number;
  repricingTotal: number;
}

/** Span of the momentum history in days (0 if fewer than 2 points). */
function historySpanDays(history: Array<{ t: number; v: number }>): number {
  if (history.length < 2) return 0;
  return (history[history.length - 1]!.t - history[0]!.t) / DAY_MS;
}

/**
 * Read the published momentum fields. The z-score is (a) ramped in as history
 * accumulates — a z off a handful of cold-start points is meaningless and would
 * otherwise explode against a near-zero trailing std — and (b) capped, so a single
 * noisy bar can't dominate the sentiment score.
 */
export function momentumOutput(
  state: MomentumState,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): MomentumOutput {
  const momentumRaw = state.momentumEwma ?? 0;
  const trailingStd = Math.max(stddev(state.history.map((h) => h.v)), cfg.momentum.zStdFloor);
  const rawZ = momentumRaw / trailingStd;
  const ramp = clamp(historySpanDays(state.history) / cfg.momentum.zRampDays, 0, 1);
  const momentumZ = clamp(rawZ * ramp, -cfg.momentum.zCap, cfg.momentum.zCap);
  return {
    momentumRaw,
    momentumZ,
    acceleration: (state.momentumEwma ?? 0) - (state.slowEwma ?? 0),
    repricingTotal: state.rawEwma ?? 0,
  };
}
