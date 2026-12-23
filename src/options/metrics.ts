import type { FastifyInstance } from 'fastify';
import { config } from '../config/index.js';
import { getOptionsMonitoring } from './monitoring.js';

/** Refresh before serialization so every gauge describes the same completed sample. */
export function registerOptionsMetrics(app: {
  metrics: FastifyInstance['metrics'];
  addHook(name: 'onRequest', hook: (request: { routeOptions: { url?: string } }) => Promise<void>): unknown;
}, read = getOptionsMonitoring) {
  const { client } = app.metrics;
  const gauge = (name: string, help: string, labelNames: string[] = []) =>
    (client.register.getSingleMetric(name) as InstanceType<typeof client.Gauge> | undefined) ??
    new client.Gauge({ name, help, labelNames });
  const up = gauge('implied_options_monitoring_up', 'Whether options telemetry could be sampled.');
  const enabled = gauge('implied_options_collection_enabled', 'Whether collection is configured for this asset.', ['asset']);
  const overdue = gauge('implied_options_collection_overdue', 'Supported source has unknown or overdue collection.', ['asset', 'source']);
  const failed = gauge('implied_options_collection_failed', 'Latest source outcome is unavailable, rejected or error.', ['asset', 'source']);
  const fresh = gauge('implied_options_fresh_series', 'Number of fresh usable exact-expiry settlement series.', ['asset', 'source']);
  const paused = gauge('implied_options_queue_paused', 'Whether the shared options queue is paused.');
  const waiting = gauge('implied_options_queue_waiting_age_seconds', 'Head waiting job age since original eligibility, including retry history.');
  const active = gauge('implied_options_queue_active_seconds', 'Elapsed time of the sampled active options job.');
  const series = [enabled, overdue, failed, fresh, paused, waiting, active];
  let pending: Promise<Awaited<ReturnType<typeof getOptionsMonitoring>>[]> | undefined;
  let refreshedAt = 0;
  app.addHook('onRequest', async (request) => {
    if (request.routeOptions.url !== '/metrics' || Date.now() - refreshedAt < 10_000) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // A timed-out dependency read stays single-flight until it settles.
      if (!pending) {
        pending = Promise.all(config.options.assets.map((asset) => read(asset)));
        void pending.finally(() => { pending = undefined; }).catch(() => {});
      }
      const samples = await Promise.race([
        pending,
        new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error('Telemetry deadline')), 5_000); }),
      ]);
      series.forEach((metric) => metric.reset());
      up.set(1);
      for (const sample of samples) {
        enabled.set({ asset: sample.asset }, sample.enabled ? 1 : 0);
        for (const source of sample.sources) {
          if (!source.supported) continue;
          const labels = { asset: sample.asset, source: source.source };
          overdue.set(labels, ['unknown', 'overdue'].includes(source.collection_state) ? 1 : 0);
          failed.set(labels, ['unavailable', 'error', 'rejected'].includes(source.last_outcome ?? '') ? 1 : 0);
          fresh.set(labels, source.fresh_expiries);
        }
      }
      if (samples[0]) {
        paused.set(samples[0].queue.paused ? 1 : 0);
        waiting.set((samples[0].queue.oldest_waiting_age_ms ?? 0) / 1_000);
        active.set((samples[0].queue.active_elapsed_ms ?? 0) / 1_000);
      }
    } catch {
      series.forEach((metric) => metric.reset());
      up.set(0);
    } finally {
      if (timer) clearTimeout(timer);
      refreshedAt = Date.now();
    }
  });
}
