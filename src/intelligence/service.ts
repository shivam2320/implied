import { prisma } from '../lib/prisma.js';
import { AppError, NotFoundError } from '../lib/errors.js';
import { fromOptions, fromPredictionMarket } from './distributions.js';
import { cursorScope, encodeCursor, decodeCursor } from './cursor.js';
import { config } from '../config/index.js';
import { logger } from '../lib/logger.js';
import { OPTIONS_SOURCES } from '../options/types.js';

export async function databaseRead<T>(operation: () => Promise<T>): Promise<T> {
  try { return await operation(); }
  catch (error) {
    const name = error instanceof Error ? error.name : '';
    const code = error && typeof error === 'object' && 'code' in error ? String(error.code) : '';
    if (name.startsWith('PrismaClient') || ['P1001', 'P1002', 'P1008', 'P1017', 'P2021', 'P2022', 'P2024'].includes(code)) {
      logger.error({ code, operation: 'intelligence_read' }, 'Intelligence database unavailable');
      throw new AppError(503, 'DISTRIBUTIONS_UNAVAILABLE', 'Distribution storage is temporarily unavailable.');
    }
    throw error;
  }
}

export interface HistoryQuery {
  source: 'paradex' | 'derive' | 'deribit' | 'delta-india' | 'delta-global' | 'polymarket';
  expires_at: string;
  model_version: string;
  as_of: string;
  from?: string;
  limit: number;
  offset: number;
  cursor?: string;
}

/** Discover exact persisted series without substituting today's model or expiry. */
export async function listSeries(query: { source: HistoryQuery['source']; as_of: string; offset: number; expires_at?: string }) {
  const at = new Date(query.as_of);
  const args = {
    by: ['expiresAt', 'modelVersion'] as ['expiresAt', 'modelVersion'],
    where: { asset: 'BTC', expiresAt: query.expires_at ? new Date(query.expires_at) : { not: null },
      observedAt: { lte: at, ...(config.retention.enabled ? { gte: new Date(Date.now() - config.retention.days * 86400000) } : {}) },
      recordedAt: { lte: at } },
    _max: { observedAt: true as const }, _count: { _all: true as const },
    orderBy: [{ expiresAt: 'desc' as const }, { modelVersion: 'asc' as const }],
    take: 51, skip: query.offset,
  };
  const rows = query.source === 'polymarket'
    ? await databaseRead(() => prisma.impliedDistributionSnapshot.groupBy(args))
    : await databaseRead(() => prisma.optionsDistributionSnapshot.groupBy({ ...args,
      where: { ...args.where, expiresAt: query.expires_at ? new Date(query.expires_at) : undefined, source: query.source } }));
  return { schema_version: '1', as_of: query.as_of, source: query.source,
    series: rows.slice(0, 50).map((row) => ({ expires_at: row.expiresAt!.toISOString(),
      model_version: row.modelVersion, latest_observed_at: row._max.observedAt!.toISOString(), snapshots: row._count._all })),
    next_offset: rows.length > 50 ? query.offset + 50 : null };
}

// Both event-time and system-time cutoffs are necessary to avoid backfill lookahead.
// Unknown legacy availability is excluded instead of fabricated from observedAt.
export async function history(query: HistoryQuery) {
  const asOf = new Date(query.as_of);
  const scope = cursorScope(query);
  const after = query.cursor ? decodeCursor(query.cursor, scope) : null;
  if (after && query.offset) throw new AppError(400, 'INVALID_CURSOR', 'Do not combine cursor and offset.');
  const args = { where: { asset: 'BTC', expiresAt: new Date(query.expires_at), modelVersion: query.model_version,
    observedAt: { lte: asOf, ...(config.retention.enabled || query.from ? {
      gte: new Date(Math.max(query.from ? Date.parse(query.from) : 0,
        config.retention.enabled ? Date.now() - config.retention.days * 86400000 : 0)),
    } : {}) }, recordedAt: { lte: asOf },
    ...(after ? { OR: [{ observedAt: { lt: new Date(after.at) } }, { observedAt: new Date(after.at), id: { lt: after.id } }] } : {}) },
    orderBy: [{ observedAt: 'desc' as const }, { id: 'desc' as const }], take: query.limit + 1, skip: query.offset };
  const rows = query.source === 'polymarket'
    ? (await databaseRead(() => prisma.impliedDistributionSnapshot.findMany(args))).map((r) => fromPredictionMarket(r, asOf))
    : (await databaseRead(() => prisma.optionsDistributionSnapshot.findMany({ ...args, where: { ...args.where, source: query.source } }))).map((r) => fromOptions(r, asOf));
  const page = rows.slice(0, query.limit);
  const last = page.at(-1);
  return { schema_version: '1', as_of: query.as_of, distributions: page,
    next_cursor: rows.length > query.limit && last ? encodeCursor(scope, last.observed_at, last.id) : null,
    next_offset: rows.length > query.limit ? query.offset + query.limit : null,
    legacy_policy: 'Rows with unknown recorded_at are excluded.' };
}

export async function getDistribution(id: string, asOf: string) {
  const date = new Date(asOf);
  const where = { id, asset: 'BTC', observedAt: { lte: date,
    ...(config.retention.enabled ? { gte: new Date(Date.now() - config.retention.days * 86400000) } : {}) },
    recordedAt: { lte: date } };
  const option = await databaseRead(() => prisma.optionsDistributionSnapshot.findFirst({ where }));
  if (option) return fromOptions(option, date);
  const prediction = await databaseRead(() => prisma.impliedDistributionSnapshot.findFirst({ where }));
  if (prediction) return fromPredictionMarket(prediction, date);
  throw new NotFoundError('Point-in-time BTC distribution', id);
}

/** Data readiness is distinct from HTTP liveness: successful jobs can yield no usable fits. */
export async function sourceStatus() {
  const now = new Date();
  const sources = [...OPTIONS_SOURCES, 'polymarket'];
  const rows = await Promise.all(sources.map(async (source) => {
    if (source !== 'polymarket' && !config.options.enabled) return { source, status: 'disabled', observed_at: null, distribution_id: null, model_version: null, expires_at: null, flags: [] };
    const where = { asset: 'BTC', expiresAt: { gt: now }, observedAt: { lte: now }, recordedAt: { lte: now } };
    const row = source === 'polymarket'
      ? await databaseRead(() => prisma.impliedDistributionSnapshot.findFirst({ where, orderBy: [{ observedAt: 'desc' }, { id: 'desc' }] }))
      : await databaseRead(() => prisma.optionsDistributionSnapshot.findFirst({ where: { ...where, source }, orderBy: [{ observedAt: 'desc' }, { id: 'desc' }] }));
    if (!row) return { source, status: 'unavailable', observed_at: null, distribution_id: null, model_version: null, expires_at: null, flags: ['no_recorded_snapshot'] };
    try {
      const record = 'payload' in row ? fromOptions(row, now) : fromPredictionMarket(row, now);
      const flags = record.quality.flags;
      const status = !record.quality.usable ? 'unusable' : flags.includes('stale') ? 'stale' : flags.includes('quote_freshness_unverified') ? 'unverified' : 'available';
      return { source, status, observed_at: record.observed_at, distribution_id: record.id, model_version: record.model_version, expires_at: record.expires_at, flags };
    } catch (error) {
      if (error instanceof AppError && error.statusCode === 422) return { source, status: 'invalid', observed_at: row.observedAt.toISOString(), distribution_id: row.id, model_version: row.modelVersion, expires_at: row.expiresAt?.toISOString() ?? null, flags: ['invalid_snapshot'] };
      throw error;
    }
  }));
  return { schema_version: '1', checked_at: now.toISOString(), ready: rows.some((row) => row.status === 'available'), sources: rows };
}
