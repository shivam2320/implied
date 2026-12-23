import assert from 'node:assert/strict';
import { z } from 'zod';
import { distributionResponse, historyResponse, probabilityResponse } from '../../src/intelligence/response.schema.js';
import { MAX_QUOTE_AGE_MS, optionsSurvival } from '../../src/options/distribution.js';

const sources = ['deribit', 'derive', 'delta-india', 'delta-global', 'paradex'] as const;
const latestSchema = z.object({ data: z.object({
  distributions: z.array(z.object({
    id: z.string(), source: z.enum(sources), asset: z.literal('BTC'),
    expires_at: z.string().datetime(), observed_at: z.string().datetime(),
    recorded_at: z.string().datetime().nullable(), model_version: z.string(),
    settlement_reference: z.string(), spot: z.number().finite().positive(),
    availability: z.enum(['available', 'stale']), quality_flags: z.array(z.string()),
  })),
}) });

export interface AcceptanceSettings {
  url: string;
  apiKey: string;
  source?: typeof sources[number];
  expiresAt?: string;
}

export function validateAcceptanceSettings(settings: AcceptanceSettings) {
  const url = new URL(settings.url);
  assert.ok(url.protocol === 'https:' || (url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)),
    'Use HTTPS, or HTTP on loopback for a local check.');
  assert.ok(!url.username && !url.password && !url.search && !url.hash && url.pathname === '/',
    'Use an API origin without credentials, path, query or fragment.');
  assert.ok(settings.apiKey.trim(), 'An API key is required.');
  const source = z.enum(sources).parse(settings.source ?? 'deribit');
  if (settings.expiresAt) z.string().datetime({ offset: true }).parse(settings.expiresAt);
  return { ...settings, url: url.origin, source };
}

/** Read-only API probe. A pass covers these checks, not the full hosted release gate. */
export async function runApiAcceptance(settings: AcceptanceSettings, fetcher: typeof fetch = fetch) {
  const config = validateAcceptanceSettings(settings);
  const checks: Array<{ name: string; status: 'passed' | 'failed' }> = [];
  const requests: Array<{ check: string; status: number | null; duration_ms: number }> = [];
  let selected: null | { id: string; expires_at: string; model_version: string; as_of: string; quality_flags: string[] } = null;
  let activeCheck = '';
  const started = new Date();
  async function get(path: string, key: string | null = config.apiKey) {
    const at = performance.now();
    let status: number | null = null;
    try {
      const response = await fetcher(`${config.url}${path}`, {
        method: 'GET', redirect: 'error', signal: AbortSignal.timeout(15_000),
        headers: key === null ? { accept: 'application/json' } : { accept: 'application/json', 'x-api-key': key },
      });
      status = response.status;
      const body: unknown = await response.json();
      return { status, body };
    } finally {
      requests.push({ check: activeCheck, status, duration_ms: Math.round(performance.now() - at) });
    }
  }
  async function step<T>(name: string, action: () => Promise<T>) {
    activeCheck = name;
    try {
      const result = await action();
      checks.push({ name, status: 'passed' });
      return result;
    } catch {
      // Do not persist raw response/error text, headers or credentials.
      checks.push({ name, status: 'failed' });
      throw new Error('Acceptance check failed');
    }
  }
  const root = '/v1/intelligence/BTC/distributions';
  const latestPath = `/v1/assets/BTC/options-distributions?${new URLSearchParams({
    source: config.source, ...(config.expiresAt ? { expires_at: config.expiresAt } : {}),
  })}`;
  let passed = false;
  try {
    await step('public_health_and_readiness', async () => {
      const health = await get('/health', null);
      assert.equal(health.status, 200);
      z.object({ status: z.literal('ok'), ts: z.string().datetime() }).parse(health.body);
      const readiness = await get('/ready', null);
      assert.equal(readiness.status, 200);
      const ready = z.object({ ready: z.literal(true), checks: z.record(z.string(), z.boolean()) }).parse(readiness.body);
      for (const name of ['postgres', 'redis', 'distribution_schema', 'options_collection_schema', 'pilot_schema']) {
        assert.equal(ready.checks[name], true);
      }
    });
    await step('credentials_required', async () => {
      for (const key of [null, 'implied-acceptance-intentionally-invalid']) {
        const result = await get(latestPath, key);
        assert.equal(result.status, 401);
        z.object({ error: z.object({ code: z.literal('UNAUTHORIZED') }) }).parse(result.body);
      }
    });
    const snapshot = await step('fresh_authenticated_snapshot', async () => {
      const result = await get(latestPath);
      assert.equal(result.status, 200);
      const candidates = latestSchema.parse(result.body).data.distributions;
      const chosen = candidates.find((row) => row.availability === 'available' && row.recorded_at !== null);
      assert.ok(chosen, 'A fresh, recorded snapshot is required');
      assert.equal(chosen.source, config.source);
      assert.ok(!chosen.quality_flags.includes('stale'));
      if (config.expiresAt) assert.equal(Date.parse(chosen.expires_at), Date.parse(config.expiresAt));
      return chosen;
    });
    const cutoff = await step('server_time_cutoff', async () => {
      const result = await get('/health', null);
      assert.equal(result.status, 200);
      const { ts } = z.object({ ts: z.string().datetime() }).parse(result.body);
      assert.ok(Date.parse(snapshot.observed_at) <= Date.parse(ts));
      assert.ok(Date.parse(ts) - Date.parse(snapshot.observed_at) <= MAX_QUOTE_AGE_MS);
      assert.ok(Date.parse(snapshot.recorded_at!) <= Date.parse(ts));
      assert.ok(Date.parse(snapshot.expires_at) > Date.parse(ts));
      return ts;
    });
    selected = { id: snapshot.id, expires_at: snapshot.expires_at, model_version: snapshot.model_version,
      as_of: cutoff, quality_flags: snapshot.quality_flags };
    const query = new URLSearchParams({ as_of: cutoff });
    const idPath = `${root}/${encodeURIComponent(snapshot.id)}`;
    const historical = await step('fixed_cutoff_snapshot', async () => {
      const result = await get(`${idPath}?${query}`);
      assert.equal(result.status, 200);
      const data = z.object({ data: distributionResponse }).parse(result.body).data;
      assert.equal(data.id, snapshot.id);
      assert.equal(data.source, config.source);
      assert.equal(data.expires_at, snapshot.expires_at);
      assert.equal(data.settlement_reference, snapshot.settlement_reference);
      assert.equal(data.model_version, snapshot.model_version);
      assert.equal(data.observed_at, snapshot.observed_at);
      assert.equal(data.recorded_at, snapshot.recorded_at);
      assert.equal(data.quality.usable, true);
      assert.equal(data.measure, 'risk_neutral');
      assert.equal(data.distribution.family, 'positive_lognormal_basis');
      assert.ok(!data.quality.flags.includes('stale'));
      return data;
    });
    await step('exact_series_history', async () => {
      const result = await get(`${root}?${new URLSearchParams({
        source: config.source, expires_at: snapshot.expires_at, model_version: snapshot.model_version, as_of: cutoff, limit: '100',
      })}`);
      assert.equal(result.status, 200);
      const page = z.object({ data: historyResponse }).parse(result.body).data;
      assert.equal(page.as_of, cutoff);
      assert.ok(page.distributions.length > 0);
      for (const row of page.distributions) {
        assert.equal(row.source, config.source);
        assert.equal(row.expires_at, snapshot.expires_at);
        assert.equal(row.model_version, snapshot.model_version);
        assert.ok(row.recorded_at && Date.parse(row.recorded_at) <= Date.parse(cutoff));
        assert.ok(Date.parse(row.observed_at) <= Date.parse(cutoff));
      }
      // Reproducibility is pinned to an ID, not a mutable latest-series selection.
      const again = await get(`${idPath}?${query}`);
      assert.equal(again.status, 200);
      assert.deepEqual(z.object({ data: distributionResponse }).parse(again.body).data, historical);
    });
    await step('probability_reproducibility_and_complement', async () => {
      const responseSchema = z.object({ data: probabilityResponse.extend({
        schema_version: z.literal('1'), as_of: z.string().datetime(),
      }) });
      async function threshold(operator: 'gt' | 'lte') {
        const result = await get(`${idPath}/probability?${new URLSearchParams({
          as_of: cutoff, threshold: String(snapshot.spot), operator,
        })}`);
        assert.equal(result.status, 200);
        const data = responseSchema.parse(result.body).data;
        assert.equal(data.distribution_id, snapshot.id);
        assert.equal(data.as_of, cutoff);
        assert.equal(data.operator, operator);
        assert.equal(data.threshold, snapshot.spot);
        assert.equal(data.source, config.source);
        assert.equal(data.expires_at, snapshot.expires_at);
        assert.equal(data.model_version, snapshot.model_version);
        return data;
      }
      const above = await threshold('gt'), below = await threshold('lte');
      assert.ok(Math.abs(above.probability + below.probability - 1) < 1e-10);
      assert.equal(historical.distribution.family, 'positive_lognormal_basis');
      if (historical.distribution.family === 'positive_lognormal_basis') {
        assert.ok(Math.abs(above.probability - optionsSurvival(snapshot.spot, historical.distribution.components)) < 1e-10);
      }
      assert.deepEqual(await threshold('gt'), above);
    });
    await step('collection_evidence', async () => {
      const result = await get(`/v1/assets/BTC/options-collection?${new URLSearchParams({
        source: config.source, scope: 'source', limit: '10',
      })}`);
      assert.equal(result.status, 200);
      const data = z.object({ data: z.object({ attempts: z.array(z.object({
        source: z.string(), scope: z.string(), status: z.string(), recorded_at: z.string().datetime(),
      })) }) }).parse(result.body).data;
      assert.ok(data.attempts.some((row) => row.source === config.source && row.scope === 'source' &&
        ['accepted', 'partial'].includes(row.status)));
    });
    await step('operational_monitoring', async () => {
      const result = await get('/v1/assets/BTC/options-monitoring');
      assert.equal(result.status, 200);
      const data = z.object({ data: z.object({
        enabled: z.literal(true), sources: z.array(z.object({
          source: z.string(), data_status: z.string(), collection_state: z.string(), fresh_expiries: z.number(),
          last_outcome: z.string().nullable(),
        })), queue: z.object({ paused: z.literal(false) }),
      }) }).parse(result.body).data;
      const source = data.sources.find((row) => row.source === config.source);
      assert.ok(source && source.collection_state === 'recent' && source.data_status === 'available' && source.fresh_expiries > 0);
      assert.ok(source.last_outcome && ['accepted', 'partial'].includes(source.last_outcome));
    });
    await step('invalid_query_rejected', async () => {
      const result = await get(`${idPath}/probability?${new URLSearchParams({ as_of: cutoff, threshold: '-1', operator: 'gt' })}`);
      assert.equal(result.status, 400);
      z.object({ error: z.object({ code: z.literal('VALIDATION_ERROR') }) }).parse(result.body);
    });
    passed = true;
  } catch {
    // Return a sanitized failure report, including checks completed before failure.
  }
  return {
    status: passed ? 'passed' as const : 'failed' as const, scope: 'read_only_api_acceptance',
    origin: config.url, source: config.source, started_at: started.toISOString(), completed_at: new Date().toISOString(),
    selected, checks, requests,
    not_checked: ['forced_stale_or_outage_behavior', 'worker_restart_recovery', 'hosted_backup_restore',
      'alert_delivery', 'load_capacity', 'agreed_service_targets'],
  };
}
