import type { Prisma } from '@prisma/client';
import { prisma } from '../lib/prisma.js';
import { AppError, NotFoundError } from '../lib/errors.js';
import { databaseRead } from './service.js';
import { assembleResearch, checkResearchTimes, researchRead } from './research.js';
import { researchFinding, type ResearchInput } from './research.schema.js';

export async function readAt(tx: Prisma.TransactionClient, input: ResearchInput, cutoff: string) {
      const at = new Date(cutoff);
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
    if (reference.status === 'eligible' || current.status !== 'eligible') return { comparison, alternative: null };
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
  const comparison = await researchCompare(input);
  // Unavailable attempts are retained too, without a numeric publishable change.
  const row = await databaseRead(() => prisma.researchFinding.create({
    data: { ownerKeyId, payload: comparison as unknown as Prisma.InputJsonValue },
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
