import { before, after, test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID, createHash } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';
import type { FastifyInstance } from 'fastify';
import { researchFixture } from './helpers/researchFixture.js';
import { verifyFindingArithmetic } from '../src/intelligence/research.js';
import { OPTIONS_SOURCES, OPTIONS_SOURCE_NAMES } from '../src/options/types.js';
import { predictionIdentity } from '../src/intelligence/predictionIdentity.js';

const url = new URL(process.env.DATABASE_URL ?? 'postgresql://invalid/invalid');
if (process.env.IMPLIED_INTEGRATION_TEST !== '1' || !url.pathname.endsWith('_test') || !['localhost', '127.0.0.1'].includes(url.hostname)) throw new Error('Explicit local *_test database required.');
if (!process.env.REDIS_URL || !['localhost', '127.0.0.1'].includes(new URL(process.env.REDIS_URL).hostname)) throw new Error('Explicit local test Redis required.');
process.env.AUTH_DISABLED = 'false'; process.env.API_KEYS = ''; process.env.NODE_ENV = 'test';
const run = `research-${randomUUID()}`, keyA = `${run}-a`, keyB = `${run}-b`, free = `${run}-free`;
const fixture = researchFixture(run);
let prisma: PrismaClient, app: FastifyInstance;
const owners: string[] = [];
const request = (method: 'GET' | 'POST', path: string, body?: unknown, key = keyA) =>
  app.inject({ method, url: `/v1/intelligence/BTC/research${path}`, headers: { 'x-api-key': key },
    ...(body ? { payload: body } : {}) });
before(async () => {
  prisma = (await import('../src/lib/prisma.js')).prisma;
  for (const row of [fixture.reference, fixture.current]) {
    await prisma.optionsDistributionSnapshot.create({ data: { ...row, payload: row.payload as any } });
  }
  for (const key of [keyA, keyB, free]) {
    const row = await prisma.apiKey.create({ data: { keyHash: createHash('sha256').update(key).digest('hex'),
      label: run, tier: key === free ? 'FREE' : 'PRO', rateLimitPerMin: 500 } });
    owners.push(row.id);
  }
  app = await (await import('../src/app.js')).buildApp(); await app.ready();
});
after(async () => {
  if (app) await app.close();
  if (prisma) {
    await prisma.researchFinding.deleteMany({ where: { ownerKeyId: { in: owners } } });
    await prisma.optionsCollectionAttempt.deleteMany({ where: { modelVersion: { startsWith: run } } });
    await prisma.optionsDistributionSnapshot.deleteMany({ where: { modelVersion: { startsWith: run } } });
    await prisma.impliedDistributionSnapshot.deleteMany({ where: { modelVersion: { startsWith: run } } });
    await prisma.apiKey.deleteMany({ where: { label: run } });
    await prisma.$disconnect();
  }
  await (await import('../src/lib/redis.js')).closeRedis();
  await (await import('../src/queue/queues.js')).closeQueues();
});
test('comparison API excludes late arrivals and other models; enforces reporting quality', async () => {
  const { input, current } = fixture;
  const late = structuredClone(current);
  late.id += '-late'; late.observedAt = new Date(current.observedAt.getTime() + 100);
  late.recordedAt = new Date(Date.parse(input.current_cutoff) + 1);
  await prisma.optionsDistributionSnapshot.create({ data: { ...late, payload: late.payload as any } });
  const other = structuredClone(current);
  other.id += '-other'; other.modelVersion += '-other';
  await prisma.optionsDistributionSnapshot.create({ data: { ...other, payload: other.payload as any } });
  const result = await request('POST', '/comparisons', input);
  assert.equal(result.statusCode, 200, result.body);
  assert.equal(result.json().data.status, 'eligible');
  assert.equal(result.json().data.current.snapshot.id, current.id);
  assert.equal(result.headers['cache-control'], 'private, no-store');
  assert.equal((await request('POST', '/comparisons', input, free)).statusCode, 403);
  assert.equal((await request('POST', '/comparisons', { ...input, current_cutoff: input.reference_cutoff })).statusCode, 400);
  const missing = await request('POST', '/comparisons', { ...input, model_version: 'absent' });
  assert.equal(missing.json().data.change_pp, null);
  const stale = await request('POST', '/comparisons', { ...input,
    reference_cutoff: new Date(Date.parse(input.reference_cutoff) + 200000).toISOString() });
  assert.ok(stale.json().data.reasons.includes('reference:stale'));
});
test('overview route shares cutoff selection, quality and PRO access with comparisons', async () => {
  const { threshold: _threshold, operator: _operator, ...input } = fixture.input;
  const response = await request('POST', '/overview', input);
  assert.equal(response.statusCode, 200, response.body);
  const result = response.json().data;
  assert.equal(result.comparison.current.snapshot.id, fixture.current.id);
  assert.equal(result.comparison.reference.snapshot.id, fixture.reference.id);
  assert.equal(result.ranges.current.length, 3);
  assert.equal(result.outcomes.length, 4);
  assert.equal(response.headers['cache-control'], 'private, no-store');
  assert.equal((await request('POST', '/overview', input, free)).statusCode, 403);
  assert.equal((await request('POST', '/overview', { ...input, source: 'polymarket' })).statusCode, 400);
  const future = await request('POST', '/overview', { ...input,
    current_cutoff: new Date(Date.now() + 60000).toISOString(),
  });
  // This future cutoff is rejected rather than silently evaluated.
  assert.equal(future.statusCode, 400);
  const missing = (await request('POST', '/overview', { ...input, model_version: 'absent' })).json().data;
  assert.deepEqual(missing.outcomes, []);
  assert.deepEqual(missing.ranges.current, []);
});

test('overview offers an explicit eligible 26h alternative without replacing stale 24h evidence', async () => {
  const f = researchFixture(`${run}-alternative`, Date.now(), 'derive', 26);
  for (const row of [f.reference, f.current]) await prisma.optionsDistributionSnapshot.create({ data: { ...row, payload: row.payload as any } });
  const { threshold: _threshold, operator: _operator, ...input } = f.input;
  input.reference_cutoff = new Date(Date.parse(input.current_cutoff) - 86400000).toISOString();
  const response = await request('POST', '/overview', input);
  assert.equal(response.statusCode, 200, response.body);
  const result = response.json().data;
  assert.equal(result.comparison.request.reference_cutoff, input.reference_cutoff);
  assert.equal(result.comparison.change_pp, null);
  assert.ok(result.comparison.reference.reasons.includes('stale'));
  assert.equal(result.alternative.reference_cutoff, f.reference.recordedAt!.toISOString());
  assert.ok(Math.abs(result.alternative.elapsed_hours - 26) < .01);
  const selected = (await request('POST', '/overview', { ...input, reference_cutoff: result.alternative.reference_cutoff })).json().data;
  assert.equal(selected.comparison.status, 'eligible');
  assert.equal(selected.alternative, null);
  assert.equal(selected.comparison.current.snapshot.id, f.current.id);
  const outcome = selected.outcomes[0];
  const repriced = (await request('POST', '/comparisons', { ...selected.comparison.request, threshold: outcome.threshold, operator: outcome.operator })).json().data;
  assert.equal(repriced.change_pp, outcome.change_pp);
  // A rejected collection at the candidate time must block the offer too.
  await prisma.optionsCollectionAttempt.create({ data: { cycleId: run, source: f.input.source, asset: 'BTC',
    scope: 'expiry', modelVersion: f.input.model_version, expiresAt: new Date(input.expires_at),
    settlementReference: input.settlement_reference, observedAt: f.reference.observedAt,
    startedAt: f.reference.observedAt, recordedAt: f.reference.recordedAt!,
    status: 'rejected', reason: 'fit_failed', diagnostics: {} } });
  const rejected = (await request('POST', '/overview', input)).json().data;
  assert.equal(rejected.alternative, null);
  assert.equal(rejected.comparison.change_pp, null);
});

test('overview and saved findings isolate every options venue even with matching contract/model/time', async () => {
  const now = Date.now(), model = `${run}-venues`;
  const fixtures = OPTIONS_SOURCES.map(source => researchFixture(model, now, source));
  for (const f of fixtures) for (const row of [f.reference, f.current]) {
    await prisma.optionsDistributionSnapshot.create({ data: { ...row, payload: row.payload as any } });
  }
  for (const f of fixtures) {
    const { threshold: _threshold, operator: _operator, ...input } = f.input;
    const overviewResponse = await request('POST', '/overview', input);
    assert.equal(overviewResponse.statusCode, 200, overviewResponse.body);
    const overview = overviewResponse.json().data;
    assert.equal(overview.comparison.current.snapshot.id, f.current.id);
    assert.equal(overview.comparison.reference.snapshot.id, f.reference.id);
    assert.equal(overview.comparison.request.source, f.input.source);
    const saved = await request('POST', '/findings', f.input);
    assert.equal(saved.statusCode, 201, saved.body);
    const finding = saved.json().data;
    assert.match(finding.comparison.note, new RegExp(`The ${OPTIONS_SOURCE_NAMES[f.input.source]}`));
    const exported = await request('GET', `/findings/${finding.id}/export?format=json`);
    assert.equal(exported.json().comparison.request.source, f.input.source);
    assert.equal(verifyFindingArithmetic(exported.json()).probabilities_checked, 2);
  }
});

test('historical probability and event APIs preserve gaps, fixed outcomes, causality and access', async () => {
  const now = Date.now(), f = researchFixture(`${run}-events`, now, 'derive');
  const eventAt = now - 2 * 3600000, baseline = new Date(eventAt - 1).toISOString();
  const pre = f.snapshotAt(baseline, 1, `${run}-pre`);
  const post = f.snapshotAt(new Date(eventAt + 15 * 60000).toISOString(), .9, `${run}-post`);
  const late = f.snapshotAt(new Date(eventAt + 3600000).toISOString(), 1.2, `${run}-late-event`);
  late.recordedAt = new Date(now + 1000);
  for (const row of [pre, post, late, f.current]) await prisma.optionsDistributionSnapshot.create({ data: { ...row, payload: row.payload as any } });
  const { current_cutoff, reference_cutoff: _reference, ...identity } = f.input;
  const input = { ...identity, as_of: current_cutoff };
  const historyInput = { ...input, from: baseline, interval_minutes: 60 };
  const response = await request('POST', '/history', historyInput);
  assert.equal(response.statusCode, 200, response.body);
  const history = response.json().data;
  assert.equal(response.headers['cache-control'], 'private, no-store');
  assert.equal(history.reporting_policy.max_age_ms, 180000);
  assert.equal(history.points.length, 3);
  assert.equal(history.points[0].snapshot_id, pre.id);
  assert.equal(history.points[1].probability, null);
  assert.ok(history.points[1].reasons.includes('stale'));
  assert.equal(history.points[2].snapshot_id, f.current.id);
  assert.equal(history.eligible_points, 2);
  const comparison = (await request('POST', '/comparisons', { ...f.input, reference_cutoff: baseline })).json().data;
  assert.equal(history.points[0].probability, comparison.reference.probability);
  assert.equal(history.points[2].probability, comparison.current.probability);
  assert.equal((await request('POST', '/history', historyInput, free)).statusCode, 403);
  assert.equal((await request('POST', '/history', { ...historyInput, from: '2025-01-01T00:00:00Z' })).statusCode, 400);
  const eventInput = { ...input, event_at: new Date(eventAt).toISOString(), event_name: 'Synthetic research event', event_url: 'https://example.com/event' };
  const eventResponse = await request('POST', '/events', eventInput);
  assert.equal(eventResponse.statusCode, 200, eventResponse.body);
  const study = eventResponse.json().data;
  assert.equal(study.windows[0].status, 'eligible');
  assert.equal(study.windows[0].comparison.reference.snapshot.id, pre.id);
  assert.equal(study.windows[0].comparison.current.snapshot.id, post.id);
  assert.equal(study.windows[1].status, 'unavailable');
  assert.equal(study.windows[2].status, 'pending');
  assert.equal(study.windows[3].comparison, null);
  assert.match(study.note, /not estimates of its causal impact/);
  const saved = await request('POST', '/findings', study.windows[0].comparison.request);
  assert.equal(saved.statusCode, 201, saved.body);
  assert.ok(Math.abs(saved.json().data.comparison.change_pp - study.windows[0].comparison.change_pp) < 1e-12);
  assert.equal((await request('POST', '/events', { ...eventInput, event_at: new Date(now + 1000).toISOString() })).statusCode, 400);
  assert.equal((await request('POST', '/events', eventInput, free)).statusCode, 403);
});

test('cross-venue API overlays compatible evidence and excludes settlement and timing mismatches', async () => {
  const now = Date.now(), model = `${run}-cross`;
  const anchor = researchFixture(model, now, 'derive'), match = researchFixture(model, now, 'paradex');
  const mismatch = researchFixture(model, now, 'delta-india'), lagged = researchFixture(model, now, 'deribit');
  mismatch.current.settlementReference = 'other-index:USD';
  (mismatch.current.payload as any).settlement_reference = 'other-index:USD';
  const laggedRow = lagged.snapshotAt(new Date(Date.parse(anchor.input.current_cutoff) - 61000).toISOString(), .95, `${model}-lagged`);
  for (const row of [anchor.current, match.current, mismatch.current, laggedRow]) await prisma.optionsDistributionSnapshot.create({ data: { ...row, payload: row.payload as any } });
  const { current_cutoff, reference_cutoff: _reference, ...identity } = anchor.input;
  const input = { ...identity, as_of: current_cutoff };
  const response = await request('POST', '/cross-venue', input);
  assert.equal(response.statusCode, 200, response.body);
  const venues = response.json().data.venues;
  const eligible = venues.find((row: { source: string }) => row.source === 'paradex');
  assert.equal(eligible.status, 'compatible'); assert.equal(eligible.difference_pp, 0);
  assert.equal(eligible.reading.snapshot.id, match.current.id);
  const wrong = venues.find((row: { source: string }) => row.source === 'delta-india');
  assert.equal(wrong.status, 'incompatible'); assert.equal(wrong.reading, null);
  assert.ok(wrong.reasons.includes('settlement_mismatch_or_unknown'));
  assert.ok(venues.find((row: { source: string }) => row.source === 'deribit').reasons.includes('observation_time_mismatch'));
  assert.equal(venues.find((row: { source: string }) => row.source === 'delta-global').status, 'unavailable');
  assert.equal((await request('POST', '/cross-venue', input, free)).statusCode, 403);
});

test('percentile API uses daily matched tenors, excludes today and suppresses undersampled ranks', async () => {
  const now = Date.now(), model = `${run}-ranks`, f = researchFixture(model, now, 'derive');
  const rows = [f.current];
  for (let day = 1; day <= 20; day++) {
    const historic = researchFixture(model, now - day * 86400000, 'derive').current;
    historic.id = `${model}-day-${day}`; rows.push(historic);
  }
  for (const row of rows) await prisma.optionsDistributionSnapshot.create({ data: { ...row, payload: row.payload as any } });
  const { current_cutoff, reference_cutoff: _reference, ...identity } = f.input;
  const input = { ...identity, as_of: current_cutoff, lookback_days: 30 };
  const response = await request('POST', '/percentiles', input);
  assert.equal(response.statusCode, 200, response.body);
  const result = response.json().data;
  assert.equal(result.history.length, 30);
  assert.equal(result.atm_iv.samples, 20);
  assert.equal(result.atm_iv.percentile, 50);
  assert.equal(result.skew_vp.samples, 20);
  assert.equal(result.skew_vp.percentile, 50);
  assert.ok(result.history.every((row: { cutoff: string }) => row.cutoff !== input.as_of));
  assert.equal(result.history.filter((row: { reasons: string[] }) => row.reasons.includes('no_matching_tenor')).length, 10);
  const day1 = rows[1]!;
  await prisma.optionsCollectionAttempt.create({ data: { cycleId: run, source: 'derive', asset: 'BTC', scope: 'expiry',
    modelVersion: model, expiresAt: day1.expiresAt, settlementReference: day1.settlementReference,
    observedAt: day1.observedAt, startedAt: day1.observedAt, recordedAt: day1.recordedAt!,
    status: 'rejected', reason: 'fit_failed', diagnostics: {} } });
  const blocked = (await request('POST', '/percentiles', input)).json().data;
  assert.equal(blocked.atm_iv.samples, 19); assert.equal(blocked.atm_iv.percentile, null);
  assert.equal((await request('POST', '/percentiles', input, free)).statusCode, 403);
});

test('saved evidence survives restart, model changes, source removal and expiry; access is private', async () => {
  // Historical contracts remain publishable when both original cutoffs preceded expiry.
  const historical = researchFixture(`${run}-historical`, Date.now() - 40 * 86400000);
  for (const row of [historical.reference, historical.current]) {
    await prisma.optionsDistributionSnapshot.create({ data: { ...row, payload: row.payload as any } });
  }
  const saved = await request('POST', '/findings', historical.input);
  assert.equal(saved.statusCode, 201, saved.body);
  const finding = saved.json().data;
  assert.equal(finding.comparison.status, 'eligible');
  assert.equal(verifyFindingArithmetic(finding).probabilities_checked, 2);
  assert.equal((await request('GET', `/findings/${finding.id}`, undefined, keyB)).statusCode, 404);
  assert.equal((await request('GET', `/findings/${finding.id}/export`, undefined, keyB)).statusCode, 404);
  assert.equal((await request('GET', '/findings', undefined, keyB)).json().data.findings.length, 0);
  assert.equal((await request('GET', '/findings?limit=1')).json().data.findings[0].id, finding.id);
  await assert.rejects(prisma.researchFinding.update({ where: { id: finding.id }, data: { payload: {} } }));
  await prisma.optionsDistributionSnapshot.deleteMany({ where: { modelVersion: historical.input.model_version } });
  await app.close(); app.metrics.client.register.clear();
  app = await (await import('../src/app.js')).buildApp(); await app.ready();
  assert.deepEqual((await request('GET', `/findings/${finding.id}`)).json().data, finding);
  const json = await request('GET', `/findings/${finding.id}/export?format=json`);
  assert.deepEqual(json.json(), finding);
  assert.equal(verifyFindingArithmetic(json.json()).probabilities_checked, 2);
  for (const format of ['csv', 'markdown']) {
    const exported = await request('GET', `/findings/${finding.id}/export?format=${format}`);
    assert.equal(exported.statusCode, 200);
    assert.ok(exported.body.includes(finding.comparison.note));
    assert.match(String(exported.headers['content-disposition']), /attachment/);
  }
  await prisma.apiKey.update({ where: { id: owners[1] }, data: { active: false } });
  assert.equal((await request('GET', '/findings', undefined, keyB)).statusCode, 401);
});
test('newer rejected collection prevents silent fallback and is frozen as unavailable evidence', async () => {
  const { input } = fixture;
  await prisma.optionsCollectionAttempt.create({ data: { cycleId: run, source: 'deribit', asset: 'BTC',
    scope: 'expiry', modelVersion: run, expiresAt: new Date(input.expires_at),
    settlementReference: input.settlement_reference, observedAt: new Date(input.current_cutoff),
    startedAt: new Date(input.current_cutoff), recordedAt: new Date(input.current_cutoff),
    status: 'rejected', reason: 'fit_failed', diagnostics: {} } });
  const saved = await request('POST', '/findings', input);
  assert.equal(saved.statusCode, 201, saved.body);
  const c = saved.json().data.comparison;
  assert.equal(c.status, 'unavailable'); assert.equal(c.change_pp, null);
  assert.ok(c.reasons.includes('current:collection_rejected'));
  assert.equal(c.current.collection.reason, 'fit_failed');
  const { threshold: _threshold, operator: _operator, ...overviewInput } = input;
  const overview = (await request('POST', '/overview', overviewInput)).json().data;
  assert.equal(overview.ranges.current.length, 0);
  assert.equal(overview.alternative, null);
  assert.ok(overview.outcomes.every((row: { current_probability: unknown; change_pp: unknown }) => row.current_probability === null && row.change_pp === null));
});

test('Polymarket history, event repricing and private findings preserve contract rules, cutoffs and frozen arithmetic', async () => {
  const now = Date.now() - 10000, before = now - 3600000, expiry = new Date(now + 86400000);
  const model = `${run}-prediction`;
  const make = (cutoff: number, median: number) => {
    const observed = new Date(cutoff - 1000);
    return { asset: 'BTC', bucket: 'daily', observedAt: observed, recordedAt: new Date(cutoff - 500), expiresAt: expiry,
      spot: 100, tauYears: 1 / 365, params: { mu1: Math.log(median), mu2: Math.log(median), sigma1: .1, sigma2: .1, lambda: 1 },
      median, p05: median * .85, p25: median * .94, p75: median * 1.07, p95: median * 1.18,
      sigmaMix: .1, sigmaRefSqrtTau: .1, dispersionGap: 0, drift: 0, skew5: 0, conviction: .8, fitRmse: .01, nMarkets: 3, coverage: 1,
      modelVersion: model, fitDiagnostics: { constraintKinds: { ABOVE: 3 }, identification: { status: 'identified' },
        qualityGate: { status: 'passed' }, spotProvenance: { source: 'synthetic-test-spot', price: 100, observed_at: observed.toISOString() },
        inputProvenance: { constraints: [90, 100, 110].map(strike => ({ kind: 'ABOVE', market_id: `${run}-${strike}`, strikes: [strike],
          quote_observed_at: observed.toISOString(), best_bid: .4, best_ask: .42,
          contract_metadata: { title: `Synthetic BTC above ${strike}`, ruleText: 'Synthetic exact UTC closing-price rule.', expiresAt: expiry.toISOString() } })) } } };
  };
  const reference = await prisma.impliedDistributionSnapshot.create({ data: make(before, 100) });
  const current = await prisma.impliedDistributionSnapshot.create({ data: make(now, 105) });
  const identity = predictionIdentity(current.fitDiagnostics, expiry)!;
  assert.ok(identity);
  assert.equal(identity, predictionIdentity(reference.fitDiagnostics, expiry));
  const input = { source: 'polymarket', expires_at: expiry.toISOString(), settlement_reference: identity, model_version: model,
    threshold: 100, operator: 'gt', reference_cutoff: new Date(before).toISOString(), current_cutoff: new Date(now).toISOString() };
  const late = make(now + 500, 150); late.recordedAt = new Date(now + 1000);
  await prisma.impliedDistributionSnapshot.create({ data: late });
  const result = await request('POST', '/comparisons', input);
  assert.equal(result.statusCode, 200, result.body);
  const comparison = result.json().data;
  assert.equal(comparison.status, 'eligible');
  assert.equal(comparison.current.snapshot.id, current.id);
  assert.ok(comparison.change_pp > 0);
  assert.match(comparison.note, /Polymarket market-implied/);
  assert.equal(comparison.current.context.atm_iv, null);
  assert.equal((await request('POST', '/comparisons', input, free)).statusCode, 403);
  const { reference_cutoff: _ref, current_cutoff: as_of, ...scope } = input;
  const history = await request('POST', '/history', { ...scope, as_of, from: new Date(now - 2 * 3600000).toISOString(), interval_minutes: 60 });
  assert.equal(history.statusCode, 200, history.body);
  assert.equal(history.json().data.eligible_points, 2);
  assert.equal(history.json().data.points[0].probability, null);
  assert.equal(history.json().data.points[2].snapshot_id, current.id);
  assert.equal((await request('POST', '/cross-venue', { ...scope, as_of })).statusCode, 400);
  assert.equal((await request('POST', '/percentiles', { ...scope, as_of })).statusCode, 400);

  await prisma.impliedDistributionSnapshot.create({ data: make(before + 900001, 102) });
  const events = await request('POST', '/events', { ...scope, as_of, event_at: new Date(before + 1).toISOString(), event_name: 'Synthetic event' });
  assert.equal(events.statusCode, 200, events.body);
  assert.equal(events.json().data.windows[0].status, 'eligible');
  assert.equal(events.json().data.windows.at(-1).status, 'pending');
  const saved = await request('POST', '/findings', input);
  assert.equal(saved.statusCode, 201, saved.body);
  const packet = saved.json().data;
  assert.equal(verifyFindingArithmetic(packet).probabilities_checked, 2);
  const outsider = `${run}-prediction-outsider`;
  const outsiderRow = await prisma.apiKey.create({ data: { keyHash: createHash('sha256').update(outsider).digest('hex'), label: run, tier: 'PRO', rateLimitPerMin: 500 } });
  owners.push(outsiderRow.id);
  assert.equal((await request('GET', `/findings/${packet.id}`, undefined, outsider)).statusCode, 404);
  for (const format of ['csv', 'markdown', 'json']) assert.equal((await request('GET', `/findings/${packet.id}/export?format=${format}`)).statusCode, 200);
  const stale = await request('POST', '/comparisons', { ...input, reference_cutoff: new Date(before + 240000).toISOString() });
  assert.ok(stale.json().data.reference.reasons.includes('stale'));
  const changed = make(now + 600, 105); changed.recordedAt = new Date(now - 100);
  changed.fitDiagnostics.inputProvenance.constraints[0]!.contract_metadata.ruleText = 'Changed settlement rule';
  await prisma.impliedDistributionSnapshot.create({ data: changed });
  const mismatch = (await request('POST', '/comparisons', input)).json().data;
  assert.equal(mismatch.current.probability, null);
  assert.ok(mismatch.current.reasons.includes('snapshot_identity_mismatch'));
  assert.equal((await request('GET', `/findings/${packet.id}`)).json().data.comparison.change_pp, packet.comparison.change_pp);
});
