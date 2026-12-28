import { z } from 'zod';
import { distributionResponse } from './response.schema.js';
import { OPTIONS_SOURCES } from '../options/types.js';

const time = z.string().datetime({ offset: true });
const finite = z.number().finite();
export const researchInput = z.object({
  source: z.enum([...OPTIONS_SOURCES, 'polymarket']),
  expires_at: time,
  settlement_reference: z.string().trim().min(1).max(200),
  model_version: z.string().trim().min(1).max(100),
  threshold: finite.positive(),
  operator: z.enum(['gt', 'lte']),
  reference_cutoff: time,
  current_cutoff: time,
}).strict();
export type ResearchInput = z.infer<typeof researchInput>;

export const collectionEvidence = z.object({
  id: z.string(), status: z.string(), reason: z.string().nullable(),
  observed_at: time.nullable(), recorded_at: time,
});
const identity = z.object({
  id: z.string(), source: z.string(), asset: z.string(), expires_at: time,
  model_version: z.string(), settlement_reference: z.string(),
  observed_at: time, recorded_at: time.nullable(),
});
export const researchReading = z.object({
  cutoff: time,
  status: z.enum(['eligible', 'unavailable']),
  reasons: z.array(z.string()),
  snapshot: identity.nullable(),
  evidence: distributionResponse.nullable(),
  collection: collectionEvidence.nullable(),
  probability: finite.min(0).max(1).nullable(),
  quality_flags: z.array(z.string()),
  context: z.object({
    spot_usd: finite.positive(), forward_usd: finite.positive().nullable(),
    atm_iv: finite.nullable(), put25_iv: finite.nullable(), call25_iv: finite.nullable(),
    put_minus_call_iv_vp: finite.nullable(), reasons: z.array(z.string()),
  }).nullable(),
});
export type ResearchReading = z.infer<typeof researchReading>;

export const researchComparison = z.object({
  schema_version: z.literal('1'),
  evaluator_version: z.literal('btc-research-v1'),
  policy: z.object({
    version: z.literal('btc-reporting-v1'), max_age_ms: z.literal(180000),
    selection: z.literal('latest_observed_then_id_available_by_cutoff_no_fallback'),
    reference_price: z.literal('provenance_required_receipt_only_allowed_with_warning'),
    rounding: z.literal('percent_and_percentage_points_2dp_from_unrounded_values'),
    volatility_method: z.literal('quote-mid-black76-forward-delta-v1'),
  }),
  request: researchInput,
  status: z.enum(['eligible', 'unavailable']),
  reasons: z.array(z.string()),
  reference: researchReading,
  current: researchReading,
  change_pp: finite.min(-100).max(100).nullable(),
  context_changes: z.object({
    spot_usd: finite.nullable(), spot_percent: finite.nullable(),
    atm_iv_vp: finite.nullable(), put_minus_call_iv_vp: finite.nullable(),
  }),
  display: z.object({
    reference_percent: z.string().nullable(), current_percent: z.string().nullable(),
    change_pp: z.string().nullable(),
  }),
  note: z.string(),
  limitations: z.array(z.string()),
});
export type ResearchComparison = z.infer<typeof researchComparison>;
export const researchFinding = z.object({
  id: z.string().uuid(), created_at: time, comparison: researchComparison,
});
export type ResearchFinding = z.infer<typeof researchFinding>;
