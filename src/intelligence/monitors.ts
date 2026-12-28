import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { AppError, NotFoundError } from '../lib/errors.js';
import { config } from '../config/index.js';
import { fromOptions, probability, type DistributionRecord } from './distributions.js';
import { getDistribution } from './service.js';
import type { PilotMonitor } from '@prisma/client';

const unavailableFlags = ['stale', 'expired', 'future_quote', 'quote_freshness_unverified', 'availability_time_unknown'];
export function monitorReady(record: DistributionRecord) {
  return record.source !== 'polymarket' && record.event_type === 'terminal' && record.quality.usable &&
    !!record.settlement_reference && !record.quality.flags.some((f) => unavailableFlags.includes(f));
}
export function monitorChange(baseline: DistributionRecord, current: DistributionRecord, threshold: number, operator: 'gt' | 'lte', changePp: number) {
  if ([current.asset, current.source, current.expires_at, current.model_version, current.settlement_reference, current.measure].join('|') !==
      [baseline.asset, baseline.source, baseline.expires_at, baseline.model_version, baseline.settlement_reference, baseline.measure].join('|') ||
      current.observed_at < baseline.observed_at || !monitorReady(current) || !baseline.quality.usable)
    throw new AppError(422, 'INCOMPATIBLE_MONITOR', 'Fresh, usable observations of the same contract and model are required.');
  const before = probability(baseline, threshold, operator).probability;
  const now = probability(current, threshold, operator).probability;
  const deltaPp = (now - before) * 100;
  return { baseline_probability: before, probability: now, change_pp: deltaPp, triggered: Math.abs(deltaPp) >= changePp };
}
function owner(req: FastifyRequest) {
  const id = req.auth?.keyId;
  if (!id || (id.startsWith('bootstrap:') && !config.auth.disabled))
    throw new AppError(403, 'PILOT_ACCESS_REQUIRED', 'Use a dedicated pilot key to keep your monitors private.');
  return id;
}
async function find(ownerKeyId: string, id: string) {
  const row = await prisma.pilotMonitor.findFirst({ where: { id, ownerKeyId } });
  if (!row) throw new NotFoundError('Monitor', id);
  return row;
}
async function evaluate(row: PilotMonitor, asOf: Date) {
  const base = { id: row.id, source: row.source, expires_at: row.expiresAt.toISOString(), model_version: row.modelVersion,
    settlement_reference: row.settlementReference, threshold: row.threshold, operator: row.operator, alert_change_pp: row.changePp,
    baseline_id: row.baselineId, created_at: row.createdAt.toISOString(), checked_at: asOf.toISOString() };
  if (row.expiresAt <= asOf) return { ...base, status: 'expired' as const };
  const latest = await prisma.optionsDistributionSnapshot.findFirst({ where: { asset: 'BTC', source: row.source,
    expiresAt: row.expiresAt, modelVersion: row.modelVersion, settlementReference: row.settlementReference,
    observedAt: { lte: asOf }, recordedAt: { lte: asOf } }, orderBy: [{ observedAt: 'desc' }, { id: 'desc' }] });
  if (!latest) return { ...base, status: 'unavailable' as const };
  try {
    const current = fromOptions(latest, asOf);
    if (!monitorReady(current)) return { ...base, status: 'unavailable' as const, flags: current.quality.flags };
    const baseline = await getDistribution(row.baselineId, asOf.toISOString());
    const change = monitorChange(baseline, current, row.threshold, row.operator as 'gt' | 'lte', row.changePp);
    return { ...base, ...change, status: change.triggered ? 'triggered' as const : 'watching' as const,
      current_id: current.id, observed_at: current.observed_at, baseline_observed_at: baseline.observed_at,
      flags: [...new Set([...current.quality.flags, ...probability(current, row.threshold, row.operator as 'gt' | 'lte').quality_flags])],
      measure: current.measure };
  } catch (error) {
    if (error instanceof AppError && [404, 422].includes(error.statusCode)) return { ...base, status: 'unavailable' as const, flags: [error.code] };
    throw error;
  }
}
export async function monitorRoutes(app: FastifyInstance) {
  const routeConfig = { tier: 'PRO' as const, rateLimit: { timeWindow: 60_000,
    max: (req: FastifyRequest) => Math.min(60, config.rateLimit.max, req.auth?.rateLimitPerMin ?? 60) } };
  app.addHook('onSend', async (_req, reply) => { reply.header('Cache-Control', 'private, no-store'); });
  app.get('/pilot/monitors', { config: routeConfig }, async (req) => {
    const rows = await prisma.pilotMonitor.findMany({ where: { ownerKeyId: owner(req) }, orderBy: { createdAt: 'asc' } });
    const now = new Date();
    return { data: { checked_at: now.toISOString(), delivery: 'in_app_on_refresh', monitors: await Promise.all(rows.map((row) => evaluate(row, now))) } };
  });
  const create = z.object({ distribution_id: z.string().min(1).max(128), threshold: z.number().finite().positive(),
    operator: z.enum(['gt', 'lte']), change_pp: z.number().finite().positive().max(100) }).strict();
  app.post('/pilot/monitors', { config: routeConfig, schema: { body: create } }, async (req, reply) => {
    const input = create.parse(req.body), ownerKeyId = owner(req), now = new Date();
    const record = await getDistribution(input.distribution_id, now.toISOString());
    if (!monitorReady(record)) throw new AppError(422, 'MONITOR_UNAVAILABLE', 'Choose a fresh, usable options observation with a verified settlement.');
    const row = await prisma.$transaction(async (tx) => {
      // Serialize creates per owner, including the 20-monitor limit.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${ownerKeyId}))`;
      if (await tx.pilotMonitor.count({ where: { ownerKeyId } }) >= 20) throw new AppError(409, 'MONITOR_LIMIT', 'Remove a monitor before adding another (limit 20).');
      const identity = { ownerKeyId, source: record.source, expiresAt: new Date(record.expires_at!), modelVersion: record.model_version,
        settlementReference: record.settlement_reference!, threshold: input.threshold, operator: input.operator };
      if (await tx.pilotMonitor.findFirst({ where: identity })) throw new AppError(409, 'DUPLICATE_MONITOR', 'This question is already monitored.');
      return tx.pilotMonitor.create({ data: { ...identity, baselineId: record.id, changePp: input.change_pp } });
    });
    return reply.status(201).send({ data: await evaluate(row, new Date()) });
  });
  const idParams = z.object({ id: z.string().min(1).max(128) });
  app.delete('/pilot/monitors/:id', { config: routeConfig, schema: { params: idParams } }, async (req) => {
    const ownerKeyId = owner(req), { id } = idParams.parse(req.params);
    const row = await find(ownerKeyId, id);
    await prisma.pilotMonitor.deleteMany({ where: { id: row.id, ownerKeyId } });
    return { data: { removed: true } };
  });
  app.post('/pilot/monitors/:id/reset', { config: routeConfig, schema: { params: idParams } }, async (req) => {
    const ownerKeyId = owner(req), { id } = idParams.parse(req.params);
    const row = await find(ownerKeyId, id), latest = await evaluate(row, new Date());
    if (!('current_id' in latest)) throw new AppError(422, 'MONITOR_UNAVAILABLE', 'A fresh, usable observation is required to reset the reference.');
    await prisma.pilotMonitor.updateMany({ where: { id, ownerKeyId }, data: { baselineId: latest.current_id } });
    return { data: await evaluate({ ...row, baselineId: latest.current_id }, new Date()) };
  });
}
