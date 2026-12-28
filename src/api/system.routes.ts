import type { FastifyInstance } from 'fastify';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';
import { enqueueIngestion, enqueueAnalytics } from '../queue/queues.js';
import { config } from '../config/index.js';

/** Health, readiness and operational endpoints. */
export async function systemRoutes(app: FastifyInstance): Promise<void> {
  app.get('/system/capabilities', async () => ({
    data: { profile: config.researchOnly ? 'btc-research' : 'full',
      history_retention_days: config.retention.enabled ? config.retention.days : null,
      saved_findings_expire: false, automatic_retention: config.retention.enabled },
  }));
  // Liveness — public, never touches dependencies.
  app.get('/health', { config: { public: true, pressureHandler: () => undefined }, schema: { tags: ['system'] } }, async () => ({
    status: 'ok',
    service: 'implied',
    ts: new Date().toISOString(),
  }));

  // Readiness — verifies DB + Redis connectivity. Public for load balancers.
  app.get('/ready', { config: { public: true }, schema: { tags: ['system'] } }, async (_req, reply) => {
    const checks: Record<string, boolean> = {};
    try {
      await prisma.$queryRaw`SELECT 1`;
      checks.postgres = true;
    } catch {
      checks.postgres = false;
    }
    try {
      await prisma.$queryRaw`SELECT "recordedAt" FROM "OptionsDistributionSnapshot" LIMIT 0`;
      await prisma.$queryRaw`SELECT "recordedAt" FROM "ImpliedDistributionSnapshot" LIMIT 0`;
      checks.distribution_schema = true;
    } catch {
      checks.distribution_schema = false;
    }
    try {
      await prisma.$queryRaw`SELECT "cycleId", "status" FROM "OptionsCollectionAttempt" LIMIT 0`;
      checks.options_collection_schema = true;
    } catch {
      checks.options_collection_schema = false;
    }
    try {
      await prisma.$queryRaw`SELECT "id" FROM "PilotMonitor" LIMIT 0`;
      await prisma.$queryRaw`SELECT "expiresAt" FROM "ApiKey" LIMIT 0`;
      checks.pilot_schema = true;
    } catch {
      checks.pilot_schema = false;
    }
    try {
      await prisma.$queryRaw`SELECT "id", "ownerKeyId", "createdAt", "payload" FROM "ResearchFinding" LIMIT 0`;
      checks.research_schema = true;
    } catch {
      checks.research_schema = false;
    }
    try {
      checks.redis = (await redis.ping()) === 'PONG';
    } catch {
      checks.redis = false;
    }
    const ready = Object.values(checks).every(Boolean);
    return reply.status(ready ? 200 : 503).send({ ready, checks });
  });

  // Operational: trigger an on-demand ingestion / analytics cycle.
  // Enable only on a private operator deployment, never on a customer-facing API.
  if (!config.operationsEnabled) return;
  app.post('/system/ingest', { config: { tier: 'INSTITUTIONAL' }, schema: { tags: ['system'], summary: 'Trigger an ingestion cycle' } }, async () => {
    await enqueueIngestion();
    return { enqueued: 'ingestion' };
  });

  app.post('/system/recompute', { config: { tier: 'INSTITUTIONAL' }, schema: { tags: ['system'], summary: 'Trigger a descriptive analytics cycle' } }, async () => {
    await enqueueAnalytics();
    return { enqueued: 'analytics' };
  });
}
