import type { MarketType } from '@prisma/client';
import type { MarketStructure } from '../types/domain.js';

/** A point in a probability time-series (epoch ms + probability). */
export interface SeriesPoint {
  t: number;
  p: number;
}

/**
 * Real per-outcome holder capital for a market, distilled from the holders
 * service. Legacy internal field names use "smart" for whale + dolphin +
 * insider-classified AUM and "retail" for shrimp AUM. This is a size/source
 * cohort split, not evidence of information advantage. Amounts are USD on each binary outcome (yes/no).
 * Only populated for binary yes/no markets that the holders service tracks.
 */
export interface MarketHolderData {
  capturedAt: number; // epoch ms
  yesAumUsd: number;
  noAumUsd: number;
  smartYesAumUsd: number;
  smartNoAumUsd: number;
  retailYesAumUsd: number;
  retailNoAumUsd: number;
  totalAumUsd: number;
  holders: number;
  /** Raw normalized upstream snapshot retained for descriptive API display. */
  raw?: unknown;
}

/** Lightweight market projection the engines operate on (no DB types leak in). */
export interface MarketView {
  id: string;
  title: string;
  marketType: MarketType;
  structure: MarketStructure;
  probability: number; // current YES probability 0..1
  volumeUsd: number;
  liquidityUsd: number;
  expiresAt: number | null; // epoch ms; drives horizon bucketing
  series: SeriesPoint[]; // chronological recent snapshots
  holders?: MarketHolderData | null; // real per-outcome capital, when synced
}

/** Everything the engines need to analyze a single asset, assembled by the service. */
export interface AssetMarketSet {
  asset: string;
  spot: number | null; // latest reference spot price
  spotSeries: Array<{ t: number; price: number }>;
  markets: MarketView[];
  horizon: string;
}
