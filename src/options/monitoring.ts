import { z } from 'zod';
import { config } from '../config/index.js';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { AppError } from '../lib/errors.js';
import { getOptionsDistributions } from './options.service.js';
import { OPTIONS_MODEL_VERSION } from './distribution.js';

const nullableTime = z.string().datetime().nullable();
export const monitoringResponse = z.object({ data: z.object({
  asset: z.string(), checked_at: z.string().datetime(), enabled: z.boolean(),
  model_version: z.string(), window_start: z.string().datetime(), collection_overdue_after_ms: z.number(),
  sources: z.array(z.object({
    source: z.string(), supported: z.boolean(), data_status: z.string(),
    collection_state: z.enum(['disabled', 'unsupported', 'unknown', 'overdue', 'recent']),
    last_attempt_at: nullableTime, last_outcome: z.string().nullable(),
    fresh_expiries: z.number(), stale_expiries: z.number(), rejected_expiries: z.number(),
    newest_usable_observation_at: nullableTime,
    unverified_reference_expiries: z.number(),
  })),
  outcomes: z.array(z.object({ source: z.string(), scope: z.string(), status: z.string(),
    reason: z.string().nullable(), count: z.number() })),
  queue: z.object({
    scope: z.literal('all_configured_assets'), paused: z.boolean(),
    counts: z.record(z.string(), z.number()),
    oldest_waiting_age_ms: z.number().nullable(), active_elapsed_ms: z.number().nullable(),
  }),
}) });

/** Read persisted evidence and shared quality states; never poll venues or refit. */
export async function getOptionsMonitoring(asset: string) {
  const now = new Date(), windowStart = new Date(now.getTime() - 3_600_000);
  const sources = ['deribit', `delta-${config.options.deltaVenue}`, 'derive', 'paradex'];
  const enabled = config.options.enabled && config.options.assets.includes(asset);
  // An operational detection threshold, not a service-level guarantee.
  const overdueAfter = Math.max(180_000, config.options.intervalMs * 3);
  try {
    const { optionsQueue } = await import('../queue/queues.js');
    const [surface, attempts, outcomes, counts, waiting, active, paused] = await Promise.all([
      getOptionsDistributions(asset),
      Promise.all(sources.map((source) => prisma.optionsCollectionAttempt.findFirst({
        where: { asset, source, scope: 'source', modelVersion: OPTIONS_MODEL_VERSION, recordedAt: { lte: now } },
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
        select: { recordedAt: true, status: true },
      }))),
      prisma.optionsCollectionAttempt.groupBy({
        by: ['source', 'scope', 'status', 'reason'],
        where: { asset, source: { in: sources }, modelVersion: OPTIONS_MODEL_VERSION,
          recordedAt: { gte: windowStart, lte: now } },
        _count: { _all: true },
      }),
      optionsQueue.getJobCounts('waiting', 'active', 'delayed', 'failed'),
      optionsQueue.getWaiting(0, 0),
      optionsQueue.getActive(0, 0),
      optionsQueue.isPaused(),
    ]);
    return {
      asset, checked_at: now.toISOString(), enabled, model_version: OPTIONS_MODEL_VERSION,
      window_start: windowStart.toISOString(), collection_overdue_after_ms: overdueAfter,
      sources: sources.map((source, index) => {
        const supported = !(['derive', 'paradex'].includes(source) && asset !== 'BTC');
        const attempt = attempts[index];
        const fits = surface.distributions.filter((fit) => fit.source === source);
        const newest = fits.reduce<string | null>((latest, fit) =>
          latest === null || Date.parse(fit.observed_at) > Date.parse(latest) ? fit.observed_at : latest, null);
        return {
          source, supported,
          data_status: !enabled ? 'disabled' : !supported ? 'unsupported' :
            surface.sources.find((row) => row.source === source)!.status,
          collection_state: !enabled ? 'disabled' as const : !supported ? 'unsupported' as const :
            !attempt ? 'unknown' as const : now.getTime() - attempt.recordedAt.getTime() > overdueAfter ? 'overdue' as const : 'recent' as const,
          last_attempt_at: attempt?.recordedAt.toISOString() ?? null, last_outcome: attempt?.status ?? null,
          fresh_expiries: fits.filter((fit) => fit.availability === 'available').length,
          stale_expiries: fits.filter((fit) => fit.availability === 'stale').length,
          rejected_expiries: surface.rejected_distributions.filter((fit) => fit.source === source).length,
          newest_usable_observation_at: newest,
          unverified_reference_expiries: fits.filter((fit) => fit.quality_flags.includes('spot_freshness_unverified')).length,
        };
      }),
      outcomes: outcomes.map((row) => ({ source: row.source, scope: row.scope, status: row.status,
        reason: row.reason, count: row._count._all })),
      queue: {
        scope: 'all_configured_assets' as const, paused, counts,
        oldest_waiting_age_ms: waiting[0] ? Math.max(0, now.getTime() - waiting[0].timestamp - (waiting[0].opts.delay ?? 0)) : null,
        active_elapsed_ms: active[0]?.processedOn == null ? null : Math.max(0, now.getTime() - active[0].processedOn),
      },
    };
  } catch (err) {
    logger.error({ err, asset }, 'options monitoring unavailable');
    throw new AppError(503, 'OPTIONS_MONITORING_UNAVAILABLE', 'Options monitoring is temporarily unavailable.');
  }
}
