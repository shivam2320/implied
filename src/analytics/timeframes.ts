import type { MarketView } from './types.js';

/**
 * Shared expiry-timeframe buckets for "leaning over time" views (smart money,
 * sentiment). Markets are grouped by days-to-expiry so a read can be reported
 * per near-vs-far horizon. Ranges are lower-inclusive / upper-exclusive; the
 * last bucket is open-ended.
 */
export type Timeframe = 'daily' | 'weekly' | 'monthly' | 'longer';

export const TIMEFRAME_BUCKETS: Array<{
  key: Timeframe;
  label: string;
  minDays: number;
  maxDays: number;
}> = [
  { key: 'daily', label: 'Daily', minDays: 0, maxDays: 2 },
  { key: 'weekly', label: 'Weekly', minDays: 2, maxDays: 10 },
  { key: 'monthly', label: 'Monthly', minDays: 10, maxDays: 45 },
  { key: 'longer', label: 'Longer', minDays: 45, maxDays: Infinity },
];

/** Markets whose days-to-expiry fall within a bucket. */
export function marketsInTimeframe(
  markets: MarketView[],
  bucket: { minDays: number; maxDays: number },
  now: number,
): MarketView[] {
  return markets.filter((m) => {
    if (m.expiresAt == null) return false;
    const days = (m.expiresAt - now) / 86_400_000;
    return days >= bucket.minDays && days < bucket.maxDays;
  });
}
