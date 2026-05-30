import type { MarketType } from '@prisma/client';
import type { MarketStructure } from '../types/domain.js';

/** A point in a probability time-series (epoch ms + probability). */
export interface SeriesPoint {
  t: number;
  p: number;
}

/** Lightweight market projection the engines operate on (no DB types leak in). */
export interface MarketView {
  id: string;
  title: string;
  marketType: MarketType;
  structure: MarketStructure;
  probability: number; // current YES probability 0..1
  volumeUsd: number;
  series: SeriesPoint[]; // chronological recent snapshots
}

/** Everything the engines need to analyze a single asset, assembled by the service. */
export interface AssetMarketSet {
  asset: string;
  spot: number | null; // latest reference spot price
  spotSeries: Array<{ t: number; price: number }>;
  markets: MarketView[];
  horizon: string;
}
