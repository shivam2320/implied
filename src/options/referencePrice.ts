import { z } from 'zod';
import { timestamp } from '../lib/distributionValidation.js';

const identity = {
  source: z.enum(['deribit', 'delta-india', 'delta-global', 'derive', 'paradex']),
  reference: z.string().min(1),
  field: z.enum(['index_price', 'spot_price', 'I', 'underlying_price']),
  instrument: z.string().min(1).nullable(),
  received_at: timestamp,
};

/** A provider snapshot timestamp is not necessarily the underlying index's last tick. */
export const spotReferenceSchema = z.discriminatedUnion('timestamp_basis', [
  z.object({ ...identity, timestamp_basis: z.literal('provider_snapshot'), observed_at: timestamp }),
  z.object({ ...identity, timestamp_basis: z.literal('receipt_only'), observed_at: z.null() }),
]);
export type SpotReference = z.infer<typeof spotReferenceSchema>;

/** Missing legacy metadata is unknown; supplied metadata must be internally consistent. */
export function assessSpotReference(value: unknown, source: string, asset: string, observedAt: number, asOf: number, maxAgeMs: number) {
  if (value == null) return { reference: null, usable: true, flags: ['spot_reference_unknown', 'spot_freshness_unverified'] };
  const parsed = spotReferenceSchema.safeParse(value);
  if (!parsed.success) return { reference: null, usable: false, flags: ['invalid_spot_reference'] };
  const reference = parsed.data;
  const expectedField: Record<string, SpotReference['field']> = {
    deribit: 'index_price', 'delta-india': 'spot_price', 'delta-global': 'spot_price', derive: 'I', paradex: 'underlying_price',
  };
  if (reference.source !== source || reference.field !== expectedField[source] ||
      (source === 'deribit' && reference.reference !== `${asset.toLowerCase()}_usd`) ||
      (['derive', 'paradex'].includes(source) && (asset !== 'BTC' || reference.reference !== 'BTC-USD')) ||
      (source === 'deribit' ? reference.timestamp_basis !== 'receipt_only' || reference.instrument !== null
        : reference.timestamp_basis !== 'provider_snapshot' || reference.instrument === null)) {
    return { reference, usable: false, flags: ['invalid_spot_reference'] };
  }
  const receivedAt = Date.parse(reference.received_at);
  const providerAt = reference.observed_at === null ? null : Date.parse(reference.observed_at);
  if (!Number.isFinite(receivedAt) || (providerAt !== null && !Number.isFinite(providerAt))) {
    return { reference, usable: false, flags: ['invalid_spot_reference'] };
  }
  if (receivedAt > observedAt || (providerAt !== null && (providerAt > receivedAt || providerAt > observedAt))) {
    return { reference, usable: false, flags: ['future_spot_reference'] };
  }
  const evidenceAt = providerAt ?? receivedAt;
  const flags: string[] = providerAt === null ? ['spot_freshness_unverified'] : [];
  if (asOf - evidenceAt > maxAgeMs) flags.push('stale', 'stale_spot_reference');
  // Historical fits can age, but a reference already stale when fitted was never usable.
  const usable = observedAt - evidenceAt <= maxAgeMs;
  if (!usable && !flags.includes('stale_spot_reference')) flags.push('stale_spot_reference');
  return { reference, usable, flags };
}
