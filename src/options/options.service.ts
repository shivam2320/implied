import { Prisma, type OptionsDistributionSnapshot } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { config } from '../config/index.js';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { OptionsExchangeClient } from './exchanges.js';
import { evaluateOptionsDistribution, optionsDistributionSummary, OPTIONS_MODEL_VERSION } from './distribution.js';
import type { OptionsDistribution, OptionsSource } from './types.js';
import { validateOptionsSnapshot } from './validation.js';
import { persistCollection, type CollectionAttempt } from './collection.js';
import { AppError } from '../lib/errors.js';
import type { AdapterOmission } from './adapterDiagnostics.js';
import { setImmediate } from 'node:timers/promises';

const client = new OptionsExchangeClient(config.options);

/** Each venue/asset fails independently, including persistence failures. */
export async function runOptionsDistributionCycle(): Promise<void> {
  if (!config.options.enabled) return;
  const cycleId = randomUUID(), startedAt = new Date();
  let persistenceFailed = false;
  for (const asset of config.options.assets) {
    const omissions: AdapterOmission[][] = [[], [], [], []];
    const results = await Promise.allSettled([client.deribit(asset, omissions[0]), client.delta(asset, omissions[1]),
      client.derive(asset, omissions[2]), client.paradex(asset, omissions[3])]);
    for (const [index, result] of results.entries()) {
      const source = ['deribit', `delta-${config.options.deltaVenue}`, 'derive', 'paradex'][index]!;
      const base = { cycleId, source, asset, startedAt, modelVersion: OPTIONS_MODEL_VERSION };
      const attempts: CollectionAttempt[] = omissions[index]!.map((omission) => ({
        ...base, scope: 'expiry', expiresAt: new Date(omission.expiresAt),
        settlementReference: omission.settlementReference, status: omission.status,
        reason: omission.reason, diagnostics: omission.diagnostics,
      })), fits: OptionsDistribution[] = [];
      const unsupported = asset !== 'BTC' && ['derive', 'paradex'].includes(source);
      if (result.status === 'fulfilled') for (const chain of result.value) {
        const attempt: CollectionAttempt = { ...base, scope: 'expiry',
          expiresAt: validDate(chain.expiresAt), observedAt: validDate(chain.observedAt),
          settlementReference: chain.settlementReference, status: 'rejected', diagnostics: {} };
        try {
          if (chain.source !== source || chain.asset !== asset) {
            attempt.reason = 'chain_identity_mismatch';
          } else {
            const evaluated = evaluateOptionsDistribution(chain);
            attempt.reason = evaluated.reason;
            attempt.diagnostics = evaluated.diagnostics as unknown as Prisma.InputJsonValue;
            if (evaluated.fit) {
              // Use the same metadata/quality gate as customer-facing reads.
              const { quality } = validateOptionsSnapshot(snapshotForFit(evaluated.fit), new Date());
              if (!quality.usable) attempt.reason = 'unusable_fit';
              else { fits.push(evaluated.fit); attempt.status = 'accepted'; }
            }
          }
        } catch (err) {
          logger.error({ err, source, asset, expiresAt: attempt.expiresAt }, 'options expiry failed');
          attempt.status = 'error'; attempt.reason = 'fit_error';
        }
        attempts.push(attempt);
        // Let queue locks, heartbeats and shutdown signals progress between fits.
        await setImmediate();
      }
      if (result.status === 'rejected') logger.warn({ err: result.reason, source, asset }, 'options feed unavailable');
      const status = unsupported || result.status === 'rejected' ? 'unavailable' : !attempts.length ? 'empty' :
        fits.length === attempts.length ? 'accepted' : fits.length ? 'partial' : 'rejected';
      attempts.push({ ...base, scope: 'source', status,
        reason: unsupported ? 'unsupported_asset' : result.status === 'rejected' ? 'feed_unavailable' :
          !attempts.length ? 'no_chains' : omissions[index]!.length ? 'one_or_more_expiries_omitted' :
            fits.length !== attempts.length ? 'one_or_more_fits_rejected' : null,
        diagnostics: { chains: result.status === 'fulfilled' ? result.value.length : 0, fitted_chains: fits.length,
          omitted_expiries: omissions[index]!.length } });
      try {
        await persistCollection(fits, attempts);
        logger.info({ source, asset, status, fits: fits.length, cycleId }, 'options collection recorded');
      } catch (err) {
        persistenceFailed = true;
        logger.error({ err, source, asset, cycleId }, 'options collection persistence failed');
      }
    }
  }
  if (persistenceFailed) throw new Error('Options collection persistence failed; healthy venues were processed.');
}

function validDate(time: number): Date | null {
  const date = new Date(time);
  return Number.isFinite(date.getTime()) ? date : null;
}

function snapshotForFit(fit: OptionsDistribution): OptionsDistributionSnapshot {
  return { id: fit.series_id, asset: fit.asset, source: fit.source, modelVersion: fit.model_version,
    expiresAt: new Date(fit.expires_at), observedAt: new Date(fit.observed_at), recordedAt: null,
    settlementReference: fit.settlement_reference, payload: fit as unknown as Prisma.JsonValue };
}

export async function getOptionsDistributions(asset: string, source?: OptionsSource, expiresAt?: string) {
  const now = new Date();
  // Prisma distinct deduplicates in JS. Select IDs in Postgres before fetching
  // large JSON evidence, rather than transferring a full day of every expiry.
  const rows = await prisma.$queryRaw<OptionsDistributionSnapshot[]>(Prisma.sql`
    SELECT snapshot.* FROM "OptionsDistributionSnapshot" snapshot JOIN (
      SELECT DISTINCT ON ("source", "expiresAt", "settlementReference") "id"
      FROM "OptionsDistributionSnapshot"
      WHERE "asset" = ${asset} AND "modelVersion" = ${OPTIONS_MODEL_VERSION}
        AND "expiresAt" > ${now}
        AND "observedAt" BETWEEN ${new Date(now.getTime() - 86_400_000)} AND ${now}
        ${source ? Prisma.sql`AND "source" = ${source}` : Prisma.empty}
        ${expiresAt ? Prisma.sql`AND "expiresAt" = ${new Date(expiresAt)}` : Prisma.empty}
      ORDER BY "source", "expiresAt", "settlementReference", "observedAt" DESC, "id" DESC
    ) latest ON latest."id" = snapshot."id"
  `);
  const rejected: Array<{ id: string; source: string; expires_at: string; status: 'invalid' | 'unusable'; reasons: string[] }> = [];
  const distributions = rows.flatMap((row) => {
    try {
      const { fit, quality } = validateOptionsSnapshot(row, now);
      if (!quality.usable) {
        rejected.push({ id: row.id, source: row.source, expires_at: row.expiresAt.toISOString(), status: 'unusable', reasons: quality.flags });
        return [];
      }
      const distribution = optionsDistributionSummary(fit.distribution.components, fit.spot);
      if (![distribution.median, distribution.p05, distribution.p25, distribution.p75, distribution.p95,
        distribution.probability_above_spot, ...distribution.points.flatMap((point) => [point.price, point.density, point.cumulative])].every(Number.isFinite)) {
        throw new AppError(422, 'INVALID_DISTRIBUTION', 'Distribution plotting values are invalid.');
      }
      return [{ ...fit, distribution, id: row.id, recorded_at: row.recordedAt?.toISOString() ?? null,
        series_id: `${row.modelVersion}:${row.source}:${row.asset}:${row.expiresAt.getTime()}:${row.settlementReference}`,
        quality_flags: quality.flags, availability: quality.flags.includes('stale') ? 'stale' as const : 'available' as const }];
    } catch (error) {
      if (!(error instanceof AppError) || error.statusCode !== 422) throw error;
      rejected.push({ id: row.id, source: row.source, expires_at: row.expiresAt.toISOString(), status: 'invalid', reasons: ['invalid_snapshot'] });
      return [];
    }
  }).sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at) || a.source.localeCompare(b.source));
  return {
    asset, model_version: OPTIONS_MODEL_VERSION,
    availability: config.options.enabled && distributions.some((d) => d.availability === 'available') ? 'available' : 'unavailable',
    sources: (source ? [source] : ['deribit', `delta-${config.options.deltaVenue}`, 'derive', 'paradex']).map((venue) => ({
      source: venue,
      status: !config.options.enabled ? 'disabled' :
        distributions.some((d) => d.source === venue && d.availability === 'available') ? 'available' :
          distributions.some((d) => d.source === venue) ? 'stale' :
            rejected.find((d) => d.source === venue)?.status ?? 'unavailable',
    })),
    distributions, rejected_distributions: rejected,
  };
}
