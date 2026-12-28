import { Worker } from 'bullmq';
import { bullConnection, QUEUE_NAMES } from '../connection.js';
import { logger } from '../../lib/logger.js';
import { runIngestionCycle } from '../../ingestion/ingestion.service.js';
import { ingestionQueue } from '../queues.js';
import { checkStorageBudget } from '../../lib/retention.js';

/**
 * Processes ingestion jobs: one job == one poll of the upstream source. Kept
 * deliberately thin — all logic lives in the ingestion service so it is reusable
 * from scripts/tests.
 */
export async function createIngestionWorker(): Promise<Worker> {
  await ingestionQueue.setGlobalConcurrency(1);
  const worker = new Worker(
    QUEUE_NAMES.ingestion,
    async () => {
      await checkStorageBudget();
      const stats = await runIngestionCycle();
      return stats;
    },
    {
      connection: bullConnection,
      concurrency: 1, // single-flight: avoid overlapping polls
    },
  );

  worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err }, 'ingestion job failed'));
  worker.on('error', err => logger.error({ err }, 'ingestion worker connection error'));
  worker.on('completed', (job) => logger.debug({ jobId: job.id }, 'ingestion job completed'));
  return worker;
}
