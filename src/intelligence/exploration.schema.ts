import { z } from 'zod';
import { researchInput, researchReading, researchComparison } from './research.schema.js';
import { OPTIONS_SOURCES } from '../options/types.js';

const time = z.string().datetime({ offset: true });
export const explorationInput = researchInput.omit({ reference_cutoff: true, current_cutoff: true })
  .extend({ as_of: time }).strict();
export const optionsExplorationInput = explorationInput.extend({ source: z.enum(OPTIONS_SOURCES) });
export const historyInput = explorationInput.extend({
  from: time, interval_minutes: z.union([z.literal(15), z.literal(60), z.literal(360), z.literal(1440)]).default(360),
}).strict();
export const point = z.object({
  cutoff: time, snapshot_id: z.string().nullable(), observed_at: time.nullable(), recorded_at: time.nullable(),
  probability: z.number().min(0).max(1).nullable(), flags: z.array(z.string()), reasons: z.array(z.string()),
});
export const historyResponse = z.object({
  schema_version: z.literal('1'), reporting_policy: researchComparison.shape.policy,
  request: historyInput, points: z.array(point), eligible_points: z.number().int(),
  policy: z.literal('fixed_cutoff_grid_no_interpolation_v1'),
});
export const crossResponse = z.object({
  schema_version: z.literal('1'), reporting_policy: researchComparison.shape.policy,
  request: explorationInput, anchor: researchReading, truncated: z.boolean(),
  venues: z.array(z.object({
    source: z.string(), expires_at: time.nullable(), settlement_reference: z.string().nullable(),
    model_version: z.string().nullable(), status: z.enum(['compatible', 'unavailable', 'incompatible']),
    reasons: z.array(z.string()), reading: researchReading.nullable(), difference_pp: z.number().nullable(),
  })),
});
export const percentileInput = optionsExplorationInput.extend({ lookback_days: z.union([z.literal(30), z.literal(90)]).default(30) }).strict();
const rank = z.object({
  current: z.number().nullable(), percentile: z.number().nullable(), samples: z.number().int(),
  reason: z.string().nullable(),
});
export const percentileResponse = z.object({
  schema_version: z.literal('1'), reporting_policy: researchComparison.shape.policy,
  request: percentileInput, target_tenor_days: z.number(), tolerance_days: z.number(),
  minimum_samples: z.literal(20), sampling: z.literal('one_cutoff_per_day_nearest_tenor_v1'),
  atm_iv: rank, skew_vp: rank,
  history: z.array(z.object({
    cutoff: time, expires_at: time.nullable(), snapshot_id: z.string().nullable(),
    observed_at: time.nullable(), recorded_at: time.nullable(),
    tenor_days: z.number().nullable(), atm_iv: z.number().nullable(), skew_vp: z.number().nullable(),
    reasons: z.array(z.string()),
  })),
});
export const eventInput = explorationInput.extend({
  event_at: time, event_name: z.string().trim().min(1).max(120),
  event_url: z.string().url().refine(value => /^https?:\/\//.test(value), 'Use an HTTP(S) source URL.').optional(),
}).strict();
export const eventResponse = z.object({
  schema_version: z.literal('1'), reporting_policy: researchComparison.shape.policy,
  request: eventInput, attribution: z.literal('user_supplied_timestamp_not_verified_causation'),
  baseline_cutoff: time,
  windows: z.array(z.object({
    minutes_after: z.number(), cutoff: time, status: z.enum(['eligible', 'unavailable', 'pending']),
    comparison: researchComparison.nullable(),
  })),
  note: z.string(),
});
export type ExplorationInput = z.infer<typeof explorationInput>;
export type ProbabilityHistory = z.infer<typeof historyResponse>;
export type CrossVenue = z.infer<typeof crossResponse>;
export type Percentiles = z.infer<typeof percentileResponse>;
export type EventStudy = z.infer<typeof eventResponse>;
