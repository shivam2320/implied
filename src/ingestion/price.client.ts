import { config } from '../config/index.js';
import { logger } from '../lib/logger.js';

/**
 * Reference spot-price client.
 *
 * Backs distribution anchors, realized evaluation and spot context with prices.
 * Defaults to Coinbase's public spot endpoint (no API key, USD pairs):
 *   GET https://api.coinbase.com/v2/prices/{ASSET}-USD/spot → { data: { amount } }
 *
 * Each asset is fetched independently and failures are isolated, so one missing
 * pair never blocks the others.
 */
export interface SpotPrice {
  asset: string;
  price: number;
  receivedAt: Date;
}

async function fetchOne(asset: string): Promise<SpotPrice | null> {
  const url = `${config.ingestion.spotPriceUrl}/${asset}-USD/spot`;
  try {
    const res = await fetch(url, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(8_000),
    });
    if (!res.ok) {
      logger.warn({ asset, status: res.status }, 'spot price fetch non-200');
      return null;
    }
    const body = (await res.json()) as { data?: { amount?: string } };
    const amount = body.data?.amount ? parseFloat(body.data.amount) : NaN;
    if (!Number.isFinite(amount)) return null;
    return { asset, price: amount, receivedAt: new Date() };
  } catch (err) {
    logger.warn({ asset, err: (err as Error).message }, 'spot price fetch failed');
    return null;
  }
}

/** Fetch spot prices for the given assets concurrently; skips any that fail. */
export async function fetchSpotPrices(assets: string[]): Promise<SpotPrice[]> {
  const unique = [...new Set(assets.map((a) => a.toUpperCase()))];
  const results = await Promise.all(unique.map(fetchOne));
  return results.filter((r): r is SpotPrice => r !== null);
}
