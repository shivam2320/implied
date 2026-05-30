import type {
  MarketCategory,
  MarketType,
  MarketStatus,
  VolatilityRegime,
  SentimentLabel,
} from '@prisma/client';

/** The market structure discriminated union (mirrors `Market.structure` JSON). */
export type MarketStructure =
  | { kind: 'UP_DOWN'; direction: 'up' | 'down'; windowHours: number }
  | { kind: 'PRICE_RANGE'; lower: number | null; upper: number | null }
  | { kind: 'HIT_PRICE'; strike: number; comparator: 'gte' | 'lte' }
  | { kind: 'EVENT'; event: string }
  | { kind: 'UNKNOWN' };

/**
 * The canonical normalized market shape produced by the ingestion layer. This is
 * the contract between ingestion and persistence — source-specific quirks are
 * resolved before this point.
 */
export interface NormalizedMarket {
  externalId: string;
  source: string;
  title: string;
  slug: string;
  question: string | null;
  description: string | null;
  category: MarketCategory;
  marketType: MarketType;
  status: MarketStatus;
  asset: string | null;
  structure: MarketStructure;
  /** YES-outcome probability in [0,1]. */
  rawProbability: number | null;
  volumeUsd: number;
  liquidityUsd: number;
  expiresAt: Date | null;
  bestBid: number | null;
  bestAsk: number | null;
}

/** A single point on a probability-vs-price distribution curve. */
export interface DistributionPoint {
  price: number;
  probability: number; // density-weight at this node, normalized to sum 1
  cumulative: number; // CDF up to and including this node
}

export interface PriceDistribution {
  method: 'range-weighted' | 'hit-implied' | 'mixture';
  points: DistributionPoint[];
}

export interface ExpectedPriceResult {
  asset: string;
  horizon: string;
  expectedPrice: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  expectedMovePct: number | null;
  distribution: PriceDistribution | null;
  marketCount: number;
}

export interface VolatilityResult {
  asset: string;
  volatilityScore: number; // 0..1
  regime: VolatilityRegime;
  expectedMovePct: number | null;
  dispersion: number; // raw std/iqr of the implied distribution
}

export interface SentimentResult {
  asset: string;
  score: number; // -1..1
  label: SentimentLabel;
  momentum: number; // smoothed d(prob)/dt
  acceleration: number; // d2(prob)/dt2
  conviction: number; // 0..1
}

export interface BreakoutResult {
  asset: string;
  breakoutProbability: number; // 0..1
}

/** Internal event names emitted on the realtime bus and over websockets. */
export const RealtimeEvents = {
  MarketUpdated: 'market.updated',
  SignalCreated: 'signal.created',
  VolatilityChanged: 'volatility.changed',
  NarrativeShifted: 'narrative.shifted',
} as const;

export type RealtimeEventName = (typeof RealtimeEvents)[keyof typeof RealtimeEvents];

export interface RealtimeEnvelope<T = unknown> {
  event: RealtimeEventName;
  data: T;
  ts: string; // ISO timestamp
}
