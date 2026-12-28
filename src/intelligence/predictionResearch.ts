import type { ImpliedDistributionSnapshot } from '@prisma/client';
import { AppError } from '../lib/errors.js';
import { fromPredictionMarket, probability } from './distributions.js';
import { predictionIdentity } from './predictionIdentity.js';
import type { ResearchInput, ResearchReading } from './research.schema.js';

export function predictionResearchRead(input: ResearchInput, cutoff: string, row: ImpliedDistributionSnapshot | null): ResearchReading {
  const identity = row ? predictionIdentity(row.fitDiagnostics, row.expiresAt) : null;
  const reading: ResearchReading = { cutoff, status: 'unavailable', reasons: [], snapshot: row?.expiresAt ? {
    id: row.id, source: 'polymarket', asset: row.asset, expires_at: row.expiresAt.toISOString(),
    model_version: row.modelVersion, settlement_reference: identity ?? 'unknown',
    observed_at: row.observedAt.toISOString(), recorded_at: row.recordedAt?.toISOString() ?? null,
  } : null, evidence: null, collection: null, probability: null, quality_flags: [], context: null };
  const at = Date.parse(cutoff);
  if (Date.parse(input.expires_at) <= at) reading.reasons.push('expired_at_cutoff');
  if (!row) { reading.reasons.push('no_snapshot_available_by_cutoff'); return reading; }
  if (!identity) reading.reasons.push('contract_identity_unknown');
  if (input.source !== 'polymarket' || row.asset !== 'BTC' || row.modelVersion !== input.model_version ||
      row.expiresAt?.getTime() !== Date.parse(input.expires_at) || identity !== input.settlement_reference)
    reading.reasons.push('snapshot_identity_mismatch');
  try {
    const record = fromPredictionMarket(row, new Date(cutoff));
    // This identity supports same-source fixed-contract research only. The
    // underlying record deliberately retains settlement_definition_unknown.
    record.settlement_reference = identity;
    reading.evidence = { ...record, spot_reference: null };
    reading.quality_flags = record.quality.flags;
    const blocking = ['stale', 'expired', 'future_quote', 'quote_freshness_unverified', 'availability_time_unknown',
      'unusable_fit', 'nonterminal_or_unknown_inputs'];
    reading.reasons.push(...record.quality.flags.filter(f => blocking.includes(f)));
    const spot = (row.fitDiagnostics as { spotProvenance?: { source?: string; observed_at?: string; price?: number } } | null)?.spotProvenance;
    const spotAt = Date.parse(spot?.observed_at ?? '');
    if (!spot?.source || !Number.isFinite(spotAt) || spot?.price !== row.spot) reading.reasons.push('spot_reference_unknown');
    else if (spotAt > row.observedAt.getTime()) reading.reasons.push('future_spot_reference');
    else if (at - spotAt > 180000) reading.reasons.push('stale_spot_reference');
    if (!record.quality.usable && !reading.reasons.includes('unusable_fit')) reading.reasons.push('unusable_fit');
    if (reading.reasons.length) return reading;
    const result = probability(record, input.threshold, input.operator);
    reading.status = 'eligible'; reading.probability = result.probability; reading.quality_flags = result.quality_flags;
    reading.context = { spot_usd: record.spot, forward_usd: null, atm_iv: null, put25_iv: null, call25_iv: null,
      put_minus_call_iv_vp: null, reasons: ['options_volatility_not_applicable'] };
    return reading;
  } catch (error) {
    if (!(error instanceof AppError && error.statusCode === 422)) throw error;
    reading.reasons.push('invalid_snapshot'); return reading;
  }
}
