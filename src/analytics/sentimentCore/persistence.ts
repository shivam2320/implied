/**
 * Persistence (cross-cutting req #4). All state that must survive a process
 * restart — warm-start fit params, the pre-tanh change history, momentum EWMA
 * state, previous mids/spot for the next momentum bar, and the debias models
 * (bonding-yield curve, favorite-longshot map) — lives in one serializable blob.
 *
 * Two stores are provided: an in-memory one for tests, and a JSON-file one for
 * production. Both satisfy the same `StateStore` interface.
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import type { ExpiryBucket, MixtureParams } from './types.js';
import type { MomentumState } from './momentum.js';
import type { PreTanhPoint } from './score.js';
import type { DebiasParams } from './debias.js';
import { coldDebiasParams } from './debias.js';
import { initMomentumState } from './momentum.js';
import type { VolBucketState } from './volatility.js';

export interface AssetState {
  warmParams: Partial<Record<ExpiryBucket, MixtureParams>>;
  preTanhHistory: Partial<Record<ExpiryBucket, PreTanhPoint[]>>;
  momentum: MomentumState;
  volatility: Partial<Record<ExpiryBucket, VolBucketState>>; // per-bucket vol state (Fix 4/8)
  prevMids: Record<string, number>; // marketId → last debiased mid (for ΔP)
  prevSpot: number | null; // last spot (for ΔS)
}

export interface SentimentCoreState {
  assets: Record<string, AssetState>;
  debias: DebiasParams; // single log-odds expansion params (calibrated or cold-start)
}

export function emptyAssetState(): AssetState {
  return { warmParams: {}, preTanhHistory: {}, momentum: initMomentumState(), volatility: {}, prevMids: {}, prevSpot: null };
}

export function emptyState(): SentimentCoreState {
  return { assets: {}, debias: coldDebiasParams() };
}

export function getAssetState(state: SentimentCoreState, asset: string): AssetState {
  return state.assets[asset] ?? emptyAssetState();
}

export interface StateStore {
  load(): SentimentCoreState;
  save(state: SentimentCoreState): void;
}

export class InMemoryStateStore implements StateStore {
  constructor(private state: SentimentCoreState = emptyState()) {}
  load(): SentimentCoreState {
    return this.state;
  }
  save(state: SentimentCoreState): void {
    this.state = state;
  }
}

/** JSON-file store (plain object graph → survives restart). */
export class JsonFileStateStore implements StateStore {
  constructor(private readonly path: string) {}
  load(): SentimentCoreState {
    if (!existsSync(this.path)) return emptyState();
    try {
      return JSON.parse(readFileSync(this.path, 'utf8')) as SentimentCoreState;
    } catch {
      return emptyState();
    }
  }
  save(state: SentimentCoreState): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(state), 'utf8');
  }
}
