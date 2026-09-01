import type { SentimentCoreConfig } from './config.js';
import { defaultSentimentCoreConfig } from './config.js';
import { fitBucket, isFitUsable, mixtureCdf, mixtureQuantile, mixtureSurvival } from './distribution.js';
import type { BucketFit, EstimatorUncertainty, MarketConstraint } from './types.js';

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 16777619); }
  return h >>> 0;
}

function rng(seed: number): () => number {
  return () => {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

function interval(values: number[]): { low: number; high: number } {
  const sorted = [...values].sort((a, b) => a - b);
  const pick = (q: number) => sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))]!;
  return { low: pick(0.1), high: pick(0.9) };
}

/** Constraint-set uncertainty, distinct from the outcome distribution itself. */
export function bootstrapFitUncertainty(args: {
  spot: number; constraints: MarketConstraint[]; sigmaRef: number; fit: BucketFit; cfg?: SentimentCoreConfig;
}): EstimatorUncertainty | null {
  const cfg = args.cfg ?? defaultSentimentCoreConfig;
  const random = rng(hash(args.constraints.map((c) => c.marketId).sort().join('|') + `:${args.fit.expiryMs}`));
  const rows: Array<{ median: number; p05: number; p95: number; above: number; down10: number; up10: number }> = [];
  for (let i = 0; i < cfg.fit.bootstrapSamples; i++) {
    const perturbed = args.constraints.map((constraint) => ({ ...constraint, weight: constraint.weight * -Math.log(Math.max(1e-12, random())) }));
    const candidate = fitBucket({ spot: args.spot, constraints: perturbed, sigmaRef: args.sigmaRef, warmStart: args.fit.params, cfg });
    if (!isFitUsable(candidate)) continue;
    rows.push({
      median: candidate.medianF, p05: mixtureQuantile(0.05, candidate.params, args.spot), p95: mixtureQuantile(0.95, candidate.params, args.spot),
      above: mixtureSurvival(args.spot, candidate.params), down10: mixtureCdf(args.spot * 0.9, candidate.params), up10: mixtureSurvival(args.spot * 1.1, candidate.params),
    });
  }
  if (rows.length < cfg.fit.bootstrapMinSuccessful) return null;
  return {
    method: 'bayesian_constraint_bootstrap', attempts: cfg.fit.bootstrapSamples, successful: rows.length,
    median: interval(rows.map((row) => row.median)), p05: interval(rows.map((row) => row.p05)), p95: interval(rows.map((row) => row.p95)),
    probability_above_spot: interval(rows.map((row) => row.above)), probability_down_10pct: interval(rows.map((row) => row.down10)), probability_up_10pct: interval(rows.map((row) => row.up10)),
  };
}
