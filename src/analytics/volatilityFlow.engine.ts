import type { AssetMarketSet, MarketView } from './types.js';
import { clamp, ratePerHour, weightedMean, weightedStd } from './math.js';
import { valueAt } from './repricing.engine.js';

/**
 * Volatility-Flow Engine (V3)
 * ───────────────────────────
 * A prediction-market-native volatility measure built from **repricing
 * intensity**, not distribution width. It answers "how aggressively are traders
 * changing beliefs right now?" — measuring active repricing across short-dated,
 * near-the-money markets. Six components:
 *
 *   • Probability Velocity   — logit-adjusted |Δlogit(p)|/hour. Logit weights a
 *                              move by where on the 0..1 scale it sits.
 *   • Acceleration           — change in that velocity (is repricing speeding up?).
 *   • Repricing Density       — magnitude-weighted breadth: Σ(w·|Δ24h|)/Σw, so a
 *                              5pt move and a 40pt move no longer count equally.
 *   • Cross-Market Disagreement — fragmentation of the directional TERM STRUCTURE:
 *                              fit P(up) ~ log(horizon) across directional markets,
 *                              then take the (weighted) std of the residuals. Measures
 *                              whether traders agree on the *timing* of moves — NOT the
 *                              spread of probabilities across strikes (that's Outcome
 *                              Uncertainty). Strike markets (HIT_PRICE/PRICE_RANGE) are
 *                              excluded here, so it no longer saturates on curve shape.
 *   • Distribution Drift      — |ΔE[price]| / spot: is the implied distribution
 *                              itself moving, not just wobbling?
 *   • Capital                 — log-scaled *recent* participation behind the move.
 *
 * Inputs are restricted to short-dated (daily/weekly) markets and weighted by
 * proximity to spot. Pure & deterministic given (set, now).
 */

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const SHORT_DATED_MS = 8 * DAY; // daily + weekly expiries
const NTM_SIGMA = 0.1; // Gaussian width: within ~10% of spot ≈ full weight

// Normalization references — each raw component is scaled to [0,1] against these.
const VELOCITY_REF = 0.2; // logit-units/hour ≈ very fast repricing → velScore 1
const ACCEL_REF = 0.1; // logit-units/hour² change in velocity
const DENSITY_REF = 0.2; // 20pts mean |Δ24h| → densityScore 1
const DISAGREEMENT_REF = 0.1; // 10pts residual std around the term structure → score 1
const DRIFT_REF = 0.02; // 2% expected-price drift → driftScore 1
const SIG_REPRICE = 0.05; // |24h Δprob| ≥ 5pts counts as a repricing market (info only)
const ELEVATED = 0.5; // component score ≥ this counts as "elevated" for signals
const LOW_DENSITY = 0.3; // density below this ⇒ thinning breadth (compression proxy)

export type VolatilityState = 'EXPANSION' | 'COMPRESSION' | 'STABLE';
export type VolatilityFlowRegime = 'VERY_LOW' | 'LOW' | 'NORMAL' | 'HIGH' | 'EXTREME';

export interface VolatilityFlowResult {
  asset: string;
  score: number; // 0..100 — the primary volatility metric
  regime: VolatilityFlowRegime;
  signal: VolatilityState;
  probabilityVelocity: number; // raw weighted logit-velocity (logit-units/hour)
  probabilityAcceleration: number; // signed change in velocity
  repricingDensity: number; // 0..1 — normalized magnitude-weighted breadth
  crossMarketDisagreement: number; // 0..1 — normalized directional term-structure residual std
  distributionDrift: number; // 0..1 — normalized |ΔE[price]|/spot
  capitalScore: number; // 0..1 — recent participation behind the move
  nearSpotMarketCount: number;
  repricingMarketCount: number; // markets with |Δ24h| ≥ 5pts (info)
}

/** Logit transform with the spec's [0.01, 0.99] clamp to keep the tails finite. */
function logit(p: number): number {
  const c = clamp(p, 0.01, 0.99);
  return Math.log(c / (1 - c));
}

/** Per-hour slope of a probability series in LOGIT space. */
function logitRatePerHour(series: Array<{ t: number; p: number }>): number {
  return ratePerHour(series.map((pt) => ({ t: pt.t, p: logit(pt.p) })));
}

/** Representative price for proximity weighting; UP_DOWN markets sit at spot. */
function strikeOf(m: MarketView, spot: number | null): number | null {
  if (m.structure.kind === 'HIT_PRICE') return m.structure.strike;
  if (m.structure.kind === 'PRICE_RANGE') {
    const { lower, upper } = m.structure;
    if (lower != null && upper != null) return (lower + upper) / 2;
    return lower ?? upper ?? null;
  }
  if (m.marketType === 'UP_DOWN') return spot; // inherently at-the-money
  return null;
}

/** Price level for the implied-distribution drift; UP_DOWN/events excluded. */
function priceLevelOf(m: MarketView): number | null {
  if (m.structure.kind === 'HIT_PRICE') return m.structure.strike;
  if (m.structure.kind === 'PRICE_RANGE') {
    const { lower, upper } = m.structure;
    if (lower != null && upper != null) return (lower + upper) / 2;
    return lower ?? upper ?? null;
  }
  return null;
}

/** Gaussian proximity weight: 1 at spot, decaying with relative distance. */
function ntmWeight(strike: number | null, spot: number | null): number {
  if (strike == null) return 0;
  if (spot == null || spot <= 0) return 1; // can't measure distance → neutral
  const d = Math.abs(strike - spot) / spot;
  return Math.exp(-(d * d) / (2 * NTM_SIGMA * NTM_SIGMA));
}

function isShortDated(m: MarketView, now: number): boolean {
  if (m.marketType === 'UP_DOWN') return true; // daily/weekly directional
  return m.expiresAt != null && m.expiresAt - now <= SHORT_DATED_MS && m.expiresAt > now;
}

const REGIME_CUTS: Array<{ max: number; regime: VolatilityFlowRegime }> = [
  { max: 20, regime: 'VERY_LOW' },
  { max: 40, regime: 'LOW' },
  { max: 60, regime: 'NORMAL' },
  { max: 80, regime: 'HIGH' },
  { max: Infinity, regime: 'EXTREME' },
];

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

/**
 * Distribution Drift: how far the implied expected price (Σ prob·level) has moved
 * over the last 24h, as a fraction of spot. Computed over short-dated price
 * markets that have a 24h baseline, so "now" and "prev" cover the same set.
 */
function distributionDrift(set: AssetMarketSet, now: number): number {
  if (set.spot == null || set.spot <= 0) return 0;
  let eNow = 0;
  let ePrev = 0;
  let used = 0;
  for (const m of set.markets) {
    if (!isShortDated(m, now)) continue;
    const level = priceLevelOf(m);
    if (level == null) continue;
    const base = valueAt(m.series, now - 24 * HOUR);
    if (base == null) continue; // need a baseline so the two sums cover one set
    eNow += m.probability * level;
    ePrev += base * level;
    used += 1;
  }
  if (used === 0) return 0;
  return Math.abs(eNow - ePrev) / set.spot;
}

/**
 * Cross-Market Disagreement: do traders agree on the *timing* of directional moves?
 *
 * Build the directional term structure from UP_DOWN markets — each a P(up) at a
 * horizon (time-to-expiry, falling back to its directional window) — then fit
 * P(up) ~ log(horizon) by weighted least squares and take the volume-weighted std
 * of the residuals. A smooth, coherent curve (1D 75 → 3D 65 → 7D 55) has tiny
 * residuals ⇒ low disagreement; a fragmented one (1D 80 / 3D 45 / 7D 60 / 14D 20)
 * has large residuals ⇒ high. Strike markets are excluded, so this is independent
 * of distribution shape and never saturates. Needs ≥3 horizons, else 0.
 */
export function termStructureDisagreement(set: AssetMarketSet, now: number): number {
  const pts: Array<{ x: number; p: number; w: number }> = [];
  for (const m of set.markets) {
    if (m.marketType !== 'UP_DOWN' || m.structure.kind !== 'UP_DOWN') continue;
    const days =
      m.expiresAt != null && m.expiresAt > now ? (m.expiresAt - now) / DAY
      : m.structure.windowHours > 0 ? m.structure.windowHours / 24
      : null;
    if (days == null || days <= 0) continue;
    const pUp = m.structure.direction === 'down' ? 1 - m.probability : m.probability;
    pts.push({ x: Math.log(days), p: pUp, w: Math.max(1e-6, Math.log(Math.max(0, m.volumeUsd) + 1)) });
  }
  if (pts.length < 3) return 0;

  // weighted linear regression  p ~ log(horizon)
  const W = pts.reduce((a, q) => a + q.w, 0);
  const mx = pts.reduce((a, q) => a + q.w * q.x, 0) / W;
  const my = pts.reduce((a, q) => a + q.w * q.p, 0) / W;
  let sxx = 0;
  let sxy = 0;
  for (const q of pts) {
    sxx += q.w * (q.x - mx) ** 2;
    sxy += q.w * (q.x - mx) * (q.p - my);
  }
  const slope = sxx > 1e-9 ? sxy / sxx : 0; // flat fit when horizons don't vary
  const intercept = my - slope * mx;

  const residuals = pts.map((q) => q.p - (intercept + slope * q.x));
  return weightedStd(residuals, pts.map((q) => q.w));
}

export function computeVolatilityFlow(set: AssetMarketSet, now: number): VolatilityFlowResult {
  const empty: VolatilityFlowResult = {
    asset: set.asset,
    score: 0,
    regime: 'VERY_LOW',
    signal: 'STABLE',
    probabilityVelocity: 0,
    probabilityAcceleration: 0,
    repricingDensity: 0,
    crossMarketDisagreement: 0,
    distributionDrift: 0,
    capitalScore: 0,
    nearSpotMarketCount: 0,
    repricingMarketCount: 0,
  };

  const near = set.markets
    .filter((m) => isShortDated(m, now))
    .map((m) => ({ m, w: ntmWeight(strikeOf(m, set.spot), set.spot) }))
    .filter((x) => x.w > 0.05); // drop far-from-spot markets

  if (near.length === 0) return empty;

  const velocities: number[] = [];
  const accels: number[] = [];
  const weights: number[] = []; // proximity × capital — the activity weight
  let densityNum = 0;
  let densityDen = 0;
  let repricing = 0;

  for (const { m, w } of near) {
    const capital = Math.log(Math.max(0, m.volumeUsd) + 1);
    const weight = Math.max(1e-6, w * capital);
    weights.push(weight);

    if (m.series.length >= 3) {
      velocities.push(Math.abs(logitRatePerHour(m.series)));
      const mid = Math.floor(m.series.length / 2);
      accels.push(logitRatePerHour(m.series.slice(mid)) - logitRatePerHour(m.series.slice(0, mid + 1)));
    } else {
      velocities.push(0);
      accels.push(0);
    }

    // Magnitude-weighted repricing breadth over the last 24h.
    const base = valueAt(m.series, now - 24 * HOUR);
    if (base != null) {
      const delta = Math.abs(m.probability - base);
      densityNum += weight * delta;
      densityDen += weight;
      if (delta >= SIG_REPRICE) repricing += 1;
    }
  }

  const velocity = weightedMean(velocities, weights) ?? 0;
  const acceleration = weightedMean(accels, weights) ?? 0;
  const density = densityDen > 0 ? densityNum / densityDen : 0;
  const disagreement = termStructureDisagreement(set, now); // directional term-structure residuals
  const drift = distributionDrift(set, now);
  const totalRecentCapital = near.reduce((a, x) => a + Math.max(0, x.m.liquidityUsd), 0);

  // Each raw component → [0,1].
  const velScore = clamp(velocity / VELOCITY_REF, 0, 1);
  const accelScore = clamp(Math.abs(acceleration) / ACCEL_REF, 0, 1);
  const densityScore = clamp(density / DENSITY_REF, 0, 1);
  const disagreementScore = clamp(disagreement / DISAGREEMENT_REF, 0, 1);
  const driftScore = clamp(drift / DRIFT_REF, 0, 1);
  const capitalScore = clamp(Math.log10(totalRecentCapital + 1) / 7, 0, 1);

  const score = Math.round(
    100 *
      clamp(
        0.3 * velScore +
          0.15 * accelScore +
          0.2 * densityScore +
          0.15 * disagreementScore +
          0.1 * driftScore +
          0.1 * capitalScore,
        0,
        1,
      ),
  );

  // EXPANSION needs the move to be both fast (score) and *directional/fragmented*
  // (drift or disagreement elevated). COMPRESSION needs it slowing with thin breadth.
  const elevated = disagreementScore >= ELEVATED || driftScore >= ELEVATED;
  const signal: VolatilityState =
    score >= 60 && acceleration > 0 && elevated
      ? 'EXPANSION'
      : score < 40 && acceleration < 0 && densityScore < LOW_DENSITY
        ? 'COMPRESSION'
        : 'STABLE';

  return {
    asset: set.asset,
    score,
    regime: REGIME_CUTS.find((c) => score <= c.max)!.regime,
    signal,
    probabilityVelocity: round3(velocity),
    probabilityAcceleration: round3(acceleration),
    repricingDensity: round3(densityScore),
    crossMarketDisagreement: round3(disagreementScore),
    distributionDrift: round3(driftScore),
    capitalScore: round3(capitalScore),
    nearSpotMarketCount: near.length,
    repricingMarketCount: repricing,
  };
}

/** A historical volatility-score reading (epoch ms + 0..100 score). */
export interface VolatilityPoint {
  t: number;
  score: number;
}

export interface VolatilityMomentum {
  change1h: number | null;
  change4h: number | null;
  change24h: number | null;
}

/**
 * Volatility momentum: change in the 0..100 score over fixed lookbacks vs the
 * nearest reading at-or-before each window. `history` must be ascending by `t`.
 */
export function computeVolatilityMomentum(scoreNow: number, tNow: number, history: VolatilityPoint[]): VolatilityMomentum {
  const changeOver = (windowMs: number): number | null => {
    const target = tNow - windowMs;
    let past: VolatilityPoint | null = null;
    for (const h of history) {
      if (h.t <= target) past = h;
      else break;
    }
    return past ? Math.round((scoreNow - past.score) * 10) / 10 : null;
  };
  return {
    change1h: changeOver(HOUR),
    change4h: changeOver(4 * HOUR),
    change24h: changeOver(24 * HOUR),
  };
}
