import type { Prisma } from '@prisma/client';
import { z } from 'zod';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { AppError } from '../lib/errors.js';
import { timestamp } from '../lib/distributionValidation.js';
import type { OptionsDistribution, OptionsSource } from './types.js';

export type CollectionAttempt = Omit<Prisma.OptionsCollectionAttemptCreateManyInput, 'id' | 'recordedAt'>;

/** Accepted attempts and their snapshots commit together; never report an unpersisted fit as accepted. */
export async function persistCollection(fits: OptionsDistribution[], attempts: CollectionAttempt[]): Promise<void> {
  try {
    await prisma.$transaction(async (tx) => {
      if (fits.length) await tx.optionsDistributionSnapshot.createMany({
        data: fits.map((fit) => ({ source: fit.source, asset: fit.asset, expiresAt: new Date(fit.expires_at),
          observedAt: new Date(fit.observed_at), settlementReference: fit.settlement_reference,
          modelVersion: fit.model_version,
          // Chart samples are regenerated on reads. Preserve model and quote evidence.
          payload: { ...fit, distribution: { ...fit.distribution, points: [] } } as unknown as Prisma.InputJsonValue })),
        skipDuplicates: true,
      });
      await tx.optionsCollectionAttempt.createMany({ data: attempts });
    });
  } catch (error) {
    // If storage recovers, retain failure evidence without claiming the rolled-back
    // snapshots succeeded. If it remains down, logs + the failed queue job are evidence.
    try {
      await prisma.optionsCollectionAttempt.createMany({ data: attempts.map((attempt) =>
        attempt.scope === 'source' || attempt.status === 'accepted'
          ? { ...attempt, status: 'error', reason: 'persistence_failed' } : attempt) });
    } catch (diagnosticError) {
      logger.error({ err: diagnosticError }, 'options collection failure evidence could not be persisted');
    }
    throw error;
  }
}

export const collectionQuery = z.object({
  source: z.enum(['derive', 'deribit', 'delta-india', 'delta-global', 'paradex']).optional(),
  expires_at: timestamp.optional(),
  scope: z.enum(['source', 'expiry']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
}).strict();

export const collectionResponse = z.object({ data: z.object({
  asset: z.string(), checked_at: timestamp,
  attempts: z.array(z.object({
    id: z.string(), cycle_id: z.string(), source: z.string(), asset: z.string(),
    scope: z.enum(['source', 'expiry']), model_version: z.string(),
    expires_at: timestamp.nullable(), settlement_reference: z.string().nullable(),
    observed_at: timestamp.nullable(), started_at: timestamp, recorded_at: timestamp,
    status: z.enum(['accepted', 'partial', 'rejected', 'empty', 'unavailable', 'error']),
    reason: z.string().nullable(), diagnostics: z.unknown(),
  })),
}) });

/** Bounded recent-attempt audit, not a claim of current market-data readiness. */
export async function getOptionsCollection(asset: string, query: { source?: OptionsSource; expires_at?: string; scope?: 'source' | 'expiry'; limit: number }) {
  const now = new Date();
  try {
    const rows = await prisma.optionsCollectionAttempt.findMany({
      where: { asset, source: query.source, scope: query.scope,
        expiresAt: query.expires_at ? new Date(query.expires_at) : undefined, recordedAt: { lte: now } },
      orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }], take: query.limit,
    });
    return { asset, checked_at: now.toISOString(), attempts: rows.map((row) => ({
      id: row.id, cycle_id: row.cycleId, source: row.source, asset: row.asset, scope: row.scope,
      model_version: row.modelVersion, expires_at: row.expiresAt?.toISOString() ?? null,
      settlement_reference: row.settlementReference, observed_at: row.observedAt?.toISOString() ?? null,
      started_at: row.startedAt.toISOString(), recorded_at: row.recordedAt.toISOString(),
      status: row.status, reason: row.reason, diagnostics: row.diagnostics,
    })) };
  } catch (error) {
    logger.error({ err: error }, 'options collection audit unavailable');
    throw new AppError(503, 'OPTIONS_COLLECTION_UNAVAILABLE', 'Options collection diagnostics are temporarily unavailable.');
  }
}
