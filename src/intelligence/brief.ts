import type { OptionsCollectionAttempt, OptionsDistributionSnapshot } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../lib/errors.js';
import { databaseRead } from './service.js';
import { fromOptions } from './distributions.js';
import { volatilityMetrics, constantTenor, VOLATILITY_METHOD, type VolMetrics } from '../options/volatility.js';
import type { OptionsSource } from '../options/types.js';

export function metricChanges(now: VolMetrics, before: VolMetrics | null) {
  const diff = (a: number | null, b: number | null | undefined, scale = 1) => a == null || b == null ? null : (a - b) * scale;
  return { atm_change_vp: diff(now.atm_iv, before?.atm_iv, 100), put_premium_change_vp: diff(now.put_premium_vp, before?.put_premium_vp) };
}
export async function optionsBrief(source: OptionsSource, asOf: string, hours: 1 | 24) {
  const at = new Date(asOf), referenceAt = new Date(at.getTime() - hours * 3_600_000);
  // DISTINCT ON runs in PostgreSQL: do not fetch entire histories of large quote payloads.
  const snapshots = await databaseRead(() => prisma.$queryRaw<OptionsDistributionSnapshot[]>`
    SELECT * FROM (
      SELECT DISTINCT ON ("expiresAt", "settlementReference") * FROM "OptionsDistributionSnapshot"
      WHERE asset = 'BTC' AND source = ${source} AND "expiresAt" > ${at}
        AND "observedAt" <= ${at} AND "observedAt" >= ${new Date(at.getTime() - 86_400_000)} AND "recordedAt" <= ${at}
      ORDER BY "expiresAt", "settlementReference", "observedAt" DESC, id DESC
    ) latest ORDER BY "expiresAt", "settlementReference" LIMIT 25`);
  const rows = await Promise.all(snapshots.slice(0, 24).map(async (row) => {
    const identity = { id: row.id, source: row.source, expires_at: row.expiresAt.toISOString(), observed_at: row.observedAt.toISOString(),
      recorded_at: row.recordedAt!.toISOString(), model_version: row.modelVersion, settlement_reference: row.settlementReference };
    try {
      const record = fromOptions(row, at), metrics = volatilityMetrics(record);
      const baseline = await databaseRead(() => prisma.optionsDistributionSnapshot.findFirst({
        where: { source, asset: 'BTC', expiresAt: row.expiresAt, modelVersion: row.modelVersion, settlementReference: row.settlementReference,
          observedAt: { lte: referenceAt, gte: new Date(referenceAt.getTime() - 180_000) }, recordedAt: { lte: referenceAt } },
        orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
      }));
      let before: VolMetrics | null = null, baselineReason = 'No compatible fresh observation was recorded by the reference cutoff.';
      if (baseline) {
        try { before = volatilityMetrics(fromOptions(baseline, referenceAt)); baselineReason = before.reasons.join(' '); }
        catch (e) { if (!(e instanceof AppError && e.statusCode === 422)) throw e; baselineReason = 'Reference snapshot failed validation.'; }
      }
      return { ...identity, spot: record.spot, forward: record.forward, discount_factor: record.discount_factor,
        flags: record.quality.flags, metrics, reference: baseline ? { id: baseline.id, observed_at: baseline.observedAt.toISOString(), recorded_at: baseline.recordedAt!.toISOString(), metrics: before } : null,
        reference_note: baselineReason, changes: metricChanges(metrics, before) };
    } catch (error) {
      if (!(error instanceof AppError && error.statusCode === 422)) throw error;
      return { ...identity, spot: null, forward: null, discount_factor: null, flags: ['invalid_snapshot'], metrics: null, reference: null,
        reference_note: 'Current snapshot failed validation.', changes: { atm_change_vp: null, put_premium_change_vp: null } };
    }
  }));
  // Rejected/empty expiries are still listed contracts. Do not silently hide
  // today's settlement just because it has never produced a usable fit.
  const attempts = await databaseRead(() => prisma.$queryRaw<OptionsCollectionAttempt[]>`
    SELECT * FROM (
      SELECT DISTINCT ON ("expiresAt", "settlementReference", "modelVersion") * FROM "OptionsCollectionAttempt"
      WHERE asset = 'BTC' AND source = ${source} AND scope = 'expiry'
        AND "expiresAt" > ${at} AND "settlementReference" IS NOT NULL
        AND "recordedAt" <= ${at} AND "recordedAt" >= ${new Date(at.getTime() - 86_400_000)}
      ORDER BY "expiresAt", "settlementReference", "modelVersion", "recordedAt" DESC, id DESC
    ) latest ORDER BY "expiresAt" LIMIT 50`);
  const selections = rows.map(row => ({ expires_at: row.expires_at, model_version: row.model_version,
    settlement_reference: row.settlement_reference, collection_reason: null as string | null }));
  for (const attempt of attempts) {
    const existing = selections.find(row => row.expires_at === attempt.expiresAt!.toISOString() &&
      row.model_version === attempt.modelVersion && row.settlement_reference === attempt.settlementReference);
    const reason = attempt.status === 'accepted' ? null : attempt.reason ?? attempt.status;
    if (existing) existing.collection_reason = reason;
    else selections.push({ expires_at: attempt.expiresAt!.toISOString(), model_version: attempt.modelVersion,
      settlement_reference: attempt.settlementReference!, collection_reason: reason });
  }
  selections.sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at));
  const comparable = rows.filter((r) => r.changes.atm_change_vp != null).sort((a, b) => Math.abs(b.changes.atm_change_vp!) - Math.abs(a.changes.atm_change_vp!));
  const headlines = [];
  if (comparable[0]) {
    const r = comparable[0], d = r.changes.atm_change_vp!;
    headlines.push(`Largest matched ATM volatility change: ${d >= 0 ? '+' : ''}${d.toFixed(2)} vol points at ${r.expires_at}.`);
  } else headlines.push(`No matched ${hours}-hour volatility changes available. Missing history is not a zero change.`);
  const fresh = rows.filter((r) => r.metrics?.atm_iv != null);
  if (fresh.length > 1) {
    const first = fresh[0]!, last = fresh.at(-1)!;
    if (Math.abs(Date.parse(first.observed_at) - Date.parse(last.observed_at)) <= 60_000 && first.settlement_reference === last.settlement_reference && first.model_version === last.model_version) {
      const slope = (last.metrics!.atm_iv! - first.metrics!.atm_iv!) * 100;
      headlines.push(`Last minus first covered expiry: ${slope >= 0 ? '+' : ''}${slope.toFixed(2)} ATM vol points (${first.expires_at.slice(0, 10)} to ${last.expires_at.slice(0, 10)}).`);
    }
  }
  const tenors = [7, 30].map((days) => {
    const current = constantTenor(rows, days);
    const references = rows.flatMap((r) => r.reference ? [{ ...r, ...r.reference, metrics: r.reference.metrics }] : []);
    const reference = constantTenor(references, days);
    return { ...current, reference, change_vp: current.atm_iv != null && reference.atm_iv != null ? (current.atm_iv - reference.atm_iv) * 100 : null };
  });
  return { schema_version: '1', method: VOLATILITY_METHOD, source, as_of: asOf, reference_cutoff: referenceAt.toISOString(), lookback_hours: hours,
    coverage: { expiries: rows.length, fresh_atm: fresh.length, matched_changes: comparable.length, truncated: snapshots.length > 24 },
    headlines, rows, tenors, selections,
    methodology: [
      '7/30-day ATM IV interpolates total variance between bracketing expiries; gap at most 45 days, same model/settlement, observations within 60 seconds. No extrapolation. Reference tenor uses the covered current-expiry cohort at the reference cutoff.',
      'Annualized Black-76 IV from stored USD bid/ask midpoints; ACT/365; stored forward and discount factor. IV values are fractions; changes and put premium are volatility points.',
      'ATM means strike equals forward. Linear variance interpolation in log-strike at ATM and absolute non-premium-adjusted forward delta at 25 delta; no extrapolation.',
      '25-delta put premium = put IV minus call IV; positive means higher put IV. This is the opposite sign of call-minus-put risk reversal. Butterfly = average wing IV minus ATM IV.',
      'OTM quotes only, positive bid, relative spread at most 60%, age at most 180 seconds. Maximum ATM log-strike bracket 0.15; maximum wing delta bracket 0.25. These are explicit product filters, not validated optimal thresholds.',
      'Only successfully persisted distribution snapshots are covered; this is not the full venue chain. History fixes expiry, source, model and settlement, but remaining maturity and sampled strikes change.',
      'Quotes must be observed and recorded by each cutoff. Reference observations must be within 180 seconds before the reference cutoff. No future/backfilled data, stale fallback, or expiry substitution.',
      'Descriptive quote analytics, not executable prices, trade recommendations or causal attribution. No historical percentile, realized-volatility premium or dealer positioning is inferred.',
    ] };
}
