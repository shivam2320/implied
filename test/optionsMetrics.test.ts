import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import metrics from 'fastify-metrics';
import { registerOptionsMetrics } from '../src/options/metrics.js';
import { config } from '../src/config/index.js';
import type { getOptionsMonitoring } from '../src/options/monitoring.js';

test('Prometheus options gauges use one completed sample and remove obsolete healthy data on failure', async (t) => {
  const assets = config.options.assets;
  config.options.assets = ['BTC'];
  const app = Fastify();
  await app.register(metrics.default, { endpoint: '/metrics' });
  let calls = 0, fail = false;
  registerOptionsMetrics(app, async () => {
    calls++;
    if (fail) throw new Error('storage private detail');
    return {
      asset: 'BTC', enabled: true, sources: [
        { source: 'deribit', supported: true, collection_state: 'recent', last_outcome: 'accepted', fresh_expiries: 2 },
        { source: 'derive', supported: true, collection_state: 'overdue', last_outcome: 'unavailable', fresh_expiries: 0 },
        { source: 'paradex', supported: false, collection_state: 'unsupported', last_outcome: null, fresh_expiries: 0 },
      ], queue: { paused: false, oldest_waiting_age_ms: 12_000, active_elapsed_ms: null },
    } as Awaited<ReturnType<typeof getOptionsMonitoring>>;
  });
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  try {
    const response = await app.inject('/metrics');
    assert.equal(response.statusCode, 200);
    assert.match(response.body, /implied_options_monitoring_up 1/);
    assert.match(response.body, /implied_options_fresh_series\{asset="BTC",source="deribit"\} 2/);
    assert.match(response.body, /implied_options_collection_overdue\{asset="BTC",source="derive"\} 1/);
    assert.match(response.body, /implied_options_queue_waiting_age_seconds 12/);
    assert.ok(!response.body.includes('source="paradex"'));
    await app.inject('/metrics');
    assert.equal(calls, 1);
    fail = true;
    t.mock.timers.tick(10_001);
    const failed = await app.inject('/metrics');
    assert.match(failed.body, /implied_options_monitoring_up 0/);
    assert.ok(!failed.body.includes('source="deribit"'));
    assert.ok(!failed.body.includes('storage private detail'));
    fail = false;
    t.mock.timers.tick(10_001);
    assert.match((await app.inject('/metrics')).body, /implied_options_monitoring_up 1/);
  } finally { t.mock.timers.reset(); config.options.assets = assets; await app.close(); }
});
