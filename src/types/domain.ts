import type {
  MarketCategory,
  MarketType,
  MarketStatus,
  VolatilityRegime,
  SentimentLabel,
} from '@prisma/client';

/** The market structure discriminated union (mirrors `Market.structure` JSON). */
export type MarketStructure =
  | { kind: 'UP_DOWN'; direction: 'up' | 'down'; windowHours: number; windowMinutes?: number }
  | { kind: 'PRICE_RANGE'; lower: number | null; upper: number | null }
  | { kind: 'HIT_PRICE'; strike: number; comparator: 'gte' | 'lte'; basis?: 'terminal' | 'touch' }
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
  /** YES outcome token used by Polymarket's CLOB. */
  clobTokenId: string | null;
  /** Beginning of the contract's measurement window, not market creation time. */
  observationStartedAt: Date | null;
  /** Exact reference fixed by the contract's named resolution source. */
  referencePrice: number | null;
  referenceSource: string | null;
  referenceWindowSeconds: number | null;
  referenceObservedAt: Date | null;
  barrierState: 'verified_not_hit' | 'hit' | null;
  barrierCheckedThrough: Date | null;
  barrierExtremePrice: number | null;
  barrierHitAt: Date | null;
  expiresAt: Date | null;
  bestBid: number | null;
  bestAsk: number | null;
  /** Executable YES-book notional within one cent of the best quotes. */
  depthWithin1cUsd: number | null;
  bidDepthWithin1cUsd: number | null;
  askDepthWithin1cUsd: number | null;
  bookUpdatedAt: Date | null;
  bookReceivedAt: Date | null;
  bookObservedAtSource: 'exchange' | 'received_fallback' | null;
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
  MeasurementsUpdated: 'measurements.updated',
  MarketUpdated: 'market.updated',
  VolatilityChanged: 'volatility.changed',
  NarrativeShifted: 'narrative.shifted',
  RegimeChanged: 'regime.changed',
  SurpriseDetected: 'surprise.detected',
  DistributionShifted: 'distribution.shifted',
} as const;

export type RealtimeEventName = (typeof RealtimeEvents)[keyof typeof RealtimeEvents];

export interface RealtimeEventPayloadMap {
  'measurements.updated': {
    asset: string;
    observedAt: string;
    modelVersion: string;
    seriesIds: string[];
    reason: 'canonical_cycle_completed';
  };
  'market.updated': { id: string; externalId: string; asset: string | null; probability: number | null };
  'volatility.changed': { asset: string; horizon: string; from: string; to: string; volatilityScore: number };
  'narrative.shifted': { key: string; label: string; aggregateProbability: number; momentum: number; direction: 'rising' | 'falling'; affectedAssets: string[] };
  'regime.changed': { regime: string; riskOnScore: number; riskOffScore: number; from: string | null };
  'surprise.detected': { id: string; asset: string | null; probability: number | null; delta: number };
  'distribution.shifted': { asset: string; horizon: string; signal: string; shiftPct: number | null; velocity: number | null };
}

export interface RealtimeEnvelope<E extends RealtimeEventName = RealtimeEventName> {
  version: 1;
  id: string;
  event: E;
  data: RealtimeEventPayloadMap[E];
  ts: string; // ISO timestamp
}
