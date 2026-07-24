/**
 * Model correctness — does the fitted distribution (and every reading off it) match
 * reality? At several horizons before each event's expiry we refit from that
 * snapshot's ladder (the SAME `fitBucket` production uses) and score vs the price
 * BTC actually settled at. Each engine output has its own confirmation:
 *
 *   • width / VOLATILITY  → 50% & 90% interval coverage (target 0.50 / 0.90)
 *                            + PIT histogram (flat = calibrated)
 *   • center / DRIFT      → median calibration: P(realized > median) ≈ 0.50
 *   • asymmetry / SKEW    → tail balance: P(<P05) ≈ P(>P95) ≈ 0.05
 *   • UNCERTAINTY ratio   → does a wider implied curve precede a bigger realized move?
 *   • DRIFT direction     → does the sign of drift lean the right way? (efficient-mkt check)
 *
 * Run:  tsx scripts/backtest-calibration.ts
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { fitBucket, mixtureCdf } from '../src/analytics/sentimentCore/distribution.js';
import { bisect } from '../src/analytics/sentimentCore/numeric.js';
import { defaultSentimentCoreConfig as CFG } from '../src/analytics/sentimentCore/config.js';
import type { ExpiryBucket, MarketConstraint, MixtureParams } from '../src/analytics/sentimentCore/types.js';

const EXPORTS = '../polymarket-btc-dataset/data/exports';
const RESOLUTIONS = '../polymarket-btc-dataset/data/resolutions.csv';
const YEAR_MIN = 365.25 * 24 * 60;
const HORIZONS = [{ label: '24h', mins: 1440 }, { label: '6h', mins: 360 }, { label: '1h', mins: 60 }];

interface Snap { epochMin: number; spot: number; minsToExpiry: number; rows: Array<{ strike: number; mid: number }>; }
interface Sample { pit: number; in50: number; in90: number; overMed: number; tailL: number; tailR: number; drift: number; sigMix: number; retAbs: number; realizedUp: number; }

function loadRealized(path: string): Map<string, number> {
  const lines = readFileSync(path, 'utf8').split('\n');
  const h = lines[0]!.split(','), iEv = h.indexOf('event_slug'), iClose = h.indexOf('final_btc_close');
  const acc = new Map<string, number[]>();
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const f = lines[i]!.split(','); const v = Number(f[iClose]);
    if (Number.isFinite(v)) (acc.get(f[iEv]!) ?? acc.set(f[iEv]!, []).get(f[iEv]!)!).push(v);
  }
  const out = new Map<string, number>();
  for (const [ev, xs] of acc) { xs.sort((a, b) => a - b); out.set(ev, xs[Math.floor(xs.length / 2)]!); }
  return out;
}
function parseSnaps(path: string): { snaps: Snap[]; event: string } {
  const lines = readFileSync(path, 'utf8').split('\n');
  const byTs = new Map<string, Snap>(); let event = '';
  for (let i = 1; i < lines.length; i++) {
    if (!lines[i]) continue;
    const f = lines[i]!.split(',');
    const strike = Number(f[3]), mid = Number(f[4]), spot = Number(f[11]), mins = Number(f[13]), lm = Number(f[14]);
    if (!Number.isFinite(mid) || !Number.isFinite(strike) || !Number.isFinite(spot) || spot <= 0) continue;
    if (mid === 0.5 && Math.abs(lm) > 0.05) continue;
    event = f[1]!; const key = f[0]!;
    let s = byTs.get(key);
    if (!s) { s = { epochMin: Math.round(new Date(key.replace(' ', 'T') + 'Z').getTime() / 60000), spot, minsToExpiry: mins, rows: [] }; byTs.set(key, s); }
    s.rows.push({ strike, mid });
  }
  return { snaps: [...byTs.values()].sort((a, b) => a.epochMin - b.epochMin), event };
}
function bucketFor(tauDays: number): ExpiryBucket {
  const b = CFG.buckets;
  return tauDays < b.daily[1] ? 'daily' : tauDays < b.weekly[1] ? 'weekly' : tauDays < b.monthly[1] ? 'monthly' : 'longer';
}
function constraintsAt(s: Snap): MarketConstraint[] {
  const tauYears = Math.max(s.minsToExpiry, 0) / YEAR_MIN, bucket = bucketFor(tauYears * 365.25);
  return s.rows.map((r) => ({ marketId: String(r.strike), kind: 'ABOVE' as const, strikes: [r.strike] as const, pRaw: r.mid, pDebiased: r.mid,
    weight: 1, tauYears, tauHours: tauYears * 365.25 * 24, expiryBucket: bucket, depthUsd: 0, oiUsd: 0, bullishSign: 1 as const }));
}
function realizedVol(snaps: Snap[]): number {
  const r: number[] = [];
  for (let i = 1; i < snaps.length; i++) if (snaps[i - 1]!.spot > 0 && snaps[i]!.spot > 0) r.push(Math.log(snaps[i]!.spot / snaps[i - 1]!.spot));
  if (r.length < 2) return CFG.fit.fallbackAnnualVol;
  const m = r.reduce((a, x) => a + x, 0) / r.length;
  return Math.sqrt(r.reduce((a, x) => a + (x - m) ** 2, 0) / (r.length - 1)) * Math.sqrt(YEAR_MIN);
}
const quantile = (p: number, params: MixtureParams, lo: number, hi: number) => bisect((x) => mixtureCdf(x, params), lo, hi, p);
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : NaN);
function corr(a: number[], b: number[]): number {
  const n = a.length; if (n < 3) return NaN;
  const ma = mean(a), mb = mean(b); let sab = 0, saa = 0, sbb = 0;
  for (let i = 0; i < n; i++) { sab += (a[i]! - ma) * (b[i]! - mb); saa += (a[i]! - ma) ** 2; sbb += (b[i]! - mb) ** 2; }
  return saa <= 0 || sbb <= 0 ? NaN : sab / Math.sqrt(saa * sbb);
}
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '—');
const f3 = (x: number) => (Number.isFinite(x) ? x.toFixed(3) : '—');

function main(): void {
  const dir = resolve(process.cwd(), EXPORTS);
  const realized = loadRealized(resolve(process.cwd(), RESOLUTIONS));
  const files = readdirSync(dir).filter((f) => f.endsWith('.csv')).sort();
  const byH: Record<string, Sample[]> = {};
  for (const h of HORIZONS) byH[h.label] = [];

  for (const file of files) {
    const { snaps, event } = parseSnaps(join(dir, file));
    const rp = realized.get(event);
    if (rp == null || snaps.length < 3) continue;
    const sigmaRef = realizedVol(snaps);
    let warm: MixtureParams | null = null;
    for (const h of HORIZONS) {
      let best: Snap | null = null, bd = Infinity;
      for (const s of snaps) { const d = Math.abs(s.minsToExpiry - h.mins); if (d < bd) { bd = d; best = s; } }
      if (!best || bd > 0.3 * h.mins) continue;
      const cons = constraintsAt(best);
      if (cons.length < 3) continue;
      const fit = fitBucket({ spot: best.spot, constraints: cons, sigmaRef, warmStart: warm, cfg: CFG });
      if (!fit) continue;
      warm = fit.params;
      const lo = best.spot * 0.2, hi = best.spot * 5, P = fit.params;
      const p05 = quantile(0.05, P, lo, hi), p25 = quantile(0.25, P, lo, hi), p75 = quantile(0.75, P, lo, hi), p95 = quantile(0.95, P, lo, hi);
      byH[h.label]!.push({
        pit: mixtureCdf(rp, P),
        in50: rp >= p25 && rp <= p75 ? 1 : 0,
        in90: rp >= p05 && rp <= p95 ? 1 : 0,
        overMed: rp > fit.medianF ? 1 : 0,
        tailL: rp < p05 ? 1 : 0,
        tailR: rp > p95 ? 1 : 0,
        drift: fit.drift,
        sigMix: fit.sigmaMix,
        retAbs: Math.abs(Math.log(rp / best.spot)),
        realizedUp: rp > best.spot ? 1 : 0,
      });
    }
  }

  console.log('\n═══ VOLATILITY / width — interval coverage (target 0.50 / 0.90) ═══');
  console.log('  horizon  n     in-50%   in-90%');
  for (const h of HORIZONS) { const s = byH[h.label]!; console.log(`  ${h.label.padEnd(8)} ${String(s.length).padEnd(5)} ${f2(mean(s.map((x) => x.in50))).padEnd(8)} ${f2(mean(s.map((x) => x.in90)))}`); }

  console.log('\n═══ DRIFT / center — median calibration: P(realized > median), target 0.50 ═══');
  for (const h of HORIZONS) { const s = byH[h.label]!; const mc = mean(s.map((x) => x.overMed)); console.log(`  ${h.label.padEnd(4)} ${f2(mc)}  ${Math.abs(mc - 0.5) < 0.06 ? '✅ centered' : '⚠️ biased'}`); }

  console.log('\n═══ SKEW / asymmetry — tail balance: P(<P05) vs P(>P95), target 0.05 / 0.05 ═══');
  for (const h of HORIZONS) { const s = byH[h.label]!; const l = mean(s.map((x) => x.tailL)), r = mean(s.map((x) => x.tailR)); console.log(`  ${h.label.padEnd(4)} left ${f3(l)}  right ${f3(r)}  ${Math.abs(l - r) < 0.04 ? '✅ balanced' : '⚠️ lopsided'}`); }

  console.log('\n═══ UNCERTAINTY — does a wider implied curve precede a bigger realized move? ═══');
  console.log('  (correlation of implied σ_mix with realized |log-return| — positive = the width is informative)');
  for (const h of HORIZONS) { const s = byH[h.label]!; console.log(`  ${h.label.padEnd(4)} corr ${f2(corr(s.map((x) => x.sigMix), s.map((x) => x.retAbs)))}  (n=${s.length})`); }

  console.log('\n═══ DRIFT direction — P(realized > spot) split by drift sign (efficient-market check) ═══');
  for (const h of HORIZONS) {
    const s = byH[h.label]!;
    const pos = s.filter((x) => x.drift > 0.05), neg = s.filter((x) => x.drift < -0.05);
    console.log(`  ${h.label.padEnd(4)} drift+ → up ${f2(mean(pos.map((x) => x.realizedUp)))} (n=${pos.length})   drift− → up ${f2(mean(neg.map((x) => x.realizedUp)))} (n=${neg.length})`);
  }

  console.log('\n═══ PIT histogram — F_model(realized), flat ≈ calibrated ═══');
  for (const h of HORIZONS) {
    const s = byH[h.label]!, bins = new Array(10).fill(0);
    for (const x of s) bins[Math.min(9, Math.max(0, Math.floor(x.pit * 10)))]++;
    const n = s.length || 1;
    console.log(`  ${h.label}: ${bins.map((b) => String(Math.round((b / n) * 100)).padStart(3)).join(' ')}  (% per decile)`);
  }
  console.log('');
}

main();
