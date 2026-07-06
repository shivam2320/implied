import { clamp, sigmoid, tanhScale } from './math.js';

/**
 * Conviction Score Engine
 * ───────────────────────
 * Collapses the directional sentiment stack into a single, trader-friendly
 * 0..100 conviction score:
 *
 *     score = 100 · sigmoid( 0.4·sentiment + 0.3·momentum
 *                          + 0.1·acceleration + 0.2·conviction )
 *
 * Note on scaling: raw `momentum`/`acceleration` are per-hour probability slopes
 * (~1e-4), so they would be invisible next to sentiment ∈ [-1,1]. We first squash
 * them into [-1,1] with the same tanh amplifier the sentiment engine uses (×12),
 * so each input contributes on a comparable scale. This is documented in
 * ANALYTICS.md.
 *
 * Pure & deterministic.
 */

export type ConvictionLabel =
  | 'EXTREME_BEARISH'
  | 'BEARISH'
  | 'NEUTRAL'
  | 'BULLISH'
  | 'STRONGLY_BULLISH';

export interface ConvictionInput {
  sentiment: number; // -1..1
  momentum: number; // per-hour prob slope
  acceleration: number; // per-hour^2 proxy
  conviction: number; // 0..1
}

export interface ConvictionResult {
  score: number; // 0..100
  label: ConvictionLabel;
  confidence: number; // 0..1 (the underlying conviction input)
}

const MOMENTUM_AMP = 12; // matches sentiment engine's momentum amplifier

function labelFor(score: number): ConvictionLabel {
  if (score < 20) return 'EXTREME_BEARISH';
  if (score < 40) return 'BEARISH';
  if (score < 60) return 'NEUTRAL';
  if (score < 80) return 'BULLISH';
  return 'STRONGLY_BULLISH';
}

export function computeConvictionScore(input: ConvictionInput): ConvictionResult {
  const nMomentum = tanhScale(input.momentum, MOMENTUM_AMP); // → [-1,1]
  const nAccel = tanhScale(input.acceleration, MOMENTUM_AMP); // → [-1,1]

  const z =
    0.4 * clamp(input.sentiment, -1, 1) +
    0.3 * nMomentum +
    0.1 * nAccel +
    0.2 * clamp(input.conviction, 0, 1);

  const score = Math.round(100 * sigmoid(z));

  return {
    score,
    label: labelFor(score),
    confidence: round3(clamp(input.conviction, 0, 1)),
  };
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
