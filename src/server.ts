import closeWithGrace from 'close-with-grace';
import { buildApp } from './app.js';
import { config } from './config/index.js';
import { logger } from './lib/logger.js';
import { prisma } from './lib/prisma.js';
import { closeRedis } from './lib/redis.js';
import { closeQueues } from './queue/queues.js';

/**
 * API server entrypoint. The analytics/ingestion pipeline runs in a separate
 * worker process (`worker.entry.ts`); this process only serves HTTP + WebSocket.
 */
async function main(): Promise<void> {
  const app = await buildApp();

  await app.listen({ host: config.server.host, port: config.server.port });
  logger.info(
    { url: `http://${config.server.host}:${config.server.port}`, docs: '/docs', ws: '/ws/stream' },
    'implied API listening',
  );

  closeWithGrace({ delay: 10_000 }, async ({ err }) => {
    if (err) logger.error({ err }, 'shutting down due to error');
    else logger.info('shutting down API...');
    await app.close();
    await closeQueues();
    await prisma.$disconnect();
    await closeRedis();
  });
}

main().catch((err) => {
  logger.fatal({ err }, 'API failed to start');
  process.exit(1);
});
