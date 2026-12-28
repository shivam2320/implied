import { test } from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import underPressure from '@fastify/under-pressure';
import { setTimeout } from 'node:timers/promises';
import { errorHandlerPlugin } from '../src/plugins/errorHandler.js';

test('resource pressure remains a retryable 503 and does not turn liveness into failure', async () => {
  const app = Fastify();
  await app.register(errorHandlerPlugin);
  await app.register(underPressure, { maxHeapUsedBytes: 1, sampleInterval: 1 });
  app.get('/work', async () => ({ ok: true }));
  app.get('/health', { config: { pressureHandler: () => undefined } }, async () => ({ ok: true }));
  try {
    await app.ready();
    await setTimeout(20); // Allow the real pressure sampler to observe heap usage.
    const response = await app.inject('/work');
    assert.equal(response.statusCode, 503);
    assert.equal(response.headers['retry-after'], '5');
    assert.equal(response.json().error.code, 'SERVICE_BUSY');
    assert.equal((await app.inject('/health')).statusCode, 200);
  } finally { await app.close(); }
});
