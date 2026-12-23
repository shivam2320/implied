import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NextRequest } from 'next/server';
import { GET } from '../app/api/terminal/route';

test('reference proxy keeps the key server-side and pins a bounded Deribit history request', async () => {
  const original = fetch, key = process.env.IMPLIED_TERMINAL_API_KEY, origin = process.env.IMPLIED_TERMINAL_API_URL;
  process.env.IMPLIED_TERMINAL_API_KEY = 'private-fixture-key';
  process.env.IMPLIED_TERMINAL_API_URL = 'http://127.0.0.1:4000';
  let target: URL | undefined;
  globalThis.fetch = async (url, init) => {
    target = new URL(String(url));
    assert.equal(new Headers(init?.headers).get('x-api-key'), 'private-fixture-key');
    assert.equal(init?.redirect, 'error');
    return new Response(JSON.stringify({ data: { distributions: [] } }));
  };
  try {
    const request = new NextRequest('http://localhost/api/terminal?' + new URLSearchParams({
      mode: 'snapshot', expiry: '2027-01-01T00:00:00.000Z', model: 'model-v1',
    }));
    const response = await GET(request);
    assert.equal(response.status, 200);
    assert.equal(target!.searchParams.get('source'), 'deribit');
    assert.equal(target!.searchParams.get('model_version'), 'model-v1');
    assert.equal(target!.searchParams.get('limit'), '1');
    assert.ok(!(await response.text()).includes('private-fixture-key'));
    assert.equal(response.headers.get('cache-control'), 'private, no-store');
  } finally {
    globalThis.fetch = original;
    if (key === undefined) delete process.env.IMPLIED_TERMINAL_API_KEY; else process.env.IMPLIED_TERMINAL_API_KEY = key;
    if (origin === undefined) delete process.env.IMPLIED_TERMINAL_API_URL; else process.env.IMPLIED_TERMINAL_API_URL = origin;
  }
});
test('reference proxy refuses arbitrary routes and does not substitute data on upstream failure', async () => {
  const original = fetch, key = process.env.IMPLIED_TERMINAL_API_KEY;
  process.env.IMPLIED_TERMINAL_API_KEY = 'private-fixture-key';
  globalThis.fetch = async () => new Response(JSON.stringify({ password: 'private upstream error' }), { status: 503 });
  try {
    assert.equal((await GET(new NextRequest('http://localhost/api/terminal?mode=anything'))).status, 400);
    const response = await GET(new NextRequest('http://localhost/api/terminal?mode=candles'));
    assert.equal(response.status, 503);
    assert.ok(!(await response.text()).includes('private upstream error'));
  } finally {
    globalThis.fetch = original;
    if (key === undefined) delete process.env.IMPLIED_TERMINAL_API_KEY; else process.env.IMPLIED_TERMINAL_API_KEY = key;
  }
});
