/**
 * Pluggable data-source interfaces (cross-cutting req #3) plus in-memory fakes for
 * tests and cold boot. The real implementations (Polymarket CLOB book reader,
 * Deribit vol reader, spot reader) live in the ingestion layer and satisfy these
 * same interfaces, so the pipeline can be replayed over historical data unchanged
 * (no look-ahead: every reader is queried with an explicit `atMs` timestamp).
 */

/** A point-in-time order-book snapshot for one market. */
export interface BookSnapshot {
  bestBid: number | null; // probability units 0..1
  bestAsk: number | null;
  depthWithin1cUsd: number; // standing $ within ±1¢ of mid, both sides
  lastUpdateMs: number; // epoch ms of the last book change
  oiUsd: number; // open interest / notional on the market
}

/** Raw market metadata + current book — the unit Module 1 consumes. */
export interface RawMarket {
  marketId: string;
  title: string;
  description?: string | null;
  expiryMs: number; // epoch ms of expiry
  sessionOpenPrice?: number | null; // S_open, required for UP_DOWN markets
  barrierState?: 'verified_not_hit' | 'hit' | null;
  barrierCheckedThroughMs?: number | null;
  referenceSource?: string | null;
  referenceObservedAtMs?: number | null;
  negRiskGroupId?: string | null; // markets sharing this are jointly constrained
  book: BookSnapshot;
}

/** Spot price feed. */
export interface SpotReader {
  /** Latest spot at-or-before `atMs`, or null. */
  spotAt(asset: string, atMs: number): number | null;
}

/** Options-implied vol feed (Deribit ATM IV), with realized-vol fallback upstream. */
export interface VolReader {
  /** Annualized ATM implied vol for the tenor nearest `tauYears`, or null. */
  atmIv(asset: string, tauYears: number, atMs: number): number | null;
}

/** Trailing realized-vol feed (fallback when options IV is unavailable). */
export interface RealizedVolReader {
  /** Annualized trailing realized vol of spot, or null. */
  realizedVol(asset: string, atMs: number): number | null;
}

// ─── Fakes ───────────────────────────────────────────────────────────────────────

export class FakeSpotReader implements SpotReader {
  constructor(private readonly prices: Record<string, number> = {}) {}
  set(asset: string, price: number): void {
    this.prices[asset] = price;
  }
  spotAt(asset: string): number | null {
    return this.prices[asset] ?? null;
  }
}

export class FakeVolReader implements VolReader {
  constructor(private readonly iv: Record<string, number> = {}) {}
  set(asset: string, annualizedIv: number): void {
    this.iv[asset] = annualizedIv;
  }
  atmIv(asset: string): number | null {
    return this.iv[asset] ?? null;
  }
}

export class FakeRealizedVolReader implements RealizedVolReader {
  constructor(private readonly rv: Record<string, number> = {}) {}
  set(asset: string, annualized: number): void {
    this.rv[asset] = annualized;
  }
  realizedVol(asset: string): number | null {
    return this.rv[asset] ?? null;
  }
}
