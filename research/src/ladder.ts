/**
 * research/ — shared ladder parsing + constraint building.
 *
 * Factored out of extract.ts so the variant extractor and the baseline verifier build
 * EXACTLY the same constraints from the same rows; any before/after difference must
 * come from the fit variant, not from two slightly different parsers.
 *
 * Read-only w.r.t. production: imports config/types only.
 */
import { readFileSync } from 'node:fs';
import { basename } from 'node:path';
import { defaultSentimentCoreConfig as CFG } from '../../src/analytics/sentimentCore/config.js';
import type { ExpiryBucket, MarketConstraint } from '../../src/analytics/sentimentCore/types.js';

export const YEAR_MIN = 365.25 * 24 * 60;
export const VOL_WINDOW_MIN = 240;
export const VOL_MIN_RETURNS = 30;

export interface Row {
  strike: number;
  yesMid: number;
}
export interface Snapshot {
  ts: string;
  spot: number;
  minsToExpiry: number;
  rows: Row[];
}

/** Parse by HEADER NAME (production's scripts/replay-fit.ts indexes positionally
 *  against an older layout and no longer lines up with these files). */
export function parseCsv(path: string): Snapshot[] {
  const text = readFileSync(path, 'utf8');
  const lines = text.split('\n');
  const header = (lines[0] ?? '').split(',');
  const col = (name: string): number => {
    const i = header.indexOf(name);
    if (i < 0) throw new Error(`${basename(path)}: missing column "${name}"`);
    return i;
  };
  const iTs = col('ts');
  const iStrike = col('strike');
  const iMid = col('yes_mid');
  const iClose = col('btc_close');
  const iMins = col('minutes_to_expiry');
  const iLm = col('log_moneyness');

  const byTs = new Map<string, Snapshot>();
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const f = line.split(',');
    const yesMid = Number(f[iMid]);
    const strike = Number(f[iStrike]);
    const spot = Number(f[iClose]);
    const mins = Number(f[iMins]);
    const lm = Number(f[iLm]);
    if (!Number.isFinite(yesMid) || !Number.isFinite(strike) || !Number.isFinite(spot) || spot <= 0) continue;
    if (!Number.isFinite(mins)) continue;
    if (yesMid === 0.5 && Math.abs(lm) > 0.05) continue; // un-booked backfill padding

    const ts = f[iTs]!;
    let snap = byTs.get(ts);
    if (!snap) {
      snap = { ts, spot, minsToExpiry: mins, rows: [] };
      byTs.set(ts, snap);
    }
    snap.rows.push({ strike, yesMid });
  }

  const snaps = [...byTs.values()];
  for (const s of snaps) s.rows.sort((a, b) => a.strike - b.strike);
  snaps.sort((a, b) => a.ts.localeCompare(b.ts));
  return snaps;
}

/** Trailing annualized realized vol using only bars at or before `end` (point-in-time). */
export function trailingAnnualVol(spots: number[], end: number): number {
  const start = Math.max(1, end - VOL_WINDOW_MIN + 1);
  const rets: number[] = [];
  for (let i = start; i <= end; i++) {
    const a = spots[i - 1]!;
    const b = spots[i]!;
    if (a > 0 && b > 0) rets.push(Math.log(b / a));
  }
  if (rets.length < VOL_MIN_RETURNS) return CFG.fit.fallbackAnnualVol;
  const m = rets.reduce((s, x) => s + x, 0) / rets.length;
  const v = rets.reduce((s, x) => s + (x - m) ** 2, 0) / (rets.length - 1);
  const ann = Math.sqrt(v) * Math.sqrt(YEAR_MIN);
  return Number.isFinite(ann) && ann > 0 ? ann : CFG.fit.fallbackAnnualVol;
}

export function bucketFor(tauDays: number): ExpiryBucket {
  const b = CFG.buckets;
  if (tauDays < b.daily[1]) return 'daily';
  if (tauDays < b.weekly[1]) return 'weekly';
  if (tauDays < b.monthly[1]) return 'monthly';
  return 'longer';
}

export function toConstraints(snap: Snapshot): MarketConstraint[] {
  const tauYears = Math.max(snap.minsToExpiry, 0) / YEAR_MIN;
  const bucket = bucketFor(tauYears * 365.25);
  return snap.rows.map((r) => ({
    marketId: String(r.strike),
    kind: 'ABOVE' as const,
    strikes: [r.strike] as const,
    pRaw: r.yesMid,
    pDebiased: r.yesMid,
    weight: 1,
    tauYears,
    tauHours: tauYears * 365.25 * 24,
    expiryBucket: bucket,
    depthUsd: 0,
    oiUsd: 0,
    bullishSign: 1 as const,
  }));
}
