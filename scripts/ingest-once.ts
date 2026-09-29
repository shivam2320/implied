import { logger } from '../src/lib/logger.js';
import { prisma } from '../src/lib/prisma.js';
import { closeRedis } from '../src/lib/redis.js';
import { runIngestionCycle } from '../src/ingestion/ingestion.service.js';
import { runAllAnalytics, publishRegimeIfChanged } from '../src/analytics/analytics.service.js';
import { runNarratives } from '../src/analytics/narrative.engine.js';

/**
 * One-shot pipeline runner — handy for local dev / CI without standing up the
 * BullMQ worker. Runs N ingestion cycles, then descriptive analytics.
 */
const CYCLES = Number(process.argv[2] ?? 5);

async function main(): Promise<void> {
  for (let i = 0; i < CYCLES; i++) {
    const stats = await runIngestionCycle();
    logger.info({ cycle: i + 1, ...stats }, 'ingest cycle');
  }
  const assets = await runAllAnalytics();
  const narratives = await runNarratives();
  await publishRegimeIfChanged();
  logger.info({ assets, narratives: narratives.length }, 'pipeline done');
}

main()
  .catch((err) => {
    logger.fatal({ err }, 'ingest-once failed');
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await closeRedis();
  });
