import type { OptionsDistributionSnapshot } from '@prisma/client';
import { AppError } from '../lib/errors.js';
import { fromOptions, probability } from './distributions.js';
import { volatilityMetrics, VOLATILITY_METHOD } from '../options/volatility.js';
import { researchComparison, researchFinding, type ResearchInput, type ResearchReading, type ResearchFinding } from './research.schema.js';
import { OPTIONS_SOURCE_NAMES } from '../options/types.js';
import { predictionIdentity } from './predictionIdentity.js';

const BLOCKING_FLAGS = new Set(['stale', 'expired', 'future_quote', 'quote_freshness_unverified',
  'availability_time_unknown', 'unusable_fit', 'spot_reference_unknown', 'future_spot_reference',
  'invalid_spot_reference', 'stale_spot_reference']);
export const REPORTING_POLICY = {
  version: 'btc-reporting-v1', max_age_ms: 180000,
  selection: 'latest_observed_then_id_available_by_cutoff_no_fallback',
  reference_price: 'provenance_required_receipt_only_allowed_with_warning',
  rounding: 'percent_and_percentage_points_2dp_from_unrounded_values',
  volatility_method: VOLATILITY_METHOD,
} as const;

export function checkResearchTimes(input: ResearchInput, now = Date.now()) {
  if (Date.parse(input.reference_cutoff) >= Date.parse(input.current_cutoff) || Date.parse(input.current_cutoff) > now) {
    throw new AppError(400, 'INVALID_TIME_RANGE', 'Reference cutoff must precede current cutoff; neither may be in the future.');
  }
}

/** Quality is evaluated at the reporting cutoff, never at retrieval time. */
export function researchRead(input: ResearchInput, cutoff: string, row: OptionsDistributionSnapshot | null,
  collection: ResearchReading['collection'] = null): ResearchReading {
  const reading: ResearchReading = {
    cutoff, status: 'unavailable', reasons: [], snapshot: row ? {
      id: row.id, source: row.source, asset: row.asset, expires_at: row.expiresAt.toISOString(),
      model_version: row.modelVersion, settlement_reference: row.settlementReference,
      observed_at: row.observedAt.toISOString(), recorded_at: row.recordedAt?.toISOString() ?? null,
    } : null, evidence: null, collection, probability: null, quality_flags: [], context: null,
  };
  if (Date.parse(input.expires_at) <= Date.parse(cutoff)) reading.reasons.push('expired_at_cutoff');
  if (!row) reading.reasons.push('no_snapshot_available_by_cutoff');
  // An attempted newer fit cannot silently be replaced by a previously accepted one.
  if (collection && collection.status !== 'accepted' &&
    (!row?.recordedAt || Date.parse(collection.recorded_at) >= row.recordedAt.getTime())) {
    reading.reasons.push(`collection_${collection.status}`);
  }
  if (!row) return reading;
  if (row.asset !== 'BTC' || row.source !== input.source || row.modelVersion !== input.model_version ||
    row.settlementReference !== input.settlement_reference || row.expiresAt.getTime() !== Date.parse(input.expires_at)) {
    reading.reasons.push('snapshot_identity_mismatch'); return reading;
  }
  try {
    const record = fromOptions(row, new Date(cutoff));
    reading.evidence = { ...record, spot_reference: record.spot_reference ?? null };
    reading.quality_flags = [...record.quality.flags];
    reading.reasons.push(...record.quality.flags.filter(flag => BLOCKING_FLAGS.has(flag)));
    if (!record.quality.usable && !reading.reasons.includes('unusable_fit')) reading.reasons.push('unusable_fit');
    if (!record.spot_reference && !reading.reasons.includes('spot_reference_unknown')) reading.reasons.push('spot_reference_unknown');
    if (reading.reasons.length) return reading;
    const result = probability(record, input.threshold, input.operator);
    const metrics = volatilityMetrics(record);
    reading.status = 'eligible';
    reading.probability = result.probability;
    reading.quality_flags = result.quality_flags;
    reading.context = {
      spot_usd: record.spot, forward_usd: record.forward,
      atm_iv: metrics.atm_iv, put25_iv: metrics.put25_iv, call25_iv: metrics.call25_iv,
      put_minus_call_iv_vp: metrics.put_premium_vp, reasons: metrics.reasons,
    };
    return reading;
  } catch (error) {
    if (!(error instanceof AppError && error.statusCode === 422)) throw error;
    reading.reasons.push('invalid_snapshot');
    return reading;
  }
}

export function assembleResearch(input: ResearchInput, reference: ResearchReading, current: ResearchReading) {
  const reasons = [...reference.reasons.map(r => `reference:${r}`), ...current.reasons.map(r => `current:${r}`)];
  const eligible = reference.status === 'eligible' && current.status === 'eligible';
  const change = eligible ? (current.probability! - reference.probability!) * 100 : null;
  const diff = (a: number | null | undefined, b: number | null | undefined, scale = 1) =>
    eligible && a != null && b != null ? (a - b) * scale : null;
  const display = {
    reference_percent: reference.probability === null ? null : (reference.probability * 100).toFixed(2),
    current_percent: current.probability === null ? null : (current.probability * 100).toFixed(2),
    change_pp: change === null ? null : change.toFixed(2),
  };
  const note = eligible ?
    `The ${input.source === 'polymarket' ? 'Polymarket market-implied' : `${OPTIONS_SOURCE_NAMES[input.source]} options-implied`} probability of BTC settling ${input.operator === 'lte' ? 'at or below' : 'above'} ` +
    `$${input.threshold} on ${input.expires_at} changed from ${display.reference_percent}% to ${display.current_percent}% ` +
    `between reporting cutoffs ${input.reference_cutoff} and ${input.current_cutoff} ` +
    `(${change! >= 0 ? '+' : ''}${display.change_pp} percentage points).` :
    `No publishable probability change is available for these reporting cutoffs: ${reasons.join(', ')}.`;
  return researchComparison.parse({
    schema_version: '1', evaluator_version: 'btc-research-v1', policy: REPORTING_POLICY,
    request: input, status: eligible ? 'eligible' : 'unavailable', reasons, reference, current,
    change_pp: change, display, note,
    context_changes: {
      spot_usd: diff(current.context?.spot_usd, reference.context?.spot_usd),
      spot_percent: eligible ? (current.context!.spot_usd / reference.context!.spot_usd - 1) * 100 : null,
      atm_iv_vp: diff(current.context?.atm_iv, reference.context?.atm_iv, 100),
      put_minus_call_iv_vp: diff(current.context?.put_minus_call_iv_vp, reference.context?.put_minus_call_iv_vp),
    },
    limitations: input.source === 'polymarket' ? [
      'Prediction-market-implied probabilities describe fitted market pricing, not calibrated forecasts or trading recommendations.',
      'Comparisons fix expiry, model and the exact quoted contract set including resolution rules. Changes in that set create gaps; no substitute cohort is used.',
      'Contract-set identity does not certify settlement equivalence with options venues. Cross-source spreads are unavailable.',
      'Spot provenance and quote timestamps are retained in the frozen diagnostics. Options IV and skew do not apply.',
      'Probability changes do not establish causation. Fitted tails depend on the model; no calibrated probability confidence interval is available.',
      'Displayed percentages and percentage-point changes are independently rounded from unrounded values.',
    ] : [
      'Options-implied probabilities describe risk-neutral market pricing, not calibrated real-world forecasts or trading opportunities.',
      'Probability changes do not establish their cause. Spot, time remaining and option pricing can all change.',
      input.source === 'deribit' ? 'Deribit reference prices carry receipt-time evidence; the underlying index tick time is not verified.' :
        `${OPTIONS_SOURCE_NAMES[input.source]} reference prices carry provider-snapshot and receipt timestamps; these do not independently verify the underlying index tick time.`,
      'IV values are annualized fractions. Put-minus-call IV and its change are volatility points, not a dollar cost of protection.',
      'Thresholds outside quoted strikes are model extrapolations and are flagged. No calibrated probability confidence interval is available.',
      'Displayed percentages and percentage-point changes are rounded independently to two decimals from unrounded values.',
      'Context uses the same two snapshots. Unsupported volatility brackets remain null; no substitution or causal decomposition is performed.',
    ],
  });
}

/** Export only the frozen packet; never resolve history or call a model here. */
export function exportResearch(finding: ResearchFinding, format: 'json' | 'csv' | 'markdown'): string {
  if (format === 'json') return JSON.stringify(finding, null, 2);
  const c = finding.comparison;
  const headers = ['finding_id', 'created_at', 'status', 'source', 'expiry', 'settlement_reference', 'model_version',
    'threshold_usd', 'operator', 'reference_cutoff', 'current_cutoff', 'reference_id', 'current_id',
    'reference_observed_at', 'current_observed_at', 'reference_recorded_at', 'current_recorded_at',
    'reference_probability', 'current_probability', 'change_pp', 'reference_quality_flags', 'current_quality_flags',
    'reference_reasons', 'current_reasons', 'reference_spot_usd', 'current_spot_usd', 'spot_change_percent',
    'reference_atm_iv', 'current_atm_iv', 'atm_iv_change_vp', 'reference_put_minus_call_iv_vp', 'current_put_minus_call_iv_vp',
    'put_minus_call_iv_change_vp', 'reference_context_reasons', 'current_context_reasons', 'policy_version', 'evaluator_version',
    'reference_spot_provenance', 'current_spot_provenance', 'note', 'limitations'];
  const values = [finding.id, finding.created_at, c.status, c.request.source, c.request.expires_at,
    c.request.settlement_reference, c.request.model_version, c.request.threshold, c.request.operator,
    c.request.reference_cutoff, c.request.current_cutoff, c.reference.snapshot?.id, c.current.snapshot?.id,
    c.reference.snapshot?.observed_at, c.current.snapshot?.observed_at, c.reference.snapshot?.recorded_at, c.current.snapshot?.recorded_at,
    c.reference.probability, c.current.probability, c.change_pp, c.reference.quality_flags.join('; '), c.current.quality_flags.join('; '),
    c.reference.reasons.join('; '), c.current.reasons.join('; '), c.reference.context?.spot_usd, c.current.context?.spot_usd,
    c.context_changes.spot_percent, c.reference.context?.atm_iv, c.current.context?.atm_iv, c.context_changes.atm_iv_vp,
    c.reference.context?.put_minus_call_iv_vp, c.current.context?.put_minus_call_iv_vp, c.context_changes.put_minus_call_iv_vp,
    c.reference.context?.reasons.join('; '), c.current.context?.reasons.join('; '), c.policy.version, c.evaluator_version,
    JSON.stringify(c.reference.evidence?.spot_reference ?? null), JSON.stringify(c.current.evidence?.spot_reference ?? null), c.note, c.limitations.join(' ')];
  if (format === 'csv') {
    const cell = (value: unknown) => {
      const raw = String(value ?? '');
      const safe = typeof value === 'string' && /^[\s]*[=+\-@]/.test(raw) ? `'${raw}` : raw;
      return `"${safe.replace(/"/g, '""')}"`;
    };
    return `${headers.join(',')}\r\n${values.map(cell).join(',')}\r\n`;
  }
  // JSON-quoted evidence in a four-space code block avoids executable Markdown/HTML from source strings.
  const evidence = headers.slice(0, -2).map((name, i) => `    ${name}: ${JSON.stringify(values[i] ?? null)}`).join('\n');
  return `# BTC research finding\n\n${c.note}\n\n## Evidence\n\n${evidence}\n\n` +
    `## Interpretation and units\n\n${c.limitations.map(text => `- ${text}`).join('\n')}\n\n` +
    'The matching JSON export contains the full frozen inputs, fitted parameters and per-reading quality evidence.\n';
}

/** Offline reproduction of probability arithmetic, not authentication of an export's origin. */
export function verifyFindingArithmetic(value: unknown) {
  const finding = researchFinding.parse(value), c = finding.comparison, q = c.request;
  const close = (a: number, b: number) => Math.abs(a - b) <= 1e-10;
  const fail = () => { throw new Error('Research finding probability or identity verification failed.'); };
  if (Date.parse(q.reference_cutoff) >= Date.parse(q.current_cutoff)) fail();
  let checked = 0;
  for (const [reading, cutoff] of [[c.reference, q.reference_cutoff], [c.current, q.current_cutoff]] as const) {
    if (reading.cutoff !== cutoff) fail();
    if (reading.status !== 'eligible') {
      if (reading.probability !== null || !reading.reasons.length) fail();
      continue;
    }
    const e = reading.evidence, s = reading.snapshot;
    if (!e || !s || reading.reasons.length || e.id !== s.id || e.source !== q.source || e.asset !== 'BTC' ||
      e.model_version !== q.model_version || e.settlement_reference !== q.settlement_reference ||
      Date.parse(e.expires_at!) !== Date.parse(q.expires_at) || !e.recorded_at ||
      e.observed_at !== s.observed_at || e.recorded_at !== s.recorded_at ||
      Date.parse(e.observed_at) > Date.parse(cutoff) || Date.parse(e.recorded_at) > Date.parse(cutoff) ||
      reading.probability === null) fail();
    if (!close(probability(e!, q.threshold, q.operator).probability, reading.probability!)) fail();
    if (q.source === 'polymarket' && predictionIdentity(e!.quality.diagnostics, new Date(q.expires_at)) !== q.settlement_reference) fail();
    checked++;
  }
  const expected = assembleResearch(q, c.reference, c.current);
  if (expected.status !== c.status || (expected.change_pp === null ? c.change_pp !== null :
    c.change_pp === null || !close(expected.change_pp, c.change_pp)) ||
    JSON.stringify(expected.display) !== JSON.stringify(c.display) || expected.note !== c.note) fail();
  return { finding_id: finding.id, verified: true, probabilities_checked: checked,
    scope: 'probability_arithmetic_and_snapshot_identity', tolerance: 1e-10,
    limitation: 'Does not authenticate the export origin or independently verify venue inputs and quality decisions.' };
}
