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
  // Central estimate is the MEDIAN (robust to the fat upside tails common in
  // crypto prediction markets). The mean is intentionally not surfaced.
  medianPrice: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  medianMovePct: number | null;
  distribution: PriceDistribution | null;
  marketCount: number;
}

/**
 * Outcome Uncertainty (formerly "structural volatility"). Measures how dispersed
 * vs concentrated market beliefs are — the *shape* of the implied distribution.
 * This is NOT an expected-move forecast and NOT implied volatility.
 */
export interface OutcomeUncertaintyResult {
  asset: string;
  score: number; // 0..1 — higher = beliefs spread across many outcomes
  regime: VolatilityRegime; // persisted enum (LOW..EXTREME)
  dispersion: number; // coefficient of variation of the implied distribution
  entropy: number; // 0..1 — spread of probability mass across range bars
  directionalIndecision: number; // 0..1 — closeness of up/down markets to 50/50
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
  RegimeChanged: 'regime.changed',
  SurpriseDetected: 'surprise.detected',
  DistributionShifted: 'distribution.shifted',
} as const;

export type RealtimeEventName = (typeof RealtimeEvents)[keyof typeof RealtimeEvents];

export interface RealtimeEnvelope<T = unknown> {
  event: RealtimeEventName;
  data: T;
  ts: string; // ISO timestamp
}
