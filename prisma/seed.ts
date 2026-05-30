import { prisma } from '../src/lib/prisma.js';
import { logger } from '../src/lib/logger.js';
import { generateApiKey, sha256 } from '../src/lib/crypto.js';
import { runIngestionCycle } from '../src/ingestion/ingestion.service.js';
import { runAllAnalytics } from '../src/analytics/analytics.service.js';
import { runNarratives } from '../src/analytics/narrative.engine.js';
import { generateSignals } from '../src/signals/signal.generator.js';
import { closeRedis } from '../src/lib/redis.js';

/**
 * Seed: provisions a demo institutional API key and warms the database with
 * several ingestion cycles + a full analytics/signal pass, so the API returns
 * meaningful data immediately after `pnpm seed`.
 */
async function main(): Promise<void> {
  // 1. Demo API key (idempotent on label).
  const existing = await prisma.apiKey.findFirst({ where: { label: 'seed-institutional' } });
  if (!existing) {
    const key = generateApiKey();
    await prisma.apiKey.create({
      data: {
        keyHash: sha256(key),
        label: 'seed-institutional',
        tier: 'INSTITUTIONAL',
        rateLimitPerMin: 1_000,
      },
    });
    logger.info({ apiKey: key }, '🔑 created demo API key (store it — shown once)');
  } else {
    logger.info('demo API key already present; skipping');
  }

  // 2. Run several ingestion cycles so snapshots form a usable time-series.
  logger.info('warming markets with ingestion cycles...');
  for (let i = 0; i < 8; i++) {
    await runIngestionCycle();
  }

  // 3. Full analytics + narratives + signals pass.
  logger.info('computing analytics, narratives and signals...');
  const bundles = await runAllAnalytics();
  const narratives = await runNarratives();
  const signals = await generateSignals(bundles, narratives);

  logger.info(
    { assets: bundles.length, narratives: narratives.length, signals },
    '✅ seed complete',
  );
}

main()
  .catch((err) => {
    logger.fatal({ err }, 'seed failed');
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
    await closeRedis();
  });
