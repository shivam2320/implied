import closeWithGrace from 'close-with-grace';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { closeRedis } from '../lib/redis.js';
import { startEventSubscriber } from '../realtime/eventBus.js';
import { createIngestionWorker } from './workers/ingestion.worker.js';
import { createAnalyticsWorker } from './workers/analytics.worker.js';
import { createOptionsWorker } from './workers/options.worker.js';
import { registerSchedules } from './scheduler.js';
import { closeQueues, enqueueIngestion, enqueueAnalytics, enqueueOptions } from './queues.js';
import { startChainlinkTwapCollector } from '../ingestion/chainlinkTwap.collector.js';

/**
 * Worker process entrypoint. Runs the BullMQ workers + the scheduler. In a
 * horizontally-scaled deployment you run N of these; BullMQ distributes jobs and
 * the repeatable-job dedup keeps the schedule singular.
 */
async function main(): Promise<void> {
  startEventSubscriber();
  const chainlinkTwapCollector = startChainlinkTwapCollector();

  const ingestionWorker = createIngestionWorker();
  const analyticsWorker = createAnalyticsWorker();
  const optionsWorker = await createOptionsWorker();

  await registerSchedules();

  // Options have their own immediate cycle; prediction analytics follow ingestion.
  await enqueueOptions();
  await enqueueIngestion();
  const initialAnalytics = setTimeout(() => {
    enqueueAnalytics().catch((err) => logger.error({ err }, 'initial analytics enqueue failed'));
  }, 3_000);

  logger.info('implied worker started');

  closeWithGrace({ delay: 10_000 }, async () => {
    logger.info('shutting down worker...');
    clearTimeout(initialAnalytics);
    chainlinkTwapCollector.close();
    await Promise.allSettled([ingestionWorker.close(), analyticsWorker.close(), optionsWorker.close()]);
    await closeQueues();
    await prisma.$disconnect();
    await closeRedis();
  });
}

main().catch((err) => {
  logger.fatal({ err }, 'worker failed to start');
  process.exit(1);
});
