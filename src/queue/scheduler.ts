import { ingestionQueue, analyticsQueue, JOB } from './queues.js';
import { config } from '../config/index.js';
import { logger } from '../lib/logger.js';

/**
 * Registers repeatable (cron-like) jobs. BullMQ dedupes repeatable jobs by key,
 * so calling this on every worker boot is safe and idempotent. This replaces a
 * raw OS cron — the schedule lives with the app and survives restarts in Redis.
 */
export async function registerSchedules(): Promise<void> {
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
    },
    'repeatable schedules registered',
  );
}
