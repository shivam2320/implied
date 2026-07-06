import { pearson } from './math.js';

/**
 * Narrative Correlation Engine
 * ────────────────────────────
 * Turns a tracked narrative into a narrative → asset exposure graph: which
 * assets actually co-move with the narrative's probability, and how strongly.
 * Useful for AI agents and macro traders sizing event exposure.
 *
 *   impactStrength(asset) = | Pearson( ΔnarrativeProb , ΔassetPrice ) |
 *
 * We correlate first differences (changes), so a shared trend doesn't inflate
 * the score. Sign of the correlation gives direction (does the asset rise or fall
 * as the narrative firms up). Pure & deterministic; series are index-aligned and
 * sourced by the service layer.
 */

export interface NarrativeCorrelationLink {
  asset: string;
  correlation: number; // [-1,1]
  impactStrength: number; // |correlation|, 0..1
  sampleSize: number;
}

export interface NarrativeCorrelationResult {
  narrative: string;
  correlatedAssets: NarrativeCorrelationLink[];
}

function diff(xs: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < xs.length; i++) out.push(xs[i]! - xs[i - 1]!);
  return out;
}

export function computeNarrativeCorrelation(
  key: string,
  narrative: number[],
  assets: Record<string, number[]>,
): NarrativeCorrelationResult {
  const nDiff = diff(narrative);

  const correlatedAssets: NarrativeCorrelationLink[] = Object.entries(assets).map(([asset, series]) => {
    const aDiff = diff(series);
    const len = Math.min(nDiff.length, aDiff.length);
    if (len < 3) return { asset, correlation: 0, impactStrength: 0, sampleSize: len };
    // Align on the most recent `len` observations.
    const corr = pearson(nDiff.slice(-len), aDiff.slice(-len));
    return { asset, correlation: round3(corr), impactStrength: round3(Math.abs(corr)), sampleSize: len };
  });

  correlatedAssets.sort((a, b) => b.impactStrength - a.impactStrength);
  return { narrative: key, correlatedAssets };
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
