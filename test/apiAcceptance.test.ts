import { test } from 'node:test';
import assert from 'node:assert/strict';
import { runApiAcceptance, validateAcceptanceSettings } from '../scripts/lib/api-acceptance.js';

const settings = { url: 'https://api.example.test', apiKey: 'secret-test-key' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
function basicFetch(overrides: (path: string, init?: RequestInit) => Response): typeof fetch {
  return async (url, init) => {
    assert.equal(init?.method, 'GET');
    assert.equal(init?.redirect, 'error');
    const path = new URL(String(url)).pathname;
    if (path === '/health') return json({ status: 'ok', ts: new Date().toISOString() });
    if (path === '/ready') return json({ ready: true, checks: {
      postgres: true, redis: true, distribution_schema: true, options_collection_schema: true, pilot_schema: true,
    } });
    return overrides(path, init);
  };
}

test('acceptance rejects unsafe origins and invalid selectors before sending credentials', () => {
  for (const url of ['http://api.example.test', 'https://user:password@example.test', 'https://example.test/path',
    'https://example.test/?key=secret', 'https://example.test/#fragment', 'file:///etc/passwd']) {
    assert.throws(() => validateAcceptanceSettings({ ...settings, url }));
  }
  assert.throws(() => validateAcceptanceSettings({ ...settings, apiKey: '' }));
  assert.throws(() => validateAcceptanceSettings({ ...settings, expiresAt: 'tomorrow' }));
  assert.equal(validateAcceptanceSettings({ ...settings, url: 'http://127.0.0.1:3000' }).source, 'deribit');
});

test('acceptance detects authentication bypass without persisting response bodies or secrets', async () => {
  const report = await runApiAcceptance(settings, basicFetch(() => json({ secret: settings.apiKey })));
  assert.equal(report.status, 'failed');
  assert.deepEqual(report.checks.at(-1), { name: 'credentials_required', status: 'failed' });
  assert.ok(!JSON.stringify(report).includes(settings.apiKey));
  assert.ok(report.not_checked.includes('hosted_backup_restore'));
});

test('an authenticated but empty or stale latest surface cannot pass acceptance', async () => {
  for (const distributions of [[], [{
    id: 'old', source: 'deribit', asset: 'BTC', expires_at: new Date(Date.now() + 86400000).toISOString(),
    observed_at: new Date(Date.now() - 600000).toISOString(), recorded_at: new Date().toISOString(),
    model_version: 'test', settlement_reference: 'test', spot: 100, availability: 'stale', quality_flags: ['stale'],
  }]]) {
    const report = await runApiAcceptance(settings, basicFetch((_path, init) =>
      new Headers(init?.headers).get('x-api-key') === settings.apiKey ? json({ data: { distributions } }) :
        json({ error: { code: 'UNAUTHORIZED' } }, 401)));
    assert.equal(report.status, 'failed');
    assert.equal(report.checks.at(-1)?.name, 'fresh_authenticated_snapshot');
  }
});

test('network, redirect and malformed response failures produce sanitized failed evidence', async () => {
  for (const fetcher of [
    async () => { throw new Error(`network error ${settings.apiKey}`); },
    async () => new Response('not-json'),
    async () => new Response('', { status: 302, headers: { location: 'https://other.example.test' } }),
  ]) {
    const report = await runApiAcceptance(settings, fetcher as typeof fetch);
    assert.equal(report.status, 'failed');
    assert.equal(report.checks[0]?.name, 'public_health_and_readiness');
    assert.ok(!JSON.stringify(report).includes(settings.apiKey));
    assert.equal(report.requests.length, 1);
  }
});
