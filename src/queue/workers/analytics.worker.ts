import { Worker } from 'bullmq';
import { bullConnection, QUEUE_NAMES } from '../connection.js';
import { logger } from '../../lib/logger.js';
import { runAllAnalytics, publishRegimeIfChanged } from '../../analytics/analytics.service.js';
import { runSentimentCoreCycle } from '../../modules/insights/sentimentCore.service.js';
import { evaluatePendingFits, evaluatePendingLevels } from '../../modules/insights/modelHealth.service.js';
import { runNarratives } from '../../analytics/narrative.engine.js';
import { generateSignals } from '../../signals/signal.generator.js';
import { evaluateSignalOutcomes } from '../../signals/signal.performance.js';

/**
 * Processes analytics jobs. Each job runs the full derived-intelligence pipeline:
 *   1. per-asset analytics (expected price, volatility, sentiment, breakout,
 *      divergence detection)
 *   2. narrative aggregation
 *   3. signal generation from (1) + (2)
 *
 * Run as a single-flight worker so analytics never overlap and double-write.
 */
export function createAnalyticsWorker(): Worker {
  const worker = new Worker(
    QUEUE_NAMES.analytics,
    async () => {
      const bundles = await runAllAnalytics();
      const narratives = await runNarratives();
      const signalStats = await generateSignals(bundles, narratives);
      const outcomes = await evaluateSignalOutcomes();
      await publishRegimeIfChanged();
      // Experimental distribution-fitted sentiment core — isolated so a failure
      // here never affects the classic analytics pipeline above.
      try {
        await runSentimentCoreCycle();
        // Score any fits + declared levels whose horizon has now elapsed.
        await evaluatePendingFits();
        await evaluatePendingLevels();
      } catch (err) {
        logger.error({ err }, 'sentiment-core cycle failed (non-fatal)');
      }
      return {
        assets: bundles.length,
        narratives: narratives.length,
        signals: signalStats,
        outcomes,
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
