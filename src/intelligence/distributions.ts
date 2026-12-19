import { terminalEligibility } from '../analytics/sentimentCore/terminalEligibility.js';
import type { ImpliedDistributionSnapshot, OptionsDistributionSnapshot } from '@prisma/client';
import { optionsCdf, optionsSurvival, MAX_QUOTE_AGE_MS } from '../options/distribution.js';
import { mixtureCdf, mixtureSurvival } from '../analytics/sentimentCore/distribution.js';
import type { MixtureParams } from '../analytics/sentimentCore/types.js';
import type { OptionsDistribution } from '../options/types.js';
import { AppError } from '../lib/errors.js';
import { mixtureParams, optionPayload, predictionDiagnostics, stored } from './validation.js';

export interface DistributionRecord {
  schema_version: '1';
  id: string;
  asset: 'BTC';
  source: string;
  model_version: string;
  observed_at: string;
  recorded_at: string | null;
  expires_at: string | null;
  settlement_reference: string | null;
  event_type: 'terminal' | 'mixed_or_unknown';
  measure: 'risk_neutral' | 'prediction_market_implied';
  method: string;
  spot: number;
  forward: number | null;
  discount_factor: number | null;
  assumptions: string[];
  distribution: { family: 'positive_lognormal_basis'; components: OptionsDistribution['distribution']['components'] } |
    { family: 'mixture_lognormal'; params: MixtureParams };
  inputs: unknown;
  quality: { flags: string[]; diagnostics: unknown; usable: boolean };
  uncertainty: { probability_interval: null; reason: string; diagnostics: unknown };
}

function base(row: { id: string; modelVersion: string; observedAt: Date; recordedAt: Date | null; expiresAt: Date | null }) {
  return { schema_version: '1' as const, id: row.id, asset: 'BTC' as const, model_version: row.modelVersion,
    observed_at: row.observedAt.toISOString(), recorded_at: row.recordedAt?.toISOString() ?? null,
    expires_at: row.expiresAt?.toISOString() ?? null };
}

export function fromOptions(row: OptionsDistributionSnapshot, asOf: Date): DistributionRecord {
  const fit = stored(optionPayload, row.payload, row.id);
  if (row.asset !== 'BTC' || fit.source !== row.source || fit.model_version !== row.modelVersion ||
      Date.parse(fit.observed_at) !== row.observedAt.getTime() || Date.parse(fit.expires_at) !== row.expiresAt.getTime() ||
      fit.settlement_reference !== row.settlementReference || row.expiresAt <= row.observedAt ||
      row.observedAt > asOf || (row.recordedAt && row.recordedAt > asOf))
    throw new AppError(422, 'INVALID_DISTRIBUTION', 'Stored distribution identity or timestamps are inconsistent.', { distribution_id: row.id });
  const flags = ['model_dependent_tails', 'probability_uncertainty_unavailable'];
  if (asOf.getTime() - Math.min(Date.parse(fit.quality.oldest_quote_at), row.observedAt.getTime(), ...fit.inputs.map((q) => q.observedAt)) > MAX_QUOTE_AGE_MS) flags.push('stale');
  if (row.expiresAt <= asOf) flags.push('expired');
  if (fit.quality.rejected_quotes > 0) flags.push('quotes_rejected');
  if (fit.quality.spread_normalized_rmse > 1) flags.push('fit_outside_spread');
  if (!row.recordedAt) flags.push('availability_time_unknown');
  if (Date.parse(fit.quality.oldest_quote_at) > row.observedAt.getTime() || fit.inputs.some((q) => q.observedAt > row.observedAt.getTime())) flags.push('future_quote');
  const usable = !flags.includes('future_quote') && fit.quality.strike_count >= 7 && fit.quality.spread_normalized_rmse <= 3 && fit.quality.rmse_usd / fit.forward <= 0.005;
  if (!usable) flags.push('unusable_fit');
  return { ...base(row), source: row.source, settlement_reference: row.settlementReference,
    event_type: 'terminal', measure: 'risk_neutral',
    method: fit.method, spot: fit.spot, forward: fit.forward, discount_factor: fit.discount_factor,
    assumptions: fit.assumptions,
    distribution: { family: 'positive_lognormal_basis', components: fit.distribution.components },
    inputs: fit.inputs, quality: { flags, diagnostics: fit.quality, usable },
    uncertainty: { probability_interval: null, reason: 'No calibrated threshold-probability interval is stored.', diagnostics: null } };
}

export function fromPredictionMarket(row: ImpliedDistributionSnapshot, asOf: Date): DistributionRecord {
  const params = stored(mixtureParams, row.params, row.id);
  if (row.asset !== 'BTC' || !(row.spot > 0 && Number.isFinite(row.spot)) || row.observedAt > asOf ||
      (row.recordedAt && row.recordedAt > asOf) || (row.expiresAt && row.expiresAt <= row.observedAt))
    throw new AppError(422, 'INVALID_DISTRIBUTION', 'Stored distribution identity or timestamps are inconsistent.', { distribution_id: row.id });
  const d = row.fitDiagnostics == null ? null : stored(predictionDiagnostics, row.fitDiagnostics, row.id);
  const kinds = d?.constraintKinds;
  const terminal = !!kinds && Object.entries(kinds).some(([, n]) => n > 0) &&
    Object.entries(kinds).every(([kind, n]) => n === 0 || ['ABOVE', 'RANGE', 'UP_DOWN'].includes(kind));
  const identified = (d?.identification as { status?: string } | undefined)?.status === 'identified';
  const gate = (d?.qualityGate as { status?: string } | undefined)?.status;
  const flags = ['settlement_definition_unknown', 'probability_uncertainty_unavailable'];
  const inputs = d?.inputProvenance?.constraints;
  const inputCount = kinds && Object.values(kinds).reduce((sum, n) => sum + n, 0);
  const provenanceMatches = !!inputs?.length && inputs.length === inputCount &&
    Object.entries(kinds ?? {}).every(([kind, count]) => inputs.filter((input) => input.kind === kind).length === count);
  const quoteTimes = inputs?.map((input) => input.quote_observed_at == null ? NaN : Date.parse(input.quote_observed_at));
  if (!provenanceMatches || !quoteTimes?.every(Number.isFinite)) flags.push('quote_freshness_unverified');
  else if (quoteTimes.some((time) => time > row.observedAt.getTime())) flags.push('future_quote');
  else if (asOf.getTime() - Math.min(...quoteTimes) > MAX_QUOTE_AGE_MS) flags.push('stale');
  if (!terminal || (inputs && inputs.some((input) => !['ABOVE', 'RANGE', 'UP_DOWN'].includes(input.kind)))) flags.push('nonterminal_or_unknown_inputs');
  if (!identified || !['passed', 'warning'].includes(gate ?? '')) flags.push('unusable_fit');
  if (gate === 'warning') flags.push('fit_quality_warning');
  if (!row.recordedAt) flags.push('availability_time_unknown');
  if (asOf.getTime() - row.observedAt.getTime() > MAX_QUOTE_AGE_MS) flags.push('stale');
  if (row.expiresAt && row.expiresAt <= asOf) flags.push('expired');
  return { ...base(row), source: 'polymarket', settlement_reference: null,
    event_type: terminal ? 'terminal' : 'mixed_or_unknown', measure: 'prediction_market_implied',
    method: 'stored_ladder_fit', spot: row.spot, forward: null, discount_factor: null,
    assumptions: ['Fitted prediction-market-implied measure, not a physical probability.',
      'No verified complete settlement identity is stored; cross-source comparison is unavailable.',
      'Probabilities describe the stored fitted curve, including its model assumptions and adjustments.'],
    distribution: { family: 'mixture_lognormal', params },
    inputs: d?.inputProvenance ?? null,
    quality: { flags: [...new Set(flags)], diagnostics: d, usable: terminalEligibility(d).usable && terminal && identified && ['passed', 'warning'].includes(gate ?? '') && row.expiresAt != null && !flags.includes('future_quote') && !flags.includes('nonterminal_or_unknown_inputs') },
    uncertainty: { probability_interval: null, reason: 'Stored estimator diagnostics are not a calibrated threshold-probability interval.', diagnostics: d?.estimatorUncertainty ?? null } };
}

export function probability(record: DistributionRecord, threshold: number, operator: 'gt' | 'lte') {
  if (!Number.isFinite(threshold) || threshold <= 0) throw new AppError(400, 'INVALID_THRESHOLD', 'Threshold must be finite and positive.');
  if (!record.quality.usable || record.event_type !== 'terminal') throw new AppError(422, 'UNUSABLE_DISTRIBUTION', 'A usable terminal distribution is required.');
  const dist = record.distribution;
  const below = dist.family === 'positive_lognormal_basis' ? optionsCdf(threshold, dist.components) : mixtureCdf(threshold, dist.params);
  const above = dist.family === 'mixture_lognormal' ? mixtureSurvival(threshold, dist.params) : optionsSurvival(threshold, dist.components);
  const value = operator === 'gt' ? above : below;
  if (!Number.isFinite(value) || value < -1e-10 || value > 1 + 1e-10) throw new AppError(422, 'INVALID_DISTRIBUTION', 'Stored distribution does not yield a valid probability.');
  const diagnostics = record.quality.diagnostics as { strike_min?: number; strike_max?: number } | null;
  const flags = [...record.quality.flags];
  if (diagnostics?.strike_min != null && diagnostics.strike_max != null && (threshold < diagnostics.strike_min || threshold > diagnostics.strike_max)) flags.push('threshold_extrapolated');
  return { distribution_id: record.id, model_version: record.model_version, source: record.source,
    observed_at: record.observed_at, recorded_at: record.recorded_at, expires_at: record.expires_at,
    settlement_reference: record.settlement_reference, event_type: record.event_type, measure: record.measure,
    threshold, operator, probability: Math.max(0, Math.min(1, value)), quality_flags: flags, uncertainty: record.uncertainty };
}

export function compare(left: DistributionRecord, right: DistributionRecord, threshold: number, operator: 'gt' | 'lte') {
  const reasons: string[] = [];
  if (left.source === right.source) reasons.push('same_source');
  if (left.event_type !== 'terminal' || right.event_type !== 'terminal') reasons.push('nonterminal_contract');
  if (!left.expires_at || left.expires_at !== right.expires_at) reasons.push('expiry_mismatch');
  if (!left.settlement_reference || !right.settlement_reference || left.settlement_reference !== right.settlement_reference) reasons.push('settlement_mismatch_or_unknown');
  if (Math.abs(Date.parse(left.observed_at) - Date.parse(right.observed_at)) > 60_000) reasons.push('observation_time_mismatch');
  if ([left, right].some((r) => !r.quality.usable || r.quality.flags.some((f) => ['stale', 'expired', 'quote_freshness_unverified', 'availability_time_unknown', 'future_quote'].includes(f)))) reasons.push('quality_unavailable');
  if (reasons.length) throw new AppError(422, 'INCOMPATIBLE_CONTRACTS', 'Comparison requires compatible terminal contracts.', { reasons });
  const a = probability(left, threshold, operator), b = probability(right, threshold, operator);
  return { left: a, right: b, probability_difference: a.probability - b.probability,
    interpretation: 'Difference between market-implied measures; not a physical-probability forecast or an arbitrage claim.' };
}
