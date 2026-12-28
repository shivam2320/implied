import { Worker } from 'bullmq';
import { bullConnection, QUEUE_NAMES } from '../connection.js';
import { logger } from '../../lib/logger.js';
import { runAllAnalytics, publishRegimeIfChanged } from '../../analytics/analytics.service.js';
import { runSentimentCoreCycle } from '../../modules/insights/sentimentCore.service.js';
import { evaluatePendingFits, evaluatePendingLevels } from '../../modules/insights/modelHealth.service.js';
import { runNarratives } from '../../analytics/narrative.engine.js';
import { analyticsQueue, JOB } from '../queues.js';
import { config } from '../../config/index.js';
import { checkStorageBudget, pruneHistory } from '../../lib/retention.js';

/**
 * Processes analytics jobs. Each job runs the full derived-intelligence pipeline:
 *   1. per-asset analytics (expected price, volatility, sentiment, breakout,
 *      divergence detection)
 *   2. narrative aggregation
 *   3. persist descriptive analytics for API/dashboard consumers
 *
 * Run as a single-flight worker so analytics never overlap and double-write.
 */
export async function createAnalyticsWorker(): Promise<Worker> {
  await analyticsQueue.setGlobalConcurrency(1);
  const worker = new Worker(
    QUEUE_NAMES.analytics,
    async job => {
      if (job.name === JOB.pruneHistory) return config.retention.enabled ? pruneHistory(new Date(), true) : null;
      await checkStorageBudget();
      const assets = config.researchOnly ? 0 : await runAllAnalytics();
      const narratives = config.researchOnly ? [] : await runNarratives();
      if (!config.researchOnly) await publishRegimeIfChanged();
      // Exact-settlement distribution core (including raw fit diagnostics) —
      // isolated so a failure here never affects the classic analytics pipeline.
      try {
        await runSentimentCoreCycle();
        // Score any fits + declared levels whose horizon has now elapsed.
        if (!config.researchOnly) {
          await evaluatePendingFits();
          await evaluatePendingLevels();
        }
      } catch (err) {
        logger.error({ err }, 'sentiment-core cycle failed (non-fatal)');
      }
      return {
        assets,
        narratives: narratives.length,
      };
    },
    {
      connection: bullConnection,
      concurrency: 1,
    },
  );

  worker.on('failed', (job, err) => logger.error({ jobId: job?.id, err }, 'analytics job failed'));
  worker.on('error', err => logger.error({ err }, 'analytics worker connection error'));
  worker.on('completed', (job) => logger.debug({ jobId: job.id }, 'analytics job completed'));
  return worker;
}
