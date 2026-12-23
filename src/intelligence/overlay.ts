import { z } from 'zod';
import { distributionResponse } from './response.schema.js';
import type { DistributionRecord } from './distributions.js';
import { AppError } from '../lib/errors.js';
import { optionsCdf, optionsSurvival, optionsDistributionSummary, MAX_QUOTE_AGE_MS } from '../options/distribution.js';
import type { DensityComponent } from '../options/types.js';

/** Stable interval evaluation also avoids subtracting CDFs near one. */
export function intervalProbability(low: number, high: number, components: DensityComponent[]) {
  if (!Number.isFinite(low) || !Number.isFinite(high) || low <= 0 || high <= low) throw new Error('Invalid price interval');
  return Math.max(0, Math.min(1, optionsCdf(low, components) > 0.5
    ? optionsSurvival(low, components) - optionsSurvival(high, components)
    : optionsCdf(high, components) - optionsCdf(low, components)));
}

const point = z.object({ price: z.number().positive(), density: z.number().nonnegative(), cumulative: z.number().min(0).max(1) });
export const overlayResponse = z.object({
  contract_version: z.literal('1'), as_of: z.string().datetime(), valid_until: z.string().datetime(),
  asset: z.literal('BTC'), source: z.literal('deribit'), price_unit: z.literal('USD/BTC'),
  density_unit: z.literal('1/(USD/BTC)'), measure: z.literal('risk_neutral'),
  availability: z.enum(['available', 'stale', 'expired', 'unusable']),
  snapshot: distributionResponse.omit({ inputs: true, distribution: true }),
  plot: z.object({
    family: z.literal('positive_lognormal_basis'),
    components: z.array(z.object({ mu: z.number(), sigma: z.number().positive(), weight: z.number().nonnegative() })),
    points: z.array(point),
    quantiles: z.object({ p05: z.number().positive(), p25: z.number().positive(), median: z.number().positive(), p75: z.number().positive(), p95: z.number().positive() }),
    domain: z.object({ low: z.number().positive(), high: z.number().positive(), probability: z.number().min(0).max(1),
      lower_tail: z.number().min(0).max(1), upper_tail: z.number().min(0).max(1) }),
  }).nullable(),
});
export type OverlayContract = z.infer<typeof overlayResponse>;

export function buildOverlay(record: DistributionRecord, asOf: string): OverlayContract {
  if (record.source !== 'deribit' || record.asset !== 'BTC' || record.measure !== 'risk_neutral' ||
      record.distribution.family !== 'positive_lognormal_basis') {
    throw new AppError(422, 'UNSUPPORTED_OVERLAY', 'The reference overlay requires a BTC Deribit options snapshot.');
  }
  const snapshot = overlayResponse.shape.snapshot.parse(record);
  const inputTimes = z.array(z.object({ observedAt: z.number().finite() })).parse(record.inputs).map((quote) => quote.observedAt);
  const diagnostics = z.object({ oldest_quote_at: z.string().datetime() }).parse(record.quality.diagnostics);
  const reference = record.spot_reference;
  const oldest = Math.min(Date.parse(record.observed_at), Date.parse(diagnostics.oldest_quote_at), ...inputTimes,
    reference ? Date.parse(reference.observed_at ?? reference.received_at) : Infinity);
  const validUntil = new Date(Math.min(oldest + MAX_QUOTE_AGE_MS, Date.parse(record.expires_at!))).toISOString();
  const usable = record.quality.usable && record.recorded_at !== null;
  const availability = !usable ? 'unusable' : record.quality.flags.includes('expired') ? 'expired' :
    record.quality.flags.includes('stale') ? 'stale' : 'available';
  let plot: OverlayContract['plot'] = null;
  if (usable) {
    const summary = optionsDistributionSummary(record.distribution.components, record.spot);
    const low = summary.points[0]!.price, high = summary.points.at(-1)!.price;
    plot = { family: 'positive_lognormal_basis', components: summary.components, points: summary.points,
      quantiles: { p05: summary.p05, p25: summary.p25, median: summary.median, p75: summary.p75, p95: summary.p95 },
      domain: { low, high, probability: intervalProbability(low, high, summary.components),
        lower_tail: optionsCdf(low, summary.components), upper_tail: optionsSurvival(high, summary.components) } };
  }
  // No non-finite plotting values may cross the versioned boundary.
  const parsed = overlayResponse.safeParse({ contract_version: '1', as_of: asOf, valid_until: validUntil, asset: 'BTC', source: 'deribit',
    price_unit: 'USD/BTC', density_unit: '1/(USD/BTC)', measure: 'risk_neutral', availability, snapshot, plot });
  if (!parsed.success) throw new AppError(422, 'INVALID_OVERLAY', 'The snapshot cannot produce a valid overlay.');
  return parsed.data;
}
