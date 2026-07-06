import type {
  AssetMarketSet,
  MarketView,
  SeriesPoint,
  MarketHolderData,
} from '../src/analytics/types.js';
import type { MarketStructure } from '../src/types/domain.js';

/** Test fixture builders for the pure analytics engines. */

/** Attach real holder capital (smart vs retail AUM per outcome) to a market. */
export function withHolders(
  m: MarketView,
  c: { smartYes: number; smartNo: number; retailYes: number; retailNo: number },
): MarketView {
  const yesAum = c.smartYes + c.retailYes;
  const noAum = c.smartNo + c.retailNo;
  const holders: MarketHolderData = {
    capturedAt: Date.now(),
    yesAumUsd: yesAum,
    noAumUsd: noAum,
    smartYesAumUsd: c.smartYes,
    smartNoAumUsd: c.smartNo,
    retailYesAumUsd: c.retailYes,
    retailNoAumUsd: c.retailNo,
    totalAumUsd: yesAum + noAum,
    holders: 100,
  };
  return { ...m, holders };
}

export function hit(
  strike: number,
  comparator: 'gte' | 'lte',
  probability: number,
  volumeUsd = 1_000_000,
  opts: { id?: string; expiresAt?: number; series?: SeriesPoint[] } = {},
): MarketView {
  const structure: MarketStructure = { kind: 'HIT_PRICE', strike, comparator };
  return {
    id: opts.id ?? `hit-${strike}-${comparator}`,
    title: `${comparator === 'gte' ? 'reach' : 'dip to'} $${strike}`,
    marketType: 'HIT_PRICE',
    structure,
    probability,
    volumeUsd,
    liquidityUsd: Math.round(volumeUsd * 0.2),
    expiresAt: opts.expiresAt ?? Date.now() + 30 * 86_400_000,
    series: opts.series ?? [],
  };
}

export function range(
  lower: number | null,
  upper: number | null,
  probability: number,
  volumeUsd = 1_000_000,
  opts: { id?: string; expiresAt?: number } = {},
): MarketView {
  const structure: MarketStructure = { kind: 'PRICE_RANGE', lower, upper };
  return {
    id: opts.id ?? `range-${lower}-${upper}`,
    title: `between $${lower} and $${upper}`,
    marketType: 'PRICE_RANGE',
    structure,
    probability,
    volumeUsd,
    liquidityUsd: Math.round(volumeUsd * 0.2),
    expiresAt: opts.expiresAt ?? Date.now() + 30 * 86_400_000,
    series: [],
  };
}

export function upDown(
  direction: 'up' | 'down',
  probability: number,
  volumeUsd = 1_000_000,
  series: SeriesPoint[] = [],
): MarketView {
  return {
    id: `updown-${direction}`,
    title: `${direction} today`,
    marketType: 'UP_DOWN',
    structure: { kind: 'UP_DOWN', direction, windowHours: 24 },
    probability,
    volumeUsd,
    liquidityUsd: Math.round(volumeUsd * 0.2),
    expiresAt: Date.now() + 86_400_000,
    series,
  };
}

export function assetSet(markets: MarketView[], over: Partial<AssetMarketSet> = {}): AssetMarketSet {
  return {
    asset: 'BTC',
    horizon: '30d',
    spot: 100_000,
    spotSeries: [],
    markets,
    ...over,
  };
}
