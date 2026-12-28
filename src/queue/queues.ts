import { Queue } from 'bullmq';
import { bullConnection, QUEUE_NAMES } from './connection.js';
import { config } from '../config/index.js';
import { logger } from '../lib/logger.js';

/**
 * Queue handles + enqueue helpers. The API process can enqueue ad-hoc jobs
 * (e.g. an on-demand re-ingest), while the scheduler registers the repeatable
 * jobs that drive the pipeline.
 */

const defaultJobOptions = {
  removeOnComplete: { count: 200 },
  removeOnFail: { count: 500 },
  attempts: 3,
  backoff: { type: 'exponential' as const, delay: 2_000 },
};

export const ingestionQueue = new Queue(QUEUE_NAMES.ingestion, {
  connection: bullConnection,
  defaultJobOptions,
});

export const analyticsQueue = new Queue(QUEUE_NAMES.analytics, {
  connection: bullConnection,
  defaultJobOptions,
});

export const optionsQueue = new Queue(QUEUE_NAMES.options, {
  connection: bullConnection,
  defaultJobOptions,
});
for (const queue of [ingestionQueue, analyticsQueue, optionsQueue])
  queue.on('error', err => logger.error({ err, queue: queue.name }, 'queue connection error'));

export const JOB = {
  pollMarkets: 'poll-markets',
  computeAnalytics: 'compute-analytics',
  collectOptions: 'collect-options',
  pruneHistory: 'prune-history',
} as const;

export async function enqueueIngestion(): Promise<void> {
  await ingestionQueue.add(JOB.pollMarkets, {}, { deduplication: { id: 'manual-ingestion' } });
}

export async function enqueueAnalytics(): Promise<void> {
  await analyticsQueue.add(JOB.computeAnalytics, {}, { deduplication: { id: 'manual-analytics' } });
}

export async function enqueueOptions(): Promise<void> {
  if (!config.options.enabled) return;
  await optionsQueue.add(JOB.collectOptions, {}, { deduplication: { id: 'manual-options' } });
}

export async function closeQueues(): Promise<void> {
  await Promise.allSettled([ingestionQueue.close(), analyticsQueue.close(), optionsQueue.close()]);
}
