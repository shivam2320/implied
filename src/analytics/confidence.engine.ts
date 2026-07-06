import { clamp } from './math.js';

/**
 * Confidence Engine
 * ─────────────────
 * Collapses the complexity of the implied distribution into a single 0–100
 * "how much can you trust this read" score, so traders never have to parse a
 * raw confidence interval. Three ingredients:
 *
 *   • Tightness  — narrow 10–90% band relative to the median ⇒ the crowd agrees
 *                  on where price lands. The dominant term.
 *   • Capital    — how much REAL holder capital backs the asset and how strongly
 *                  large money agrees on a side. When holder data is available it
 *                  replaces the old volume-based conviction proxy; otherwise we
 *                  fall back to that conviction so confidence still computes.
 *   • Sample     — more independent price markets ⇒ a more reliable distribution.
 *
 * Replaces the public `confidence_interval`; the raw CI stays an internal
 * primitive on `AssetAnalytics`.
 */

export interface ConfidenceInput {
  ciLow: number | null;
  ciHigh: number | null;
  median: number | null;
  conviction: number; // 0..1 — volume-based fallback when no holder capital
  marketCount: number;
  /**
   * Real holder capital backing the read. When present, supersedes `conviction`:
   *   • aumUsd    — total real AUM across the asset's markets.
   *   • agreement — how strongly large money leans one way, 0..1
   *                 (|2·smartMoneySentiment − 1|).
   */
  capital?: { aumUsd: number; agreement: number } | null;
}

export interface ConfidenceResult {
  score: number; // 0..100
  label: 'VERY_LOW' | 'LOW' | 'MODERATE' | 'HIGH' | 'VERY_HIGH';
}

// A 10–90% band this wide (relative to median) earns zero tightness credit.
// ±40% ⇒ relative width 0.8 is the floor for crypto horizon distributions.
const WIDTH_FLOOR = 0.8;
// Price markets needed for full sample credit.
const SAMPLE_FULL = 12;
// Real AUM (USD) for full capital-scale credit (log10 ⇒ ~$1M reads "backed").
const AUM_FULL_LOG = 6;

/** Real-capital conviction: blends how much money is in with how aligned it is. */
function capitalTerm(capital: { aumUsd: number; agreement: number }): number {
  const scale = clamp(Math.log10(Math.max(0, capital.aumUsd) + 1) / AUM_FULL_LOG, 0, 1);
  const agreement = clamp(capital.agreement, 0, 1);
  return clamp(0.6 * scale + 0.4 * agreement, 0, 1);
}

export function computeConfidenceScore(input: ConfidenceInput): ConfidenceResult {
  const { ciLow, ciHigh, median, conviction, marketCount, capital } = input;

  let tightness = 0;
  if (ciLow != null && ciHigh != null && median != null && median > 0 && ciHigh > ciLow) {
    const relWidth = (ciHigh - ciLow) / median;
    tightness = clamp(1 - relWidth / WIDTH_FLOOR, 0, 1);
  }

  const sample = clamp(marketCount / SAMPLE_FULL, 0, 1);
  // Prefer real capital when we have it; otherwise the volume-based conviction.
  const convTerm = capital && capital.aumUsd > 0 ? capitalTerm(capital) : clamp(conviction, 0, 1);

  const score = clamp(0.45 * tightness + 0.35 * convTerm + 0.2 * sample, 0, 1) * 100;
  return { score: Math.round(score), label: labelFor(score) };
}

function labelFor(score: number): ConfidenceResult['label'] {
  if (score < 20) return 'VERY_LOW';
  if (score < 40) return 'LOW';
  if (score < 60) return 'MODERATE';
  if (score < 80) return 'HIGH';
  return 'VERY_HIGH';
}
