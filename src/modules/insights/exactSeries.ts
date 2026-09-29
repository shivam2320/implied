import { NotFoundError } from '../../lib/errors.js';
import type { ExpiryBucket } from '../../analytics/sentimentCore/types.js';

const BUCKETS: ExpiryBucket[] = ['daily', 'weekly', 'monthly', 'longer'];

export interface ExactSeriesSelector {
  bucket?: ExpiryBucket;
  seriesId?: string;
  expiresAt?: string;
}

export function selectedExpiryMs(asset: string, selector: ExactSeriesSelector): number | null {
  if (selector.seriesId) {
    const prefix = `${asset}:`;
    if (!selector.seriesId.startsWith(prefix)) throw new NotFoundError('Implied distribution series', selector.seriesId);
    const millis = Number(selector.seriesId.slice(prefix.length));
    if (!Number.isFinite(millis)) throw new NotFoundError('Implied distribution series', selector.seriesId);
    return millis;
  }
  if (selector.expiresAt) {
    const millis = Date.parse(selector.expiresAt);
    if (!Number.isFinite(millis)) throw new NotFoundError('Implied distribution series', selector.expiresAt);
    return millis;
  }
  return null;
}

function primaryRows<T extends { bucket: string; expiresAt: Date | null }>(rows: T[]): T[] {
  return BUCKETS.map((bucket) => rows
    .filter((row) => row.bucket === bucket)
    .sort((a, b) => (a.expiresAt?.getTime() ?? Infinity) - (b.expiresAt?.getTime() ?? Infinity))[0])
    .filter((row): row is T => row != null);
}

export function selectExactSeries<T extends { bucket: string; expiresAt: Date | null }>(asset: string, rows: T[], selector: ExactSeriesSelector): T | undefined {
  const expiryMs = selectedExpiryMs(asset, selector);
  if (expiryMs != null) return rows.find((row) => row.expiresAt?.getTime() === expiryMs);
  const primary = primaryRows(rows);
  return selector.bucket ? primary.find((row) => row.bucket === selector.bucket) : primary[0];
}

export function selectPrimarySeries<T extends { bucket: string; expiresAt: Date | null }>(rows: T[]): T[] {
  return primaryRows(rows);
}

