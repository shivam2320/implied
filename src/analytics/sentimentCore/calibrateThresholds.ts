/**
 * calibrateThresholds.ts — level-threshold calibration harness (skeleton).
 *
 * The 0.85 / 0.90 / 0.98 tier table is currently *asserted*. This harness lets it
 * eventually be *fit* from data: for every level we ever declared, log the timeframe,
 * tier, strike, S(K), and — after the market resolves — whether price actually held
 * the declared side. Aggregating gives realized hold-rates per tier per timeframe;
 * if "daily / strong" declares a floor that holds only 82% of the time, the 0.90
 * threshold was too loose.
 *
 * Same shape as the sentiment `calibrate.ts` stub: everything downstream is wired;
 * only the historical data loader is a TODO. Run:
 *   tsx src/analytics/sentimentCore/calibrateThresholds.ts   (once the loader is filled)
 */
import type { ExpiryBucket } from './types.js';
import type { LevelStrength, CliffType } from './levels.js';

/** One declared level, logged at declaration time (no look-ahead). */
export interface DeclaredLevel {
  asset: string;
  bucket: ExpiryBucket;
  side: CliffType; // SUPPORT (floor) | RESISTANCE (ceiling)
  tier: LevelStrength;
  strike: number;
  survival: number; // S(K) at declaration
  expiryMs: number;
}

/** The same level after its market resolved. */
export interface ResolvedLevel extends DeclaredLevel {
  finishPrice: number; // spot at expiry
}

/** Did price hold the side the level declared? */
export function heldSide(l: ResolvedLevel): boolean {
  return l.side === 'SUPPORT' ? l.finishPrice >= l.strike : l.finishPrice <= l.strike;
}

export interface HoldRate {
  bucket: ExpiryBucket;
  tier: LevelStrength;
  side: CliffType;
  declared: number; // sample size
  heldRate: number; // realized fraction that held
  meanSurvival: number; // mean declared S(K) (what we asserted)
}

/** Realized hold-rate per (bucket, tier, side) — the calibration target. */
export function holdRates(resolved: ResolvedLevel[]): HoldRate[] {
  const groups = new Map<string, ResolvedLevel[]>();
  for (const l of resolved) {
    const key = `${l.bucket}|${l.tier}|${l.side}`;
    (groups.get(key) ?? groups.set(key, []).get(key)!).push(l);
  }
  const out: HoldRate[] = [];
  for (const [key, ls] of groups) {
    const [bucket, tier, side] = key.split('|') as [ExpiryBucket, LevelStrength, CliffType];
    const held = ls.filter(heldSide).length;
    out.push({
      bucket,
      tier,
      side,
      declared: ls.length,
      heldRate: held / ls.length,
      meanSurvival: ls.reduce((a, l) => a + (l.side === 'SUPPORT' ? l.survival : 1 - l.survival), 0) / ls.length,
    });
  }
  return out.sort((a, b) => a.bucket.localeCompare(b.bucket) || a.tier.localeCompare(b.tier));
}

/** TODO: load declared+resolved level history from persistence / stored snapshots. */
export function loadResolvedLevels(_opts: { fromMs: number; toMs: number }): ResolvedLevel[] {
  throw new Error('loadResolvedLevels: not implemented — wire the declared-level log + resolution source here');
}

export async function main(): Promise<void> {
  // const resolved = loadResolvedLevels({ fromMs, toMs });
  // console.table(holdRates(resolved)); // compare heldRate vs the asserted tier thresholds
  throw new Error('calibrateThresholds.main: fill in loadResolvedLevels to run');
}
