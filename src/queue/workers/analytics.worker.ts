import { Worker } from 'bullmq';
import { bullConnection, QUEUE_NAMES } from '../connection.js';
import { logger } from '../../lib/logger.js';
import { runAllAnalytics, publishRegimeIfChanged } from '../../analytics/analytics.service.js';
import { runSentimentCoreCycle } from '../../modules/insights/sentimentCore.service.js';
import { evaluatePendingFits, evaluatePendingLevels } from '../../modules/insights/modelHealth.service.js';
import { runNarratives } from '../../analytics/narrative.engine.js';
import { runOptionsDistributionCycle } from '../../options/options.service.js';

/**
 * Processes analytics jobs. Each job runs the full derived-intelligence pipeline:
 *   1. per-asset analytics (expected price, volatility, sentiment, breakout,
 *      divergence detection)
 *   2. narrative aggregation
 *   3. persist descriptive analytics for API/dashboard consumers
 *
 * Run as a single-flight worker so analytics never overlap and double-write.
 */
export function createAnalyticsWorker(): Worker {
  const worker = new Worker(
    QUEUE_NAMES.analytics,
    async () => {
      const assets = await runAllAnalytics();
      try {
        await runOptionsDistributionCycle();
      } catch (err) {
        logger.error({ err }, 'options distribution cycle failed (non-fatal)');
      }
      const narratives = await runNarratives();
      await publishRegimeIfChanged();
      // Exact-settlement distribution core (including raw fit diagnostics) —
      // isolated so a failure here never affects the classic analytics pipeline.
      try {
        await runSentimentCoreCycle();
        // Score any fits + declared levels whose horizon has now elapsed.
        await evaluatePendingFits();
        await evaluatePendingLevels();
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
  worker.on('completed', (job) => logger.debug({ jobId: job.id }, 'analytics job completed'));
  return worker;
}
