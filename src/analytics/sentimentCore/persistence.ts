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
import type { DebiasCalibrationReport, DebiasParams } from './debias.js';
import { coldDebiasParams } from './debias.js';
import { initMomentumState } from './momentum.js';
import type { VolBucketState } from './volatility.js';

export interface AssetState {
  warmParams: Partial<Record<ExpiryBucket, MixtureParams>>;
  preTanhHistory: Partial<Record<ExpiryBucket, PreTanhPoint[]>>;
  momentum: MomentumState;
  volatility: Partial<Record<ExpiryBucket, VolBucketState>>; // per-bucket vol state (Fix 4/8)
  warmParamsBySeries: Record<string, MixtureParams>;
  preTanhHistoryBySeries: Record<string, PreTanhPoint[]>;
  volatilityBySeries: Record<string, VolBucketState>;
  prevMids: Record<string, number>; // marketId → last debiased mid (for ΔP)
  prevSpot: number | null; // last spot (for ΔS)
}

export interface SentimentCoreState {
  assets: Record<string, AssetState>;
  debias: DebiasParams; // single log-odds expansion params (calibrated or cold-start)
  debiasMeta?: DebiasCalibrationReport;
}

export function emptyAssetState(): AssetState {
  return { warmParams: {}, preTanhHistory: {}, momentum: initMomentumState(), volatility: {}, warmParamsBySeries: {}, preTanhHistoryBySeries: {}, volatilityBySeries: {}, prevMids: {}, prevSpot: null };
}

export function emptyState(): SentimentCoreState {
  return { assets: {}, debias: coldDebiasParams() };
}

function record(value: unknown): Record<string, unknown> {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

/**
 * Upgrade a persisted state blob to the current shape. Redis/file state can
 * outlive deployments, so newly-added state fields must never be assumed to be
 * present just because TypeScript's compile-time interface contains them.
 */
export function normalizeSentimentCoreState(value: unknown): SentimentCoreState {
  const raw = record(value);
  const rawAssets = record(raw.assets);
  const assets: Record<string, AssetState> = {};

  for (const [asset, value] of Object.entries(rawAssets)) {
    const current = record(value);
    const base = emptyAssetState();
    const rawMomentum = record(current.momentum);
    assets[asset] = {
      warmParams: record(current.warmParams) as AssetState['warmParams'],
      preTanhHistory: record(current.preTanhHistory) as AssetState['preTanhHistory'],
      momentum: {
        ...base.momentum,
        ...rawMomentum,
        history: Array.isArray(rawMomentum.history) ? rawMomentum.history as MomentumState['history'] : [],
      },
      volatility: record(current.volatility) as AssetState['volatility'],
      warmParamsBySeries: record(current.warmParamsBySeries) as AssetState['warmParamsBySeries'],
      preTanhHistoryBySeries: record(current.preTanhHistoryBySeries) as AssetState['preTanhHistoryBySeries'],
      volatilityBySeries: record(current.volatilityBySeries) as AssetState['volatilityBySeries'],
      prevMids: record(current.prevMids) as AssetState['prevMids'],
      prevSpot: typeof current.prevSpot === 'number' ? current.prevSpot : null,
    };
  }

  const cold = coldDebiasParams();
  const rawDebias = record(raw.debias);
  return {
    assets,
    debias: {
      alpha: typeof rawDebias.alpha === 'number' ? rawDebias.alpha : cold.alpha,
      beta0: typeof rawDebias.beta0 === 'number' ? rawDebias.beta0 : cold.beta0,
      beta1: typeof rawDebias.beta1 === 'number' ? rawDebias.beta1 : cold.beta1,
    },
    ...(raw.debiasMeta ? { debiasMeta: raw.debiasMeta as unknown as DebiasCalibrationReport } : {}),
  };
}

export function getAssetState(state: SentimentCoreState, asset: string): AssetState {
  return normalizeSentimentCoreState(state).assets[asset] ?? emptyAssetState();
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
      return normalizeSentimentCoreState(JSON.parse(readFileSync(this.path, 'utf8')));
    } catch {
      return emptyState();
    }
  }
  save(state: SentimentCoreState): void {
    mkdirSync(dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(state), 'utf8');
  }
}
