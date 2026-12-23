import { z } from 'zod';
import { components, mixtureParams, timestamp } from './validation.js';
import { spotReferenceSchema } from '../options/referencePrice.js';

const uncertainty = z.object({ probability_interval: z.null(), reason: z.string(), diagnostics: z.unknown().nullable() });
const eventType = z.enum(['terminal', 'mixed_or_unknown']);
const measure = z.enum(['risk_neutral', 'prediction_market_implied']);
const metadata = {
  model_version: z.string(), source: z.string(), observed_at: timestamp, recorded_at: timestamp.nullable(),
  expires_at: timestamp.nullable(), settlement_reference: z.string().nullable(), event_type: eventType, measure,
  spot_reference: spotReferenceSchema.nullable(),
};
export const distributionResponse = z.object({
  schema_version: z.literal('1'), id: z.string(), asset: z.literal('BTC'), ...metadata,
  method: z.string(), spot: z.number().positive(), forward: z.number().positive().nullable(), discount_factor: z.number().positive().nullable(),
  assumptions: z.array(z.string()),
  distribution: z.discriminatedUnion('family', [z.object({ family: z.literal('positive_lognormal_basis'), components }),
    z.object({ family: z.literal('mixture_lognormal'), params: mixtureParams })]),
  inputs: z.unknown().nullable(), quality: z.object({ flags: z.array(z.string()), diagnostics: z.unknown().nullable(), usable: z.boolean() }), uncertainty,
});
export const probabilityResponse = z.object({
  distribution_id: z.string(), ...metadata, threshold: z.number().positive(), operator: z.enum(['gt', 'lte']),
  probability: z.number().min(0).max(1), quality_flags: z.array(z.string()), uncertainty,
});
export const historyResponse = z.object({ schema_version: z.literal('1'), as_of: timestamp, distributions: z.array(distributionResponse),
  next_offset: z.number().int().nullable(), next_cursor: z.string().nullable(), legacy_policy: z.string() });
export const statusResponse = z.object({ schema_version: z.literal('1'), checked_at: timestamp, ready: z.boolean(),
  sources: z.array(z.object({ source: z.string(), status: z.enum(['available', 'disabled', 'unavailable', 'unusable', 'stale', 'unverified', 'invalid']), observed_at: timestamp.nullable(), distribution_id: z.string().nullable(), model_version: z.string().nullable(), expires_at: timestamp.nullable(), flags: z.array(z.string()) })) });
export const comparisonResponse = z.object({ schema_version: z.literal('1'), as_of: timestamp, left: probabilityResponse, right: probabilityResponse,
  probability_difference: z.number().min(-1).max(1), interpretation: z.string() });
const errorResponse = z.object({ error: z.object({ code: z.string(), message: z.string(), details: z.unknown().optional() }) });
export const seriesResponse = z.object({ schema_version: z.literal('1'), as_of: timestamp, source: z.string(),
  series: z.array(z.object({ expires_at: timestamp, model_version: z.string(), latest_observed_at: timestamp, snapshots: z.number().int() })),
  next_offset: z.number().int().nullable() });
export function response(data: z.ZodTypeAny) {
  return { 200: z.object({ data }), 400: errorResponse, 401: errorResponse, 404: errorResponse,
    422: errorResponse, 429: errorResponse, 500: errorResponse, 503: errorResponse };
}
