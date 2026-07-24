/**
 * Direction A — Does the prediction market lead BTC spot?
 *
 * Per bar we build a near-the-money "belief surprise" signal: the weighted mean of
 * the ladder's residuals (odds moves NOT explained by the contemporaneous spot move).
 * Positive = the crowd got more bullish than spot justified. Then we ask whether that
 * signal predicts the FUTURE BTC return:
 *
 *     futureReturn[t+gap, t+gap+H] ≈ corr · signal(t)
 *   corr > 0 → crowd LEADS spot (real edge)   corr ≈ 0 → no lead   corr < 0 → crowd overreacts
 *
 * signal(t) uses spot(t); the outcome uses spot(t+gap..). gap≥1 makes them share no
 * price point, killing the spurious correlation from spot(t) tick noise (same fix as P3).
 * A spot-autocorrelation baseline (past return → future return) is shown for context:
 * the belief signal only "leads" if it beats BTC's own momentum.
 *
 * Run:  tsx scripts/replay-leadlag.ts [csvPathOrDir] [strideMin]
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fitBucket } from '../src/analytics/sentimentCore/distribution.js';
import { marketDelta } from '../src/analytics/sentimentCore/momentum.js';
import { defaultSentimentCoreConfig as CFG } from '../src/analytics/sentimentCore/config.js';
import type { ExpiryBucket, MarketConstraint, MixtureParams } from '../src/analytics/sentimentCore/types.js';

const YEAR_MIN = 365.25 * 24 * 60;
const DEFAULT_PATH = '../polymarket-btc-dataset/data/exports';
const LOOKBACK_MIN = 5;
const HORIZONS = [5, 15, 30, 60]; // forward minutes
const GAPS = [0, 1];
const NTM_SIGMA = CFG.volatility.ntmSigma; // 0.1
const NTM_FLOOR = CFG.volatility.ntmFloor;

interface Snap { epochMin: number; spot: number; minsToExpiry: number; mids: Map<number, number>; }

function parseSnaps(path: string): { byMin: Map<number, Snap>; order: Snap[] } {
  const lines = readFileSync(path, 'utf8').split('\n');
  const byMin = new Map<number, Snap>();
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const f = lines[i]!.split(',');
    const strike = Number(f[3]); const mid = Number(f[4]); const spot = Number(f[11]);
    const mins = Number(f[13]); const lm = Number(f[14]);
    if (!Number.isFinite(mid) || !Number.isFinite(strike) || !Number.isFinite(spot) || spot <= 0) continue;
    if (mid === 0.5 && Math.abs(lm) > 0.05) continue;
    const epochMin = Math.round(new Date(f[0]!.replace(' ', 'T') + 'Z').getTime() / 60000);
    let s = byMin.get(epochMin);
    if (!s) { s = { epochMin, spot, minsToExpiry: mins, mids: new Map() }; byMin.set(epochMin, s); }
    s.mids.set(strike, mid);
  }
  return { byMin, order: [...byMin.values()].sort((a, b) => a.epochMin - b.epochMin) };
}

function bucketFor(tauDays: number): ExpiryBucket {
  const b = CFG.buckets;
  if (tauDays < b.daily[1]) return 'daily';
  if (tauDays < b.weekly[1]) return 'weekly';
  if (tauDays < b.monthly[1]) return 'monthly';
  return 'longer';
}
function constraintsAt(s: Snap): MarketConstraint[] {
  const tauYears = Math.max(s.minsToExpiry, 0) / YEAR_MIN;
  const bucket = bucketFor(tauYears * 365.25);
  return [...s.mids.entries()].map(([strike, mid]) => ({
    marketId: String(strike), kind: 'ABOVE' as const, strikes: [strike] as const, pRaw: mid, pDebiased: mid,
    weight: 1, tauYears, tauHours: tauYears * 365.25 * 24, expiryBucket: bucket, depthUsd: 0, oiUsd: 0, bullishSign: 1 as const,
  }));
}
function ntm(strike: number, spot: number): number {
  const d = Math.abs(strike - spot) / spot;
  return Math.exp(-(d * d) / (2 * NTM_SIGMA * NTM_SIGMA));
}

class Reg {
  n = 0; sx = 0; sy = 0; sxx = 0; sxy = 0; syy = 0; same = 0; opp = 0;
  add(x: number, y: number): void {
    this.n++; this.sx += x; this.sy += y; this.sxx += x * x; this.sxy += x * y; this.syy += y * y;
    if (x !== 0) { if (x > 0 === y > 0) this.same++; else this.opp++; }
  }
  corr(): number {
    const dx = this.n * this.sxx - this.sx * this.sx, dy = this.n * this.syy - this.sy * this.sy;
    return dx <= 0 || dy <= 0 ? NaN : (this.n * this.sxy - this.sx * this.sy) / Math.sqrt(dx * dy);
  }
  hit(): number { const t = this.same + this.opp; return t ? this.same / t : NaN; }
}

// gap*1000+H → Reg for the belief signal; and a spot-autocorr baseline per (gap,H).
const key = (g: number, H: number) => g * 1000 + H;
const sig = new Map<number, Reg>();
const base = new Map<number, Reg>();
// gap=1 pairs for decile spread: H → arrays.
const pairs = new Map<number, { s: number[]; r: number[] }>();
for (const g of GAPS) for (const H of HORIZONS) { sig.set(key(g, H), new Reg()); base.set(key(g, H), new Reg()); }
for (const H of HORIZONS) pairs.set(H, { s: [], r: [] });

function replayFile(path: string, stride: number): number {
  const { byMin, order } = parseSnaps(path);
  if (order.length < 3) return 0;
  let warm: MixtureParams | null = null; let bars = 0;

  for (let k = 0; k < order.length; k += stride) {
    const s = order[k]!;
    const back = byMin.get(s.epochMin - LOOKBACK_MIN);
    if (!back) continue;
    const cons = constraintsAt(s);
    if (cons.length < 3) continue;
    const fit = fitBucket({ spot: s.spot, constraints: cons, sigmaRef: CFG.fit.fallbackAnnualVol, warmStart: warm, cfg: CFG });
    if (!fit) continue;
    warm = fit.params; bars++;

    // Near-the-money weighted mean residual = belief surprise.
    const dSback = s.spot - back.spot;
    let wSum = 0, sSum = 0;
    for (const c of cons) {
      const strike = Number(c.marketId);
      const midBack = back.mids.get(strike);
      if (midBack == null) continue;
      const w = ntm(strike, s.spot);
      if (w < NTM_FLOOR) continue;
      const resid = (s.mids.get(strike)! - midBack) - marketDelta(c, fit.params, s.spot, CFG) * dSback;
      wSum += w; sSum += w * resid;
    }
    if (wSum <= 0) continue;
    const signal = sSum / wSum;
    const pastRet = Math.log(s.spot / back.spot); // spot autocorr baseline predictor

    for (const gap of GAPS) {
      const start = byMin.get(s.epochMin + gap);
      if (!start) continue;
      for (const H of HORIZONS) {
        const fwd = byMin.get(s.epochMin + gap + H);
        if (!fwd) continue;
        const ret = Math.log(fwd.spot / start.spot);
        sig.get(key(gap, H))!.add(signal, ret);
        base.get(key(gap, H))!.add(pastRet, ret);
        if (gap === 1) { const p = pairs.get(H)!; p.s.push(signal); p.r.push(ret); }
      }
    }
  }
  return bars;
}

/** Mean forward return (bps) for the top vs bottom signal decile. */
function decileSpread(s: number[], r: number[]): { top: number; bot: number; n: number } {
  const idx = s.map((_, i) => i).sort((a, b) => s[a]! - s[b]!);
  const q = Math.floor(idx.length / 10);
  if (q < 1) return { top: NaN, bot: NaN, n: 0 };
  const meanR = (js: number[]) => js.reduce((a, j) => a + r[j]!, 0) / js.length;
  return { bot: meanR(idx.slice(0, q)) * 1e4, top: meanR(idx.slice(-q)) * 1e4, n: q };
}

const f3 = (x: number) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(3) : '—');
const f1 = (x: number) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(1) : '—');
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '—');

function main(): void {
  const target = resolve(process.cwd(), process.argv[2] ?? DEFAULT_PATH);
  const stride = Number(process.argv[3] ?? 10);
  const files = statSync(target).isDirectory()
    ? readdirSync(target).filter((f) => f.endsWith('.csv')).sort().map((f) => join(target, f)) : [target];

  console.log(`\nFiles: ${files.length}   Δ=${LOOKBACK_MIN}m   stride=${stride}m   horizons=${HORIZONS.join('/')}m\n`);
  let bars = 0;
  files.forEach((f, i) => { bars += replayFile(f, stride); if ((i + 1) % 25 === 0) console.error(`  …${i + 1}/${files.length}`); });
  console.log(`Bars: ${bars}\n`);

  console.log('BELIEF SIGNAL → FUTURE BTC RETURN   (corr>0 = crowd leads spot)');
  console.log('gap=0 shares spot(t) → possible artifact; gap=1 disjoint = trustworthy');
  console.log('  gap  H     n         corr(signal)  hit%    │ corr(spot-autocorr baseline)');
  for (const gap of GAPS) for (const H of HORIZONS) {
    const g = sig.get(key(gap, H))!; const b = base.get(key(gap, H))!;
    console.log(`  ${String(gap).padEnd(4)} ${String(H + 'm').padEnd(5)} ${String(g.n).padEnd(9)} ${f3(g.corr()).padEnd(13)} ${f2(g.hit() * 100).padEnd(7)} │ ${f3(b.corr())}`);
  }

  console.log('\nLONG–SHORT (gap=1): mean forward BTC return, top vs bottom signal decile (bps)');
  console.log('  H     n/decile  bottom10%   top10%     spread');
  for (const H of HORIZONS) {
    const { top, bot, n } = decileSpread(pairs.get(H)!.s, pairs.get(H)!.r);
    console.log(`  ${String(H + 'm').padEnd(5)} ${String(n).padEnd(9)} ${f1(bot).padEnd(11)} ${f1(top).padEnd(10)} ${f1(top - bot)}`);
  }
  console.log('');
}

main();
