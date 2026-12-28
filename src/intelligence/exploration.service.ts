import type { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { AppError } from '../lib/errors.js';
import { config } from '../config/index.js';
import { databaseRead } from './service.js';
import { readAt, readManyAt } from './research.service.js';
import { assembleResearch, REPORTING_POLICY } from './research.js';
import { OPTIONS_SOURCES } from '../options/types.js';
import { checkAsOf, compatibleReadings, empiricalRank, explorationRequest, historyCutoffs, postEventReading } from './exploration.js';
import { historyInput, historyResponse, crossResponse, percentileInput, percentileResponse, eventInput, eventResponse, type ExplorationInput } from './exploration.schema.js';

const DAY = 86400000;
const metadata = { schema_version: '1', reporting_policy: REPORTING_POLICY } as const;
const transactionOptions = { isolationLevel: 'RepeatableRead' as const, timeout: 30000 };
export async function probabilityHistory(input: z.infer<typeof historyInput>) {
  const cutoffs = historyCutoffs(input.from, input.as_of, input.interval_minutes);
  const request = explorationRequest(input);
  return databaseRead(() => prisma.$transaction(async tx => {
    const points = [];
    for (const reading of await readManyAt(tx, request, cutoffs)) {
      const cutoff = reading.cutoff;
      points.push({ cutoff, snapshot_id: reading.snapshot?.id ?? null, observed_at: reading.snapshot?.observed_at ?? null,
        recorded_at: reading.snapshot?.recorded_at ?? null, probability: reading.probability,
        flags: reading.quality_flags, reasons: reading.reasons });
    }
    return historyResponse.parse({ ...metadata, request: input, points, eligible_points: points.filter(p => p.probability != null).length,
      policy: 'fixed_cutoff_grid_no_interpolation_v1' });
  }, transactionOptions));
}

export async function crossVenue(input: ExplorationInput) {
  checkAsOf(input.as_of);
  const request = explorationRequest(input), at = new Date(input.as_of);
  return databaseRead(() => prisma.$transaction(async tx => {
    const anchor = await readAt(tx, request, input.as_of);
    // Discover identities, then apply the authoritative latest-reading selection separately.
    const identities = await tx.optionsDistributionSnapshot.groupBy({
      by: ['source', 'modelVersion', 'settlementReference'],
      where: { asset: 'BTC', expiresAt: new Date(input.expires_at), source: { in: OPTIONS_SOURCES.filter(s => s !== input.source) },
        observedAt: { lte: at }, recordedAt: { lte: at } },
      orderBy: [{ source: 'asc' }, { modelVersion: 'asc' }, { settlementReference: 'asc' }], take: 51,
    });
    const venues = [];
    for (const identity of identities.slice(0, 50)) {
      const reading = await readAt(tx, { ...request, source: identity.source as ExplorationInput['source'],
        model_version: identity.modelVersion, settlement_reference: identity.settlementReference }, input.as_of);
      const result = compatibleReadings(anchor, reading, input.threshold, input.operator);
      venues.push({ source: identity.source, expires_at: input.expires_at, model_version: identity.modelVersion,
        settlement_reference: identity.settlementReference,
        status: !result.reasons.length ? 'compatible' : reading.status !== 'eligible' || anchor.status !== 'eligible' ? 'unavailable' : 'incompatible',
        reasons: result.reasons, reading: result.reasons.length ? null : reading, difference_pp: result.difference_pp });
    }
    for (const source of OPTIONS_SOURCES.filter(source => source !== input.source && !identities.some(row => row.source === source))) {
      venues.push({ source, expires_at: null, model_version: null, settlement_reference: null, status: 'unavailable',
        reasons: ['no_recorded_matching_expiry'], reading: null, difference_pp: null });
    }
    return crossResponse.parse({ ...metadata, request: input, anchor, venues, truncated: identities.length > 50 });
  }, transactionOptions));
}

export async function volatilityPercentiles(input: z.infer<typeof percentileInput>) {
  if (config.retention.enabled && input.lookback_days > config.retention.days)
    throw new AppError(400, 'RETENTION_WINDOW', `This deployment retains ${config.retention.days} days of detailed history.`);
  checkAsOf(input.as_of);
  const request = explorationRequest(input), end = Date.parse(input.as_of);
  const tenor = (Date.parse(input.expires_at) - end) / DAY;
  if (tenor <= 0) throw new AppError(400, 'INVALID_TENOR', 'Select an unexpired settlement for tenor-matched percentiles.');
  const tolerance = Math.min(3, Math.max(.25, tenor * .1));
  return databaseRead(() => prisma.$transaction(async tx => {
    const current = await readAt(tx, request, input.as_of);
    const history = [];
    for (let day = input.lookback_days; day >= 1; day--) {
      const at = end - day * DAY, cutoff = new Date(at).toISOString();
      // Pick the nearest listed maturity before considering quality; never cherry-pick a better fit.
      const identities = await tx.optionsDistributionSnapshot.groupBy({
        by: ['expiresAt'],
        where: { asset: 'BTC', source: input.source, modelVersion: input.model_version, settlementReference: input.settlement_reference,
          observedAt: { lte: new Date(at) }, recordedAt: { lte: new Date(at) },
          expiresAt: { gt: new Date(at), gte: new Date(at + Math.max(0, tenor - tolerance) * DAY), lte: new Date(at + (tenor + tolerance) * DAY) } },
        orderBy: { expiresAt: 'asc' },
      });
      const nearest = identities.sort((a, b) => Math.abs(a.expiresAt.getTime() - at - tenor * DAY) - Math.abs(b.expiresAt.getTime() - at - tenor * DAY) || a.expiresAt.getTime() - b.expiresAt.getTime())[0];
      const reading = nearest ? await readAt(tx, { ...request, expires_at: nearest.expiresAt.toISOString() }, cutoff) : null;
      history.push({ cutoff, expires_at: nearest?.expiresAt.toISOString() ?? null,
        tenor_days: nearest ? (nearest.expiresAt.getTime() - at) / DAY : null,
        snapshot_id: reading?.snapshot?.id ?? null, observed_at: reading?.snapshot?.observed_at ?? null,
        recorded_at: reading?.snapshot?.recorded_at ?? null, atm_iv: reading?.context?.atm_iv ?? null,
        skew_vp: reading?.context?.put_minus_call_iv_vp ?? null,
        reasons: reading ? [...reading.reasons, ...(reading.context?.reasons ?? [])] : ['no_matching_tenor'] });
    }
    return percentileResponse.parse({
      ...metadata, request: input, target_tenor_days: tenor, tolerance_days: tolerance, minimum_samples: 20,
      sampling: 'one_cutoff_per_day_nearest_tenor_v1', history,
      atm_iv: empiricalRank(current.context?.atm_iv ?? null, history.map(row => row.atm_iv)),
      skew_vp: empiricalRank(current.context?.put_minus_call_iv_vp ?? null, history.map(row => row.skew_vp)),
    });
  }, transactionOptions));
}

export async function eventStudy(input: z.infer<typeof eventInput>) {
  checkAsOf(input.as_of);
  const event = Date.parse(input.event_at), baseline = new Date(event - 1).toISOString();
  if (event > Date.parse(input.as_of)) throw new AppError(400, 'INVALID_EVENT_TIME', 'The event must be at or before the reporting cutoff.');
  const request = { ...explorationRequest(input), reference_cutoff: baseline };
  return databaseRead(() => prisma.$transaction(async tx => {
    const reference = await readAt(tx, request, baseline);
    const windows = [];
    for (const minutes of [15, 60, 240, 1440]) {
      const cutoff = new Date(event + minutes * 60000).toISOString();
      if (Date.parse(cutoff) > Date.parse(input.as_of)) {
        windows.push({ minutes_after: minutes, cutoff, status: 'pending', comparison: null });
        continue;
      }
      const current = postEventReading(await readAt(tx, request, cutoff), input.event_at);
      const comparison = assembleResearch({ ...request, current_cutoff: cutoff }, reference, current);
      windows.push({ minutes_after: minutes, cutoff, status: comparison.status, comparison });
    }
    const eligible = windows.filter(window => window.comparison?.status === 'eligible');
    const note = eligible.length
      ? `${input.event_name}: ${eligible.map(window => `+${window.minutes_after}m ${window.comparison!.display.change_pp} pp`).join('; ')} versus the pre-event cutoff ${baseline}.`
      : `${input.event_name}: no publishable pre/post change at the requested horizons.`;
    return eventResponse.parse({ ...metadata, request: input, attribution: 'user_supplied_timestamp_not_verified_causation', baseline_cutoff: baseline,
      windows, note: `${note} Event metadata is user supplied. These are descriptive changes following the event, not estimates of its causal impact.` });
  }, transactionOptions));
}
