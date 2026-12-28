import { z } from 'zod';
import { probability } from './distributions.js';
import { quantile } from '../options/distribution.js';
import { IMPLIED_RANGE_BANDS } from '../options/ranges.js';
import { assembleResearch } from './research.js';
import { researchInput, researchComparison, type ResearchComparison, type ResearchReading } from './research.schema.js';
import { OPTIONS_SOURCES } from '../options/types.js';

export const overviewInput = researchInput.omit({ threshold: true, operator: true }).extend({ source: z.enum(OPTIONS_SOURCES) });
const chance = z.number().finite().min(0).max(1).nullable();
const band = z.object({
  mass: z.number(), low: z.number().finite().positive(), high: z.number().finite().positive(),
  extrapolated: z.boolean(),
});
export const overviewResponse = z.object({
  schema_version: z.literal('1'),
  comparison: researchComparison,
  alternative: z.object({ reference_cutoff: z.string().datetime(), elapsed_hours: z.number().positive() }).nullable().default(null),
  grid: z.object({
    policy: z.literal('reference_spot_offsets_20_10_percent_v1'),
    anchor_spot: z.number().positive().nullable(), anchor_cutoff: z.string().datetime().nullable(),
    reference_available: z.boolean(),
  }),
  ranges: z.object({ reference: z.array(band), current: z.array(band) }),
  outcomes: z.array(z.object({
    threshold: z.number().positive(), operator: z.enum(['lte', 'gt']),
    reference_probability: chance, current_probability: chance,
    change_pp: z.number().finite().nullable(),
    reference_flags: z.array(z.string()), current_flags: z.array(z.string()),
  })),
  brief: z.object({ headline: z.string(), statements: z.array(z.string()) }),
});
export type MarketOverview = z.infer<typeof overviewResponse>;

function atOutcome(reading: ResearchReading, threshold: number, operator: 'lte' | 'gt'): ResearchReading {
  if (reading.status !== 'eligible' || !reading.evidence) return reading;
  const result = probability(reading.evidence, threshold, operator);
  return { ...reading, probability: result.probability, quality_flags: result.quality_flags };
}

function ranges(reading: ResearchReading): MarketOverview['ranges']['current'] {
  if (reading.status !== 'eligible' || reading.evidence?.distribution.family !== 'positive_lognormal_basis') return [];
  const record = reading.evidence;
  const components = reading.evidence.distribution.components;
  return IMPLIED_RANGE_BANDS.map(({ mass }) => {
    const low = quantile((1 - mass) / 2, components), high = quantile((1 + mass) / 2, components);
    return { mass, low, high, extrapolated: [low, high].some(price =>
      probability(record, price, 'lte').quality_flags.includes('threshold_extrapolated')) };
  });
}

const usd = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;

/** Derive every output from the same already-validated pair, with no additional history reads. */
export function buildMarketOverview(base: ResearchComparison): MarketOverview {
  const anchor = base.reference.status === 'eligible' ? base.reference : base.current.status === 'eligible' ? base.current : null;
  const spot = anchor?.context?.spot_usd ?? null;
  // Anchor the monitored levels once, then hold their dollar values fixed at both cutoffs.
  // Current-only fallback supplies useful ranges/levels, never a fabricated historical change.
  const levels = spot === null ? [] : [-0.2, -0.1, 0.1, 0.2].map(offset => ({
    threshold: Math.max(0.01, Math.round(spot * (1 + offset) * 100) / 100),
    operator: offset < 0 ? 'lte' as const : 'gt' as const,
  }));
  const comparisons = levels.map(level => assembleResearch({ ...base.request, ...level },
    atOutcome(base.reference, level.threshold, level.operator), atOutcome(base.current, level.threshold, level.operator)));
  const outcomes = comparisons.map(c => ({
    threshold: c.request.threshold, operator: c.request.operator,
    reference_probability: c.reference.probability, current_probability: c.current.probability,
    change_pp: c.change_pp, reference_flags: c.reference.quality_flags, current_flags: c.current.quality_flags,
  })).sort((a, b) => Math.abs(b.change_pp ?? 0) - Math.abs(a.change_pp ?? 0) || a.threshold - b.threshold);
  const movers = outcomes.filter(row => row.change_pp !== null && Math.abs(row.change_pp) >= 0.005);
  const first = movers[0];
  const headline = first
    ? `${first.operator === 'lte' ? 'Downside' : 'Upside'} probability ${first.change_pp! > 0 ? 'rose' : 'fell'} at ${usd(first.threshold)}.`
    : base.status === 'eligible' ? 'Tracked probabilities were little changed.' : 'A matched probability change is unavailable.';
  const statements = movers.slice(0, 2).map(row =>
    `BTC ${row.operator === 'lte' ? 'at or below' : 'above'} ${usd(row.threshold)}: ${(row.reference_probability! * 100).toFixed(2)}% → ${(row.current_probability! * 100).toFixed(2)}% (${row.change_pp! >= 0 ? '+' : ''}${row.change_pp!.toFixed(2)} pp).`);
  if (!statements.length) statements.push(base.status === 'eligible'
    ? 'All four monitored outcomes changed by less than 0.005 percentage points.'
    : 'Both cutoffs require eligible observations for the same settlement and model. Missing history is not a zero change.');
  return overviewResponse.parse({
    schema_version: '1', comparison: comparisons[0] ?? base,
    grid: { policy: 'reference_spot_offsets_20_10_percent_v1', anchor_spot: spot,
      anchor_cutoff: anchor?.cutoff ?? null, reference_available: base.reference.status === 'eligible' },
    ranges: { reference: ranges(base.reference), current: ranges(base.current) },
    outcomes, brief: { headline, statements },
  });
}
