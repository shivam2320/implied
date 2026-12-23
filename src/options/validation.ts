import { z } from 'zod';
import type { OptionsDistributionSnapshot } from '@prisma/client';
import { components, stored, timestamp } from '../lib/distributionValidation.js';
import { AppError } from '../lib/errors.js';
import { MAX_QUOTE_AGE_MS } from './distribution.js';
import { assessSpotReference, spotReferenceSchema } from './referencePrice.js';

const positive = z.number().finite().positive();
const finite = z.number().finite();
export const optionPayload = z.object({
  source: z.enum(['derive', 'deribit', 'delta-india', 'delta-global', 'paradex']), asset: z.enum(['BTC', 'ETH']),
  observed_at: timestamp, expires_at: timestamp, settlement_reference: z.string().min(1), model_version: z.string().min(1),
  measure: z.literal('risk_neutral'), method: z.literal('breeden_litzenberger'),
  spot: positive, forward: positive, discount_factor: positive,
  spot_reference: spotReferenceSchema.nullable().optional().default(null),
  distribution: z.object({ family: z.literal('positive_lognormal_basis'), components }),
  inputs: z.array(z.object({ instrument: z.string().min(1), strike: positive, type: z.enum(['call', 'put']),
    bid: finite.nonnegative(), ask: finite.nonnegative(), observedAt: finite }).refine((q) => q.ask >= q.bid)).min(7).max(20000),
  quality: z.object({
    oldest_quote_at: timestamp, rejected_quotes: finite.int().nonnegative(),
    quote_count: positive.int(), strike_count: positive.int(), rmse_usd: finite.nonnegative(),
    spread_normalized_rmse: finite.nonnegative(), strike_min: positive, strike_max: positive,
    extrapolated_probability: finite.min(0).max(1), forward_source: z.enum(['exchange', 'put_call_parity']),
  }).passthrough().refine((q) => q.strike_max > q.strike_min),
  assumptions: z.array(z.string()),
});

/** One authority for latest surfaces, historical reads and worker output validation. */
export function validateOptionsSnapshot(row: OptionsDistributionSnapshot, asOf: Date) {
  const fit = stored(optionPayload, row.payload, row.id);
  if (fit.asset !== row.asset || fit.source !== row.source || fit.model_version !== row.modelVersion ||
      Date.parse(fit.observed_at) !== row.observedAt.getTime() || Date.parse(fit.expires_at) !== row.expiresAt.getTime() ||
      fit.settlement_reference !== row.settlementReference || row.expiresAt <= row.observedAt ||
      row.observedAt > asOf || (row.recordedAt && row.recordedAt > asOf)) {
    throw new AppError(422, 'INVALID_DISTRIBUTION', 'Stored distribution identity or timestamps are inconsistent.', { distribution_id: row.id });
  }
  const reference = assessSpotReference(fit.spot_reference, row.source, row.asset, row.observedAt.getTime(), asOf.getTime(), MAX_QUOTE_AGE_MS);
  if (reference.flags.includes('invalid_spot_reference')) {
    throw new AppError(422, 'INVALID_DISTRIBUTION', 'Stored reference-price provenance is inconsistent.', { distribution_id: row.id });
  }
  const flags = ['model_dependent_tails', 'probability_uncertainty_unavailable', ...reference.flags];
  if (asOf.getTime() - Math.min(Date.parse(fit.quality.oldest_quote_at), row.observedAt.getTime(),
    ...fit.inputs.map((q) => q.observedAt)) > MAX_QUOTE_AGE_MS) flags.push('stale');
  if (row.expiresAt <= asOf) flags.push('expired');
  if (fit.quality.rejected_quotes > 0) flags.push('quotes_rejected');
  if (fit.quality.spread_normalized_rmse > 1) flags.push('fit_outside_spread');
  if (!row.recordedAt) flags.push('availability_time_unknown');
  if (Date.parse(fit.quality.oldest_quote_at) > row.observedAt.getTime() ||
      fit.inputs.some((q) => q.observedAt > row.observedAt.getTime())) flags.push('future_quote');
  const usable = reference.usable && !flags.includes('future_quote') && fit.quality.strike_count >= 7 &&
    fit.quality.spread_normalized_rmse <= 3 && fit.quality.rmse_usd / fit.forward <= 0.005;
  if (!usable) flags.push('unusable_fit');
  return { fit, quality: { flags: [...new Set(flags)], usable, diagnostics: fit.quality } };
}
