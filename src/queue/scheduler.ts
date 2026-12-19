import { ingestionQueue, analyticsQueue, optionsQueue, JOB } from './queues.js';
import { config } from '../config/index.js';
import { logger } from '../lib/logger.js';

const OPTIONS_SCHEDULER_ID = 'options-distributions';

/** Stable identity replaces the old cadence on restart instead of adding a second schedule. */
export async function registerOptionsSchedule(): Promise<void> {
  if (!config.options.enabled) {
    await optionsQueue.removeJobScheduler(OPTIONS_SCHEDULER_ID);
    return;
  }
  await optionsQueue.upsertJobScheduler(
    OPTIONS_SCHEDULER_ID,
    { every: config.options.intervalMs },
    { name: JOB.collectOptions, data: {} },
  );
}

/**
 * Registers repeatable (cron-like) jobs. BullMQ dedupes repeatable jobs by key,
 * so calling this on every worker boot is safe and idempotent. This replaces a
 * raw OS cron — the schedule lives with the app and survives restarts in Redis.
 */
export async function registerSchedules(): Promise<void> {
  await registerOptionsSchedule();

  await ingestionQueue.add(
    JOB.pollMarkets,
    {},
    {
      repeat: { every: config.ingestion.pollIntervalMs },
      jobId: 'repeat:poll-markets',
    },
  );

  await analyticsQueue.add(
    JOB.computeAnalytics,
    {},
    {
      repeat: { every: config.ingestion.analyticsIntervalMs },
      jobId: 'repeat:compute-analytics',
    },
  );

  logger.info(
    {
      ingestEveryMs: config.ingestion.pollIntervalMs,
      analyticsEveryMs: config.ingestion.analyticsIntervalMs,
      optionsEveryMs: config.options.enabled ? config.options.intervalMs : null,
    },
    'repeatable schedules registered',
  );
}
