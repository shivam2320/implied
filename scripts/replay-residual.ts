/**
 * P3 — Residual predictive power.
 *
 * The momentum signal is built on the spot-de-noised residual:
 *     resid = Δmid − delta·Δspot        (delta = ∂mid/∂spot from the fitted curve)
 * i.e. the repricing NOT explained by BTC moving. Momentum *follows* it. But does it
 * deserve to be followed?
 *
 * For each sampled bar we measure the backward residual over [t−Δ, t] and the forward
 * residual over [t, t+H], then regress forward on backward across all (market, t):
 *     resid_fwd ≈ β · resid_back
 *   β > 0  → CONTINUATION  (repricing sticks → following it is right)
 *   β < 0  → REVERSION     (repricing snaps back → momentum has the sign backwards)
 *   β ≈ 0  → EFFICIENT     (no timing edge in the residual)
 *
 * A raw-Δmid baseline (no de-noising) is reported alongside, to see whether stripping
 * the spot-explained part actually adds signal. Broken out by horizon, |resid|, and τ.
 *
 * Run:  tsx scripts/replay-residual.ts [csvPathOrDir] [strideMin]
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fitBucket } from '../src/analytics/sentimentCore/distribution.js';
import { marketDelta } from '../src/analytics/sentimentCore/momentum.js';
import { defaultSentimentCoreConfig as CFG } from '../src/analytics/sentimentCore/config.js';
import type { ExpiryBucket, MarketConstraint, MixtureParams } from '../src/analytics/sentimentCore/types.js';

const YEAR_MIN = 365.25 * 24 * 60;
const DEFAULT_PATH = '../polymarket-btc-dataset/data/exports';
const LOOKBACK_MIN = 5; // backward bar length Δ
const HORIZONS = [5, 15, 30]; // forward windows H (minutes)
// Gap (minutes) between the predictor window end (t) and the outcome window start.
// gap=0 shares mid(t) with the predictor → any tick noise induces a SPURIOUS negative
// β (bid-ask bounce). gap≥1 uses disjoint price points → only real reversion survives.
const GAPS = [0, 1];
const ROBUST_GAP = 1; // the trustworthy gap used for the mag/τ breakdowns

interface Snap {
  epochMin: number;
  spot: number;
  minsToExpiry: number;
  mids: Map<number, number>; // strike -> yes_mid
}

// ─── Parse one file into minute-indexed snapshots ──────────────────────────────────

function parseSnaps(path: string): { byMin: Map<number, Snap>; order: Snap[] } {
  const lines = readFileSync(path, 'utf8').split('\n');
  const byMin = new Map<number, Snap>();
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const f = lines[i]!.split(',');
    const strike = Number(f[3]);
    const mid = Number(f[4]);
    const spot = Number(f[11]);
    const mins = Number(f[13]);
    const lm = Number(f[14]);
    if (!Number.isFinite(mid) || !Number.isFinite(strike) || !Number.isFinite(spot) || spot <= 0) continue;
    if (mid === 0.5 && Math.abs(lm) > 0.05) continue; // placeholder
    const epochMin = Math.round(new Date(f[0]!.replace(' ', 'T') + 'Z').getTime() / 60000);
    let s = byMin.get(epochMin);
    if (!s) {
      s = { epochMin, spot, minsToExpiry: mins, mids: new Map() };
      byMin.set(epochMin, s);
    }
    s.mids.set(strike, mid);
  }
  const order = [...byMin.values()].sort((a, b) => a.epochMin - b.epochMin);
  return { byMin, order };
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
    marketId: String(strike),
    kind: 'ABOVE' as const,
    strikes: [strike] as const,
    pRaw: mid,
    pDebiased: mid,
    weight: 1,
    tauYears,
    tauHours: tauYears * 365.25 * 24,
    expiryBucket: bucket,
    depthUsd: 0,
    oiUsd: 0,
    bullishSign: 1 as const,
  }));
}

// ─── Streaming regression accumulator (y ≈ β·x + a) ────────────────────────────────

class Reg {
  n = 0; sx = 0; sy = 0; sxx = 0; sxy = 0; syy = 0;
  same = 0; opp = 0; // sign agreement for x≠0
  add(x: number, y: number): void {
    this.n++; this.sx += x; this.sy += y; this.sxx += x * x; this.sxy += x * y; this.syy += y * y;
    if (x > 0 === y > 0) this.same++; else this.opp++;
  }
  slope(): number { const d = this.n * this.sxx - this.sx * this.sx; return d === 0 ? NaN : (this.n * this.sxy - this.sx * this.sy) / d; }
  corr(): number {
    const dx = this.n * this.sxx - this.sx * this.sx;
    const dy = this.n * this.syy - this.sy * this.sy;
    return dx <= 0 || dy <= 0 ? NaN : (this.n * this.sxy - this.sx * this.sy) / Math.sqrt(dx * dy);
  }
  hit(): number { const t = this.same + this.opp; return t ? this.same / t : NaN; }
}

// |resid| magnitude buckets and τ buckets.
const MAG_BINS = [
  { label: '0-1pt', max: 0.01 },
  { label: '1-3pt', max: 0.03 },
  { label: '3-10pt', max: 0.10 },
  { label: '10pt+', max: Infinity },
];
const TAU_BINS = [
  { label: '<6h', max: 360 },
  { label: '6-24h', max: 1440 },
  { label: '1-3d', max: 4320 },
  { label: '3d+', max: Infinity },
];

const key = (gap: number, H: number) => gap * 1000 + H;

interface Accs {
  resid: Map<number, Reg>; // (gap,H) -> reg (de-noised)
  raw: Map<number, Reg>; // (gap,H) -> reg (raw Δmid, no de-noising)
  byMag: Map<number, Map<string, Reg>>; // H -> mag -> reg (resid, ROBUST_GAP)
  byTau: Map<number, Map<string, Reg>>; // H -> tau -> reg (resid, ROBUST_GAP)
}
function mkAccs(): Accs {
  const resid = new Map<number, Reg>();
  const raw = new Map<number, Reg>();
  const byMag = new Map<number, Map<string, Reg>>();
  const byTau = new Map<number, Map<string, Reg>>();
  for (const g of GAPS) for (const H of HORIZONS) { resid.set(key(g, H), new Reg()); raw.set(key(g, H), new Reg()); }
  for (const H of HORIZONS) {
    byMag.set(H, new Map(MAG_BINS.map((b) => [b.label, new Reg()])));
    byTau.set(H, new Map(TAU_BINS.map((b) => [b.label, new Reg()])));
  }
  return { resid, raw, byMag, byTau };
}

// ─── Per-file replay ────────────────────────────────────────────────────────────────

function replayFile(path: string, strideMin: number, acc: Accs): number {
  const { byMin, order } = parseSnaps(path);
  if (order.length < 3) return 0;
  let warm: MixtureParams | null = null;
  let bars = 0;

  for (let k = 0; k < order.length; k += strideMin) {
    const s = order[k]!;
    const back = byMin.get(s.epochMin - LOOKBACK_MIN);
    if (!back) continue;

    const cons = constraintsAt(s);
    if (cons.length < 3) continue;
    const fit = fitBucket({ spot: s.spot, constraints: cons, sigmaRef: CFG.fit.fallbackAnnualVol, warmStart: warm, cfg: CFG });
    if (!fit) continue;
    warm = fit.params;
    bars++;

    const dSback = s.spot - back.spot;
    const magBin = (r: number) => MAG_BINS.find((b) => Math.abs(r) < b.max)!.label;
    const tauBin = TAU_BINS.find((b) => s.minsToExpiry < b.max)!.label;

    for (const c of cons) {
      const strike = Number(c.marketId);
      const midNow = s.mids.get(strike)!;
      const midBack = back.mids.get(strike);
      if (midBack == null) continue;
      const delta = marketDelta(c, fit.params, s.spot, CFG);
      const residBack = midNow - midBack - delta * dSback;
      const rawBack = midNow - midBack;

      for (const gap of GAPS) {
        // outcome window [t+gap, t+gap+H]; disjoint from the predictor when gap≥1.
        const start = byMin.get(s.epochMin + gap);
        if (!start) continue;
        const midStart = start.mids.get(strike);
        if (midStart == null) continue;
        for (const H of HORIZONS) {
          const fwd = byMin.get(s.epochMin + gap + H);
          if (!fwd) continue;
          const midFwd = fwd.mids.get(strike);
          if (midFwd == null) continue;
          const residFwd = midFwd - midStart - delta * (fwd.spot - start.spot);
          const rawFwd = midFwd - midStart;
          acc.resid.get(key(gap, H))!.add(residBack, residFwd);
          acc.raw.get(key(gap, H))!.add(rawBack, rawFwd);
          if (gap === ROBUST_GAP) {
            acc.byMag.get(H)!.get(magBin(residBack))!.add(residBack, residFwd);
            acc.byTau.get(H)!.get(tauBin)!.add(residBack, residFwd);
          }
        }
      }
    }
  }
  return bars;
}

const f3 = (x: number) => (Number.isFinite(x) ? (x >= 0 ? '+' : '') + x.toFixed(3) : '—');
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '—');

function main(): void {
  const target = resolve(process.cwd(), process.argv[2] ?? DEFAULT_PATH);
  const stride = Number(process.argv[3] ?? 10);
  const files = statSync(target).isDirectory()
    ? readdirSync(target).filter((f) => f.endsWith('.csv')).sort().map((f) => join(target, f))
    : [target];

  console.log(`\nFiles: ${files.length}   lookback Δ=${LOOKBACK_MIN}m   stride=${stride}m   horizons=${HORIZONS.join('/')}m\n`);
  const acc = mkAccs();
  let bars = 0;
  files.forEach((f, i) => {
    bars += replayFile(f, stride, acc);
    if ((i + 1) % 25 === 0) console.error(`  …${i + 1}/${files.length} files`);
  });

  console.log(`Bars fit: ${bars}\n`);
  console.log('HEADLINE — resid_fwd ≈ β·resid_back   (β<0 revert/fade · β>0 continue/follow · ≈0 efficient)');
  console.log('gap=0 shares mid(t) → spurious-negative from tick noise;  gap=1 is disjoint → trustworthy.');
  console.log('  gap  H     n         β(resid)   corr     hit%    │ β(rawΔmid)');
  for (const gap of GAPS) {
    for (const H of HORIZONS) {
      const r = acc.resid.get(key(gap, H))!;
      const w = acc.raw.get(key(gap, H))!;
      console.log(`  ${String(gap).padEnd(4)} ${String(H + 'm').padEnd(5)} ${String(r.n).padEnd(9)} ${f3(r.slope()).padEnd(10)} ${f3(r.corr()).padEnd(8)} ${f2(r.hit() * 100).padEnd(7)} │ ${f3(w.slope())}`);
    }
  }

  console.log('\nBY |resid_back|  (β of resid, per horizon)');
  console.log('  magnitude   ' + HORIZONS.map((H) => `${H}m`.padEnd(10)).join(''));
  for (const b of MAG_BINS) {
    const cells = HORIZONS.map((H) => { const g = acc.byMag.get(H)!.get(b.label)!; return `${f3(g.slope())}(${g.n})`.padEnd(10); });
    console.log(`  ${b.label.padEnd(11)} ${cells.join('')}`);
  }

  console.log('\nBY TIME-TO-EXPIRY  (β of resid, per horizon)');
  console.log('  bucket      ' + HORIZONS.map((H) => `${H}m`.padEnd(10)).join(''));
  for (const b of TAU_BINS) {
    const cells = HORIZONS.map((H) => { const g = acc.byTau.get(H)!.get(b.label)!; return `${f3(g.slope())}(${g.n})`.padEnd(10); });
    console.log(`  ${b.label.padEnd(11)} ${cells.join('')}`);
  }
  console.log('');
}

main();
