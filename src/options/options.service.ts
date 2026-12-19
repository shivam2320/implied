import type { Prisma } from '@prisma/client';
import { config } from '../config/index.js';
import { prisma } from '../lib/prisma.js';
import { logger } from '../lib/logger.js';
import { OptionsExchangeClient } from './exchanges.js';
import { fitOptionsDistribution, MAX_QUOTE_AGE_MS, OPTIONS_MODEL_VERSION } from './distribution.js';
import type { OptionsDistribution, OptionsSource } from './types.js';

const client = new OptionsExchangeClient(config.options);

/** Each venue/asset fails independently, including persistence failures. */
export async function runOptionsDistributionCycle(): Promise<void> {
  if (!config.options.enabled) return;
  for (const asset of config.options.assets) {
    const results = await Promise.allSettled([client.deribit(asset), client.delta(asset), client.derive(asset), client.paradex(asset)]);
    for (const [index, result] of results.entries()) {
      const source = ['deribit', `delta-${config.options.deltaVenue}`, 'derive', 'paradex'][index];
      if (result.status === 'rejected') {
        logger.warn({ err: result.reason, source, asset }, 'options feed unavailable');
        continue;
      }
      try {
        const fits = result.value.map(fitOptionsDistribution).filter((fit): fit is OptionsDistribution => fit !== null);
        if (fits.length) await prisma.optionsDistributionSnapshot.createMany({
          data: fits.map((fit) => ({ source: fit.source, asset: fit.asset, expiresAt: new Date(fit.expires_at),
            observedAt: new Date(fit.observed_at), settlementReference: fit.settlement_reference,
            modelVersion: fit.model_version, payload: fit as unknown as Prisma.InputJsonValue })),
          skipDuplicates: true,
        });
        logger.info({ source, asset, chains: result.value.length, fits: fits.length }, 'options distributions refreshed');
      } catch (err) {
        logger.error({ err, source, asset }, 'options distributions failed');
      }
    }
  }
}

export function optionsAvailability(fit: OptionsDistribution, nowMs: number): 'available' | 'stale' {
  return nowMs - Date.parse(fit.quality.oldest_quote_at) <= MAX_QUOTE_AGE_MS &&
    nowMs - Date.parse(fit.observed_at) <= MAX_QUOTE_AGE_MS ? 'available' : 'stale';
}

export async function getOptionsDistributions(asset: string, source?: OptionsSource, expiresAt?: string) {
  const now = new Date();
  const rows = await prisma.optionsDistributionSnapshot.findMany({
    where: { asset, ...(source ? { source } : {}), modelVersion: OPTIONS_MODEL_VERSION,
      expiresAt: expiresAt ? { equals: new Date(expiresAt), gt: now } : { gt: now },
      observedAt: { gte: new Date(now.getTime() - 86_400_000), lte: now } },
    orderBy: { observedAt: 'desc' }, distinct: ['source', 'expiresAt', 'settlementReference'],
  });
  const distributions = rows.map((row) => {
    const fit = row.payload as unknown as OptionsDistribution;
    return { ...fit, availability: optionsAvailability(fit, now.getTime()) };
  }).sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at) || a.source.localeCompare(b.source));
  return {
    asset, model_version: OPTIONS_MODEL_VERSION,
    availability: distributions.some((d) => d.availability === 'available') ? 'available' : 'unavailable',
    sources: (source ? [source] : ['deribit', `delta-${config.options.deltaVenue}`, 'derive', 'paradex']).map((venue) => ({
      source: venue,
      status: !config.options.enabled ? 'disabled' : distributions.some((d) => d.source === venue && d.availability === 'available') ? 'available' : 'unavailable',
    })),
    distributions,
  };
}
