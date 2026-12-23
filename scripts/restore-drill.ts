import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { setTimeout } from 'node:timers/promises';
import { promisify } from 'node:util';
import { PrismaClient, type Prisma } from '@prisma/client';
import { optionsFixture } from '../test/helpers/optionsFixture.js';
import { fitOptionsDistribution } from '../src/options/distribution.js';
import { fromOptions, probability } from '../src/intelligence/distributions.js';

const exec = promisify(execFile);
const run = randomUUID();
const container = `implied-restore-${run}`;
const sourceName = 'implied_backup_source_test';
const restoredName = 'implied_backup_restored_test';
const archive = '/var/lib/postgresql/implied-drill.dump';
const reportPath = resolve('artifacts/restore-drill', run, 'report.json');
const controller = new AbortController();
const interrupt = () => controller.abort();
process.once('SIGINT', interrupt);
process.once('SIGTERM', interrupt);
const clients: PrismaClient[] = [];
const startedAt = new Date();
let containerStarted = false;

async function command(program: string, args: string[], env = process.env) {
  const { stdout } = await exec(program, args, {
    env, encoding: 'utf8', timeout: 120_000, maxBuffer: 8 * 1024 * 1024, signal: controller.signal,
  });
  return stdout.trim();
}
const inside = (...args: string[]) => command('podman', ['exec', container, ...args]);

async function inventory(db: PrismaClient) {
  return {
    options: await db.optionsDistributionSnapshot.findMany({ orderBy: { id: 'asc' } }),
    attempts: await db.optionsCollectionAttempt.findMany({ orderBy: { id: 'asc' } }),
    migrations: await db.$queryRaw<Array<{ migration_name: string; checksum: string }>>`
      SELECT migration_name, checksum FROM "_prisma_migrations" WHERE finished_at IS NOT NULL ORDER BY migration_name`,
    triggers: await db.$queryRaw<Array<{ tgname: string }>>`
      SELECT tgname FROM pg_trigger WHERE NOT tgisinternal ORDER BY tgname`,
  };
}

try {
  // This drill accepts no database URLs, backup inputs or restore destinations.
  // Both databases are created inside this run's disposable loopback-only server.
  assert.equal(process.argv.length, 2, 'Usage: pnpm test:restore (no arguments)');
  console.log('Creating isolated PostgreSQL 16 backup/restore fixture.');
  containerStarted = true;
  await command('podman', ['run', '--detach', '--name', container,
    '--publish', '127.0.0.1::5432', '--env', 'POSTGRES_USER=implied',
    '--env', 'POSTGRES_PASSWORD=implied-test', '--env', `POSTGRES_DB=${sourceName}`,
    'docker.io/library/postgres:16-alpine']);
  let ready = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    try { await inside('pg_isready', '-U', 'implied', '-d', sourceName); ready = true; break; }
    catch (error) {
      if (controller.signal.aborted) throw error;
      await setTimeout(500, undefined, { signal: controller.signal });
    }
  }
  assert.ok(ready, 'Disposable PostgreSQL did not become ready');
  const binding = await command('podman', ['port', container, '5432']);
  assert.match(binding, /^127\.0\.0\.1:\d+$/);
  const sourceUrl = `postgresql://implied:implied-test@${binding}/${sourceName}?schema=public`;
  const restoredUrl = `postgresql://implied:implied-test@${binding}/${restoredName}?schema=public`;
  await command('pnpm', ['exec', 'prisma', 'migrate', 'deploy'], { ...process.env, DATABASE_URL: sourceUrl });
  const source = new PrismaClient({ datasourceUrl: sourceUrl });
  const restored = new PrismaClient({ datasourceUrl: restoredUrl });
  clients.push(source, restored);

  const chain = optionsFixture();
  chain.spotReference = { source: 'deribit', reference: 'btc_usd', field: 'index_price',
    instrument: null, observed_at: null, received_at: new Date(chain.observedAt).toISOString(), timestamp_basis: 'receipt_only' };
  const fit = fitOptionsDistribution(chain);
  assert.ok(fit, 'Restore fixture must pass the real fitter');
  const data = {
    source: fit.source, asset: fit.asset, expiresAt: new Date(fit.expires_at), observedAt: new Date(fit.observed_at),
    settlementReference: fit.settlement_reference, modelVersion: fit.model_version,
    payload: fit as unknown as Prisma.InputJsonValue,
  };
  const current = await source.optionsDistributionSnapshot.create({ data: { ...data, id: 'drill-current' } });
  await source.optionsDistributionSnapshot.create({ data: {
    ...data, id: 'drill-legacy', modelVersion: 'drill-legacy', recordedAt: null,
    payload: { ...fit, model_version: 'drill-legacy', spot_reference: null } as unknown as Prisma.InputJsonValue,
  } });
  await source.optionsCollectionAttempt.createMany({ data: [
    { id: 'drill-accepted', cycleId: run, source: fit.source, asset: fit.asset, scope: 'expiry',
      modelVersion: fit.model_version, startedAt, expiresAt: data.expiresAt, observedAt: data.observedAt,
      settlementReference: data.settlementReference, status: 'accepted', diagnostics: { fixture: true } },
    { id: 'drill-failure', cycleId: run, source: 'derive', asset: 'BTC', scope: 'source',
      modelVersion: fit.model_version, startedAt, status: 'unavailable', reason: 'feed_unavailable', diagnostics: { fixture: true } },
  ] });
  const [clock] = await source.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
  const cutoff = clock!.now;
  const before = await inventory(source);
  assert.equal(before.options.length, 2);
  assert.equal(before.attempts.length, 2);
  assert.ok(before.migrations.length > 0);
  assert.ok(before.triggers.some((trigger) => trigger.tgname === 'options_snapshot_immutable'));
  assert.ok(before.triggers.some((trigger) => trigger.tgname === 'implied_snapshot_immutable'));
  const expected = probability(fromOptions(current, cutoff), 100, 'gt');

  console.log('Dumping synthetic history and restoring into a new empty database.');
  const dumpStarted = Date.now();
  await inside('pg_dump', '-U', 'implied', '-d', sourceName, '--format=custom', '--file', archive);
  const dumpMs = Date.now() - dumpStarted;
  await inside('createdb', '-U', 'implied', restoredName);
  const restoreStarted = Date.now();
  await inside('pg_restore', '-U', 'implied', '--dbname', restoredName, '--exit-on-error', '--single-transaction', archive);
  const restoreMs = Date.now() - restoreStarted;
  assert.deepEqual(await inventory(restored), before, 'Restored rows, migration checksums and triggers must match');
  const recovered = await restored.optionsDistributionSnapshot.findUniqueOrThrow({ where: { id: current.id } });
  assert.deepEqual(probability(fromOptions(recovered, cutoff), 100, 'gt'), expected,
    'The same snapshot and cutoff must reproduce the same probability and quality metadata');
  assert.equal((await restored.optionsDistributionSnapshot.findUniqueOrThrow({ where: { id: 'drill-legacy' } })).recordedAt, null);

  // Verify restored constraints/triggers actually execute, not just their names.
  await assert.rejects(restored.optionsDistributionSnapshot.update({
    where: { id: current.id }, data: { modelVersion: 'overwrite' },
  }), /Recorded distribution snapshots cannot be updated/);
  await assert.rejects(restored.optionsDistributionSnapshot.update({
    where: { id: 'drill-legacy' }, data: { recordedAt: cutoff },
  }), /Legacy distribution availability cannot be backfilled/);
  await assert.rejects(restored.optionsDistributionSnapshot.create({ data: { ...data, id: 'duplicate' } }),
    /Unique constraint failed/);
  await assert.rejects(restored.optionsCollectionAttempt.create({ data: {
    cycleId: run, source: 'deribit', asset: 'BTC', scope: 'source', modelVersion: fit.model_version,
    startedAt, status: 'invalid-status', diagnostics: {},
  } }), /options_collection_status/);
  const after = await restored.optionsCollectionAttempt.create({ data: {
    cycleId: run, source: 'deribit', asset: 'BTC', scope: 'source', modelVersion: fit.model_version,
    startedAt: new Date(), status: 'empty', reason: 'no_chains', diagnostics: {},
  } });
  assert.ok(after.recordedAt >= cutoff, 'Database recording-time default must work after restore');
  await restored.optionsCollectionAttempt.delete({ where: { id: after.id } });
  assert.deepEqual(await inventory(source), before, 'Restore verification must not mutate source evidence');
  assert.deepEqual(await inventory(restored), before, 'Failed mutation checks must leave restored history unchanged');

  await mkdir(dirname(reportPath), { recursive: true });
  await writeFile(reportPath, JSON.stringify({
    status: 'passed', run, started_at: startedAt.toISOString(), completed_at: new Date().toISOString(),
    postgres: await inside('postgres', '--version'), dump_ms: dumpMs, restore_ms: restoreMs,
    cutoff: cutoff.toISOString(), snapshot_count: before.options.length, attempt_count: before.attempts.length,
    migrations: before.migrations, probability_above_100: expected,
    checks: ['exact_row_equality', 'legacy_null_preserved', 'probability_reproduced',
      'immutable_snapshot_trigger', 'legacy_backfill_trigger', 'unique_identity', 'audit_status_constraint', 'recording_time_default'],
    scope: 'Synthetic options fixtures; full database logical archive; isolated databases on one disposable server. Not hosted RPO/RTO acceptance.',
  }, null, 2) + '\n');
  console.log(`Restore drill passed. Report: ${reportPath}`);
} finally {
  await Promise.allSettled(clients.map((client) => client.$disconnect()));
  if (containerStarted) {
    // Cleanup must still work after cancellation of the drill.
    await exec('podman', ['rm', '--force', '--volumes', container], { timeout: 30_000 });
  }
  process.removeListener('SIGINT', interrupt);
  process.removeListener('SIGTERM', interrupt);
}
