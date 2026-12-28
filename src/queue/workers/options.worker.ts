import { Worker } from 'bullmq';
import { bullConnection, QUEUE_NAMES } from '../connection.js';
import { optionsQueue } from '../queues.js';
import { logger } from '../../lib/logger.js';
import { runOptionsDistributionCycle } from '../../options/options.service.js';
import { checkStorageBudget } from '../../lib/retention.js';

/** Options collection must not wait for or depend on prediction-market analytics. */
export async function createOptionsWorker(): Promise<Worker> {
  // Per-worker concurrency alone would allow overlapping cycles across replicas.
  // Establish the shared limit before any consumer starts taking queued jobs.
  await optionsQueue.setGlobalConcurrency(1);
  const worker = new Worker(
    QUEUE_NAMES.options,
    async (job) => {
      const startedAt = Date.now();
      logger.info({ jobId: job.id, attempt: job.attemptsMade + 1,
        queueDelayMs: Math.max(0, startedAt - job.timestamp - (job.opts.delay ?? 0)) }, 'options collection job started');
      try {
        await checkStorageBudget();
        await runOptionsDistributionCycle();
      } finally {
        logger.info({ jobId: job.id, durationMs: Date.now() - startedAt }, 'options collection job finished');
      }
    },
    { connection: bullConnection, concurrency: 1 },
  );
  worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err }, 'options collection job failed'));
  worker.on('error', err => logger.error({ err }, 'options worker connection error'));
  worker.on('completed', (job) => logger.debug({ jobId: job.id }, 'options collection job completed'));
  return worker;
}
