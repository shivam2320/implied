import { after, before, test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { QueueEvents, type Worker } from 'bullmq';

const database = new URL(process.env.DATABASE_URL ?? 'postgresql://invalid/invalid');
if (process.env.IMPLIED_INTEGRATION_TEST !== '1' || !database.pathname.endsWith('_test') ||
    !['localhost', '127.0.0.1'].includes(database.hostname)) {
  throw new Error('Explicit local *_test database required.');
}
if (!process.env.REDIS_URL || !['localhost', '127.0.0.1'].includes(new URL(process.env.REDIS_URL).hostname)) {
  throw new Error('Explicit local test Redis required.');
}
process.env.OPTIONS_ENABLED = 'true';
process.env.OPTIONS_ASSETS = 'BTC';
process.env.NODE_ENV = 'test';

// Give this suite exclusive queues without flushing or touching other Redis data.
const { QUEUE_NAMES, bullConnection } = await import('../src/queue/connection.js');
const prefix = `options-test-${randomUUID()}`;
Object.assign(QUEUE_NAMES, { options: `${prefix}-options`, analytics: `${prefix}-analytics`, ingestion: `${prefix}-ingestion` });
const { config } = await import('../src/config/index.js');
const { optionsQueue, analyticsQueue, ingestionQueue, JOB, enqueueOptions, closeQueues } = await import('../src/queue/queues.js');
const { registerOptionsSchedule, registerSchedules } = await import('../src/queue/scheduler.js');
const { createOptionsWorker } = await import('../src/queue/workers/options.worker.js');
const { createAnalyticsWorker } = await import('../src/queue/workers/analytics.worker.js');
const { OptionsExchangeClient } = await import('../src/options/exchanges.js');
const { prisma } = await import('../src/lib/prisma.js');
const events = new QueueEvents(QUEUE_NAMES.options, { connection: bullConnection });
const analyticsEvents = new QueueEvents(QUEUE_NAMES.analytics, { connection: bullConnection });
const workers: Worker[] = [];
const recordAttempt = prisma.optionsCollectionAttempt.createMany;
const transaction = prisma.$transaction;

before(async () => {
  await Promise.all([events.waitUntilReady(), analyticsEvents.waitUntilReady()]);
  // No live exchange calls or production database writes in worker integration tests.
  for (const venue of ['deribit', 'delta', 'derive', 'paradex'] as const) {
    mock.method(OptionsExchangeClient.prototype, venue, async () => []);
  }
  prisma.$transaction = (async (fn: (tx: typeof prisma) => Promise<unknown>) => fn(prisma)) as typeof transaction;
  prisma.optionsCollectionAttempt.createMany = (async () => ({ count: 1 })) as typeof recordAttempt;
});

after(async () => {
  await Promise.all(workers.map((worker) => worker.close()));
  await Promise.all([events.close(), analyticsEvents.close()]);
  for (const queue of [optionsQueue, analyticsQueue, ingestionQueue]) await queue.obliterate({ force: true });
  await closeQueues();
  prisma.optionsCollectionAttempt.createMany = recordAttempt;
  prisma.$transaction = transaction;
  await prisma.$disconnect();
  await (await import('../src/lib/redis.js')).closeRedis();
  mock.restoreAll();
});

test('options schedule is singular, updates cadence, and is removed when disabled', { timeout: 10_000 }, async () => {
  const interval = config.options.intervalMs;
  try {
    await registerOptionsSchedule();
    await registerOptionsSchedule();
    assert.equal(await optionsQueue.getJobSchedulersCount(), 1);
    const [schedule] = await optionsQueue.getJobSchedulers();
    assert.equal(schedule!.name, JOB.collectOptions);
    assert.equal(Number(schedule!.every), interval);
    config.options.intervalMs = interval * 2;
    await registerOptionsSchedule();
    const changed = await optionsQueue.getJobSchedulers();
    assert.equal(changed.length, 1);
    assert.equal(Number(changed[0]!.every), interval * 2);
    assert.equal(await analyticsQueue.getJobSchedulersCount(), 0);

    config.options.enabled = false;
    await registerOptionsSchedule();
    assert.equal(await optionsQueue.getJobSchedulersCount(), 0);
    await optionsQueue.drain(true);
    await enqueueOptions();
    assert.equal(await optionsQueue.count(), 0);
  } finally {
    config.options.enabled = true;
    config.options.intervalMs = interval;
    // Remove scheduled work before testing individual jobs.
    await optionsQueue.removeJobScheduler('options-distributions');
    await optionsQueue.drain(true);
  }
});

test('startup enqueue is options-only and retains retry/backoff defaults', { timeout: 10_000 }, async () => {
  await enqueueOptions();
  await enqueueOptions();
  const jobs = await optionsQueue.getJobs(['waiting']);
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0]!.name, JOB.collectOptions);
  assert.equal(jobs[0]!.opts.attempts, 3);
  assert.deepEqual(jobs[0]!.opts.backoff, { type: 'exponential', delay: 2_000 });
  assert.equal(await analyticsQueue.count(), 0);
  await optionsQueue.drain(true);
});

test('all schedules replace legacy cadence without accumulating repeat work', async () => {
  const original = config.ingestion.pollIntervalMs;
  try {
    await ingestionQueue.add(JOB.pollMarkets, {}, { repeat: { every: 123456 }, jobId: 'repeat:poll-markets' });
    await registerSchedules();
    await registerSchedules();
    assert.equal(await ingestionQueue.getJobSchedulersCount(), 1);
    assert.equal(await analyticsQueue.getJobSchedulersCount(), 1);
    config.ingestion.pollIntervalMs = original * 2;
    await registerSchedules();
    const schedules = await ingestionQueue.getJobSchedulers();
    assert.equal(schedules.length, 1);
    assert.equal(Number(schedules[0]!.every), original * 2);
  } finally {
    config.ingestion.pollIntervalMs = original;
    for (const queue of [optionsQueue, ingestionQueue, analyticsQueue]) {
      for (const schedule of await queue.getJobSchedulers()) await queue.removeJobScheduler(schedule.key);
      await queue.drain(true);
    }
  }
});

test('prediction analytics failure does not prevent the real options worker from collecting', { timeout: 10_000 }, async () => {
  const findMarkets = prisma.market.findMany;
  prisma.market.findMany = (async () => { throw new Error('prediction analytics unavailable'); }) as typeof findMarkets;
  let collections = 0;
  const feed = mock.method(OptionsExchangeClient.prototype, 'deribit', async () => { collections++; return []; });
  const analyticsWorker = await createAnalyticsWorker();
  const optionsWorker = await createOptionsWorker();
  workers.push(analyticsWorker, optionsWorker);
  try {
    const prediction = await analyticsQueue.add(JOB.computeAnalytics, {}, { attempts: 1 });
    await assert.rejects(prediction.waitUntilFinished(analyticsEvents, 5_000), /prediction analytics unavailable/);
    const options = await optionsQueue.add(JOB.collectOptions, {});
    await options.waitUntilFinished(events, 5_000);
    assert.equal(collections, 1);
    assert.equal(await options.getState(), 'completed');
  } finally {
    await Promise.all([analyticsWorker.close(), optionsWorker.close()]);
    prisma.market.findMany = findMarkets;
    feed.mock.restore();
  }
});

test('two options worker replicas never overlap collection cycles', { timeout: 10_000 }, async () => {
  let active = 0, peak = 0, completed = 0;
  const feed = mock.method(OptionsExchangeClient.prototype, 'deribit', async () => {
    active++;
    peak = Math.max(peak, active);
    try { await delay(75); completed++; return []; }
    finally { active--; }
  });
  const first = await createOptionsWorker(), second = await createOptionsWorker();
  workers.push(first, second);
  try {
    assert.equal(await optionsQueue.getGlobalConcurrency(), 1);
    const jobs = await Promise.all(Array.from({ length: 4 }, () => optionsQueue.add(JOB.collectOptions, {})));
    await Promise.all(jobs.map((job) => job.waitUntilFinished(events, 5_000)));
    assert.equal(completed, 4);
    assert.equal(peak, 1);
  } finally {
    await Promise.all([first.close(), second.close()]);
    feed.mock.restore();
  }
});

test('unexpected cycle failures retry and the same queue resumes after worker restart', { timeout: 10_000 }, async () => {
  let attempts = 0;
  // A synchronous setup failure escapes the per-venue allSettled isolation.
  const feed = mock.method(OptionsExchangeClient.prototype, 'deribit', () => {
    attempts++;
    if (attempts === 1) throw new Error('unexpected collection setup failure');
    return Promise.resolve([]);
  });
  const first = await createOptionsWorker();
  workers.push(first);
  try {
    const job = await optionsQueue.add(JOB.collectOptions, {});
    await job.waitUntilFinished(events, 6_000);
    assert.equal(attempts, 2);
    assert.equal((await optionsQueue.getJob(job.id!))!.attemptsMade, 2);
    await first.close();
    const queued = await optionsQueue.add(JOB.collectOptions, {});
    const replacement = await createOptionsWorker();
    workers.push(replacement);
    try {
      await queued.waitUntilFinished(events, 5_000);
      assert.equal(attempts, 3);
    } finally { await replacement.close(); }
  } finally {
    await first.close();
    feed.mock.restore();
  }
});

test('disabled collection performs no venue calls even for already queued jobs', { timeout: 10_000 }, async () => {
  let calls = 0;
  const feed = mock.method(OptionsExchangeClient.prototype, 'deribit', async () => { calls++; return []; });
  config.options.enabled = false;
  const worker = await createOptionsWorker();
  workers.push(worker);
  try {
    const job = await optionsQueue.add(JOB.collectOptions, {});
    await job.waitUntilFinished(events, 5_000);
    assert.equal(calls, 0);
  } finally {
    await worker.close();
    config.options.enabled = true;
    feed.mock.restore();
  }
});

test('graceful close waits for an active options cycle before closing its connections', { timeout: 10_000 }, async () => {
  const entered = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const feed = mock.method(OptionsExchangeClient.prototype, 'deribit', async () => {
    entered.resolve();
    await release.promise;
    return [];
  });
  const worker = await createOptionsWorker();
  workers.push(worker);
  try {
    const job = await optionsQueue.add(JOB.collectOptions, {});
    await entered.promise;
    let closed = false;
    const closing = worker.close().then(() => { closed = true; });
    await delay(25);
    assert.equal(closed, false);
    assert.equal(await job.getState(), 'active');
    release.resolve();
    await closing;
    assert.equal(await job.getState(), 'completed');
    assert.equal(closed, true);
  } finally {
    release.resolve();
    await worker.close();
    feed.mock.restore();
  }
});
