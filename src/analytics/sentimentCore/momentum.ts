/**
 * Module 4 — Spot-residual momentum.
 *
 * The idea: strip out the belief change that is merely mechanical (spot moved, so
 * price-conditional markets reprice) and keep the *residual* — traders changing
 * their minds beyond what spot explains. In beta, the preferred counterfactual
 * freezes the previous fitted mixture and exactly reprices the finite spot move;
 * current-fit delta·ΔS remains the cold-start and rollback fallback. We subtract
 * that mechanical move from observed Δp, orient to bullish, weight by liquidity
 * and a time-to-expiry fade, aggregate, and EWMA-smooth.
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
 *
 * Unlike the legacy linear fallback, the exact counterfactual is deliberately NOT
 * multiplied by the historically fitted near-expiry delta correction. Doing so
 * would no longer be a frozen-surface calculation: it would mix a historical
 * pass-through estimate into the structural residual.
 */
export function marketExactSpotMove(
  c: MarketConstraint,
  params: MixtureParams,
  fromSpot: number,
  toSpot: number,
  _cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): number {
  if (!(fromSpot > 0) || !(toSpot > 0)) return NaN;
  if (fromSpot === toSpot) return 0;
  const shift = Math.log(toSpot / fromSpot);
  const translated = { ...params, mu1: params.mu1 + shift, mu2: params.mu2 + shift };
  const fromQuote = modelQuote(c, params, fromSpot);
  const toQuote = modelQuote(c, translated, toSpot);
  return toQuote - fromQuote;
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
  return toLogit - fromLogit;
}

/**
 * Freeze the previous mixture's per-unit-time dynamics while both spot and the
 * remaining horizon advance. For each component, total log-return mean scales
 * linearly with tau and total log-return volatility scales with sqrt(tau):
 *
 *   m_to = m_from * (tau_to / tau_from)
 *   s_to = s_from * sqrt(tau_to / tau_from)
 *
 * The mixture weight is unchanged and the resulting return distribution is
 * anchored at `toSpot`. This is an explicit diffusion assumption, not something
 * identified by a single terminal surface, so production keeps it behind a
 * disabled candidate switch until validation.
 */
function frozenDiffusionParams(
  params: MixtureParams,
  fromSpot: number,
  toSpot: number,
  fromTauHours: number,
  toTauHours: number,
): MixtureParams | null {
  if (!(fromSpot > 0) || !(toSpot > 0) || !(fromTauHours > 0) ||
      !(toTauHours >= 0) || toTauHours > fromTauHours) return null;
  const ratio = toTauHours / fromTauHours;
  const volScale = Math.sqrt(ratio);
  const lnFromSpot = Math.log(fromSpot);
  const lnToSpot = Math.log(toSpot);
  const scaleMean = (mu: number) => lnToSpot + (mu - lnFromSpot) * ratio;
  // Avoid a zero denominator in quote functions exactly at settlement. The limit
  // is effectively degenerate at toSpot, while normal live markets are filtered
  // before this numerical floor matters.
  const scaleSigma = (sigma: number) => Math.max(sigma * volScale, 1e-12);
  return {
    mu1: scaleMean(params.mu1),
    sigma1: scaleSigma(params.sigma1),
    mu2: scaleMean(params.mu2),
    sigma2: scaleSigma(params.sigma2),
    lambda: params.lambda,
  };
}

/** Exact native-probability move under frozen diffusion plus elapsed time. */
export function marketExactSpotTimeMove(
  c: MarketConstraint,
  params: MixtureParams,
  fromSpot: number,
  toSpot: number,
  fromTauHours: number,
  toTauHours: number,
): number {
  const evolved = frozenDiffusionParams(params, fromSpot, toSpot, fromTauHours, toTauHours);
  if (!evolved) return NaN;
  return modelQuote(c, evolved, toSpot) - modelQuote(c, params, fromSpot);
}

/** Exact log-odds move under frozen diffusion plus elapsed time. */
export function marketExactSpotTimeMoveLogit(
  c: MarketConstraint,
  params: MixtureParams,
  fromSpot: number,
  toSpot: number,
  fromTauHours: number,
  toTauHours: number,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): number {
  const evolved = frozenDiffusionParams(params, fromSpot, toSpot, fromTauHours, toTauHours);
  if (!evolved) return NaN;
  const eps = cfg.debias.logitEps;
  const fromLogit = logit(clamp(modelQuote(c, params, fromSpot), eps, 1 - eps));
  const toLogit = logit(clamp(modelQuote(c, evolved, toSpot), eps, 1 - eps));
  return toLogit - fromLogit;
}

/** One market's data for a single bar. */
export interface MarketBarEntry {
  weight: number;
  tauHours: number;
  bullishSign: 1 | -1 | 0;
  deltaI: number; // from marketDelta
  mechanicalMove?: number; // exact price-only Δp; when present, replaces deltaI·dS
  dP: number; // change in debiased mid over the bar
  dS: number; // change in spot over the bar
}

export interface BarAggregate {
  residAgg: number; // Σ w·fade·sign·(Δp − mechanical spot move) / Σ w·fade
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
    const mechanicalMove = Number.isFinite(e.mechanicalMove) ? e.mechanicalMove! : e.deltaI * e.dS;
    const resid = e.dP - mechanicalMove;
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
