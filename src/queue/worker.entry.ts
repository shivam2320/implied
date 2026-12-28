import closeWithGrace from 'close-with-grace';
import { logger } from '../lib/logger.js';
import { prisma } from '../lib/prisma.js';
import { closeRedis } from '../lib/redis.js';
import { createIngestionWorker } from './workers/ingestion.worker.js';
import { createAnalyticsWorker } from './workers/analytics.worker.js';
import { createOptionsWorker } from './workers/options.worker.js';
import { registerSchedules } from './scheduler.js';
import { closeQueues } from './queues.js';
import { startChainlinkTwapCollector } from '../ingestion/chainlinkTwap.collector.js';
import { config } from '../config/index.js';

/**
 * Worker process entrypoint. Runs the BullMQ workers + the scheduler.
 * Queue cycles are globally single-flight. Keep one worker initially; extra
 * replicas must disable CHAINLINK_TWAP_ENABLED to avoid duplicate RTDS collectors.
 */
async function main(): Promise<void> {
  const chainlinkTwapCollector = config.ingestion.chainlinkTwapEnabled ? startChainlinkTwapCollector() : null;

  const ingestionWorker = await createIngestionWorker();
  const analyticsWorker = await createAnalyticsWorker();
  const optionsWorker = await createOptionsWorker();

  await registerSchedules();

  // Schedulers provide initial work; restarting a replica must not add full cycles.

  logger.info('implied worker started');

  closeWithGrace({ delay: 60_000 }, async () => {
    logger.info('shutting down worker...');
    chainlinkTwapCollector?.close();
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
