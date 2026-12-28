import { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { AppError, NotFoundError } from '../lib/errors.js';
import { databaseRead } from './service.js';
import { assembleResearch, checkResearchTimes, researchRead } from './research.js';
import { researchFinding, type ResearchInput } from './research.schema.js';
import { predictionResearchRead } from './predictionResearch.js';
import { config } from '../config/index.js';
import { checkStorageBudget } from '../lib/retention.js';

export async function readAt(tx: Prisma.TransactionClient, input: ResearchInput, cutoff: string) {
       const at = new Date(cutoff);
       if (config.retention.enabled && at.getTime() < Date.now() - config.retention.days * 86_400_000) {
         const unavailable = input.source === 'polymarket'
           ? predictionResearchRead(input, cutoff, null) : researchRead(input, cutoff, null);
         unavailable.reasons = ['outside_retention_window'];
         return unavailable;
       }
       if (input.source === 'polymarket') {
         const row = await tx.impliedDistributionSnapshot.findFirst({
           where: { asset: 'BTC', expiresAt: new Date(input.expires_at), modelVersion: input.model_version,
             observedAt: { lte: at }, recordedAt: { lte: at } },
           orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
         });
         return predictionResearchRead(input, cutoff, row);
       }
      const identity = { asset: 'BTC', source: input.source, expiresAt: new Date(input.expires_at),
        modelVersion: input.model_version, settlementReference: input.settlement_reference };
      const row = await tx.optionsDistributionSnapshot.findFirst({
        where: { ...identity, observedAt: { lte: at }, recordedAt: { lte: at } },
        orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
      });
      const attempt = await tx.optionsCollectionAttempt.findFirst({
        where: { ...identity, scope: 'expiry', recordedAt: { lte: at }, startedAt: { lte: at },
          OR: [{ observedAt: null }, { observedAt: { lte: at } }] },
        orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
        select: { id: true, status: true, reason: true, observedAt: true, recordedAt: true },
      });
      return researchRead(input, cutoff, row, attempt ? {
        id: attempt.id, status: attempt.status, reason: attempt.reason,
        observed_at: attempt.observedAt?.toISOString() ?? null, recorded_at: attempt.recordedAt.toISOString(),
      } : null);
}

/** Select each cutoff independently in Postgres, then fetch each payload once.
 * This preserves latest-before-quality semantics without 2*N network round trips.
 */
export async function readManyAt(tx: Prisma.TransactionClient, input: ResearchInput, cutoffs: string[]) {
  const prediction = input.source === 'polymarket';
  const table = Prisma.raw(prediction ? '"ImpliedDistributionSnapshot"' : '"OptionsDistributionSnapshot"');
  const retentionStart = config.retention.enabled ? Date.now() - config.retention.days * 86_400_000 : -Infinity;
  const active = cutoffs.filter(c => Date.parse(c) >= retentionStart);
  const selections = active.length ? await tx.$queryRaw<{ snapshot_id: string | null; attempt_id: string | null }[]>(Prisma.sql`
    SELECT snapshot."id" AS snapshot_id, attempt."id" AS attempt_id
    FROM unnest(${active}::timestamptz[]) WITH ORDINALITY requested(cutoff, position)
    LEFT JOIN LATERAL (
      SELECT "id" FROM ${table}
      WHERE "asset" = 'BTC' AND "expiresAt" = ${new Date(input.expires_at)}
        AND "modelVersion" = ${input.model_version}
        AND "observedAt" <= requested.cutoff AND "recordedAt" <= requested.cutoff
        ${prediction ? Prisma.empty : Prisma.sql`AND "source" = ${input.source} AND "settlementReference" = ${input.settlement_reference}`}
      ORDER BY "observedAt" DESC, "id" DESC LIMIT 1
    ) snapshot ON true
    LEFT JOIN LATERAL (
      SELECT "id" FROM "OptionsCollectionAttempt"
      WHERE ${!prediction} AND "asset" = 'BTC' AND "source" = ${input.source}
        AND "expiresAt" = ${new Date(input.expires_at)} AND "modelVersion" = ${input.model_version}
        AND "settlementReference" = ${input.settlement_reference} AND "scope" = 'expiry'
        AND "recordedAt" <= requested.cutoff AND "startedAt" <= requested.cutoff
        AND ("observedAt" IS NULL OR "observedAt" <= requested.cutoff)
      ORDER BY "recordedAt" DESC, "id" DESC LIMIT 1
    ) attempt ON true ORDER BY requested.position
  `) : [];
  const ids = [...new Set(selections.flatMap(s => s.snapshot_id ? [s.snapshot_id] : []))];
  const attemptIds = [...new Set(selections.flatMap(s => s.attempt_id ? [s.attempt_id] : []))];
  const options = !prediction && ids.length ? await tx.optionsDistributionSnapshot.findMany({ where: { id: { in: ids } } }) : [];
  const predictions = prediction && ids.length ? await tx.impliedDistributionSnapshot.findMany({ where: { id: { in: ids } } }) : [];
  const attempts = attemptIds.length ? await tx.optionsCollectionAttempt.findMany({
    where: { id: { in: attemptIds } }, select: { id: true, status: true, reason: true, observedAt: true, recordedAt: true },
  }) : [];
  const optionById = new Map(options.map(r => [r.id, r]));
  const predictionById = new Map(predictions.map(r => [r.id, r]));
  const attemptById = new Map(attempts.map(r => [r.id, r]));
  let index = 0;
  return cutoffs.map(cutoff => {
    if (Date.parse(cutoff) < retentionStart) {
      const reading = prediction ? predictionResearchRead(input, cutoff, null) : researchRead(input, cutoff, null);
      reading.reasons = ['outside_retention_window']; return reading;
    }
    const selected = selections[index++]!, attempt = attemptById.get(selected.attempt_id ?? '');
    return prediction ? predictionResearchRead(input, cutoff, predictionById.get(selected.snapshot_id ?? '') ?? null) :
      researchRead(input, cutoff, optionById.get(selected.snapshot_id ?? '') ?? null, attempt ? {
        id: attempt.id, status: attempt.status, reason: attempt.reason,
        observed_at: attempt.observedAt?.toISOString() ?? null, recorded_at: attempt.recordedAt.toISOString(),
      } : null);
  });
}

export async function researchCompare(input: ResearchInput) {
  checkResearchTimes(input);
  const readings = await databaseRead(() => prisma.$transaction(async tx => {
    return [await readAt(tx, input, input.reference_cutoff), await readAt(tx, input, input.current_cutoff)] as const;
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 }));
  return assembleResearch(input, readings[0], readings[1]);
}

/** Offer another reporting time, never substitute evidence at the requested cutoff. */
export async function researchOverview(input: ResearchInput) {
  checkResearchTimes(input);
  return databaseRead(() => prisma.$transaction(async tx => {
    const reference = await readAt(tx, input, input.reference_cutoff);
    const current = await readAt(tx, input, input.current_cutoff);
    const comparison = assembleResearch(input, reference, current);
    if (input.source === 'polymarket' || reference.status === 'eligible' || current.status !== 'eligible') return { comparison, alternative: null };
    const target = Date.parse(input.reference_cutoff);
    const candidates = await tx.optionsDistributionSnapshot.findMany({
      where: { asset: 'BTC', source: input.source, modelVersion: input.model_version,
        expiresAt: new Date(input.expires_at), settlementReference: input.settlement_reference,
        observedAt: { gte: new Date(target - 86400000), lt: new Date(target) },
        recordedAt: { lt: new Date(target) } },
      orderBy: [{ observedAt: 'desc' }, { id: 'desc' }], take: 100,
      select: { observedAt: true, recordedAt: true },
    });
    const cutoffs = [...new Set(candidates.filter(row => row.recordedAt).map(row =>
      Math.max(row.observedAt.getTime(), row.recordedAt!.getTime())))].sort((a, b) => b - a);
    for (const cutoff of cutoffs) {
      const request = { ...input, reference_cutoff: new Date(cutoff).toISOString() };
      const reading = await readAt(tx, request, request.reference_cutoff);
      if (reading.status === 'eligible') return { comparison, alternative: {
        reference_cutoff: request.reference_cutoff,
        elapsed_hours: (Date.parse(input.current_cutoff) - cutoff) / 3600000,
      } };
    }
    return { comparison, alternative: null };
  }, { isolationLevel: 'RepeatableRead', timeout: 15_000 }));
}

function packet(row: { id: string; createdAt: Date; payload: unknown }) {
  const parsed = researchFinding.safeParse({ id: row.id, created_at: row.createdAt.toISOString(), comparison: row.payload });
  if (!parsed.success) throw new AppError(503, 'FINDING_UNAVAILABLE', 'Stored finding evidence could not be read.');
  return parsed.data;
}
export async function saveResearchFinding(ownerKeyId: string, input: ResearchInput) {
  await checkStorageBudget();
  const comparison = await researchCompare(input);
  // Unavailable attempts are retained too, without a numeric publishable change.
  const row = await databaseRead(() => prisma.$transaction(async tx => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext(${ownerKeyId}))::text`;
    if (config.researchOnly && await tx.researchFinding.count({ where: { ownerKeyId } }) >= 1000)
      throw new AppError(409, 'FINDING_QUOTA', 'This deployment allows 1,000 saved findings per account. Existing findings remain available for export.');
    return tx.researchFinding.create({ data: { ownerKeyId, payload: comparison as unknown as Prisma.InputJsonValue } });
  }));
  return packet(row);
}
export async function getResearchFinding(ownerKeyId: string, id: string) {
  const row = await databaseRead(() => prisma.researchFinding.findFirst({ where: { id, ownerKeyId } }));
  if (!row) throw new NotFoundError('Research finding', id);
  // Do not read source snapshots, current quality rules, or the current model here.
  return packet(row);
}
export async function listResearchFindings(ownerKeyId: string, limit: number, offset: number) {
  const rows = await databaseRead(() => prisma.researchFinding.findMany({
    where: { ownerKeyId }, select: { id: true, createdAt: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: limit + 1, skip: offset,
  }));
  return { findings: rows.slice(0, limit).map(row => ({ id: row.id, created_at: row.createdAt.toISOString() })),
    next_offset: rows.length > limit ? offset + limit : null };
}
