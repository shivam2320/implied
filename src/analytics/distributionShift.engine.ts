import { clamp } from './math.js';

/**
 * Distribution Shift Engine
 * ─────────────────────────
 * Measures how the crowd's central price estimate (the median) is moving over
 * time by comparing today's median to ~24h ago. This catches regime changes
 * earlier than spot — the crowd often re-prices the future before the tape does.
 *
 *   shiftAmount = medianNow − medianPast
 *   shiftPct    = shiftAmount / medianPast × 100
 *   velocity    = shiftPct per day (time-normalized)
 *   acceleration= velocity − priorVelocity   (change in the rate of shift)
 *
 * Pure & deterministic. Historical values are supplied by the service from the
 * ExpectedPriceSnapshot table (engines never touch the DB).
 */

export type DistributionShiftSignal = 'BULLISH_SHIFT' | 'BEARISH_SHIFT' | 'NEUTRAL';

// A shift of ≥ this many percent over the window is treated as a directional move.
const SHIFT_THRESHOLD_PCT = 1.5;

export interface DistributionShiftInput {
  medianNow: number | null;
  tNow: number; // epoch ms
  medianPast: number | null;
  tPast: number | null; // epoch ms of the past sample
  priorVelocity?: number | null; // previously computed velocity, for acceleration
}

export interface DistributionShiftResult {
  medianNow: number | null;
  median24hAgo: number | null;
  shiftAmount: number | null;
  shiftPct: number | null;
  velocity: number | null; // % per day
  acceleration: number | null;
  signal: DistributionShiftSignal;
  confidence: number; // 0..1
}

export function computeDistributionShift(input: DistributionShiftInput): DistributionShiftResult {
  const { medianNow, medianPast, tNow, tPast } = input;

  if (medianNow == null || medianPast == null || medianPast <= 0 || tPast == null) {
    return {
      medianNow,
      median24hAgo: medianPast,
      shiftAmount: null,
      shiftPct: null,
      velocity: null,
      acceleration: null,
      signal: 'NEUTRAL',
      confidence: 0,
    };
  }

  const shiftAmount = medianNow - medianPast;
  const shiftPct = (shiftAmount / medianPast) * 100;

  const hoursElapsed = Math.max(0.5, (tNow - tPast) / 3_600_000);
  const velocity = shiftPct / (hoursElapsed / 24); // % per day
  const acceleration =
    input.priorVelocity != null && Number.isFinite(input.priorVelocity)
      ? velocity - input.priorVelocity
      : 0;

  const signal: DistributionShiftSignal =
    shiftPct >= SHIFT_THRESHOLD_PCT
      ? 'BULLISH_SHIFT'
      : shiftPct <= -SHIFT_THRESHOLD_PCT
        ? 'BEARISH_SHIFT'
        : 'NEUTRAL';

  // More confident when the move is larger relative to the threshold.
  const confidence = round3(clamp(Math.abs(shiftPct) / (SHIFT_THRESHOLD_PCT * 3), 0, 1));

  return {
    medianNow: roundPrice(medianNow),
    median24hAgo: roundPrice(medianPast),
    shiftAmount: roundPrice(shiftAmount),
    shiftPct: round3(shiftPct),
    velocity: round3(velocity),
    acceleration: round3(acceleration),
    signal,
    confidence,
  };
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
function roundPrice(x: number): number {
  const a = Math.abs(x);
  if (a >= 1000) return Math.round(x);
  if (a >= 1) return Math.round(x * 100) / 100;
  return Math.round(x * 1_000_000) / 1_000_000;
}
