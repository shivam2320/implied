/**
 * P1 — Curve-fit replay & validation.
 *
 * Replays every historical snapshot in one or many event CSVs through the SAME
 * `fitBucket` the live pipeline uses, and reports whether the fit is actually good:
 *
 *   • in-sample RMSE      — fit vs the quotes it saw (low is easy → watch for overfit)
 *   • leave-one-out error — hide a strike, refit, predict it (honest generalization)
 *   • monotonicity        — how often the raw ladder is non-monotone (data quality)
 *   • parameter stability  — how much the fitted median jumps between 1-min snapshots
 *   • coverage / failures — where the fit couldn't run
 *
 * All metrics are broken out by time-to-expiry (the fit gets harder near settlement).
 *
 * Run:  tsx scripts/replay-fit.ts [csvPathOrDir] [looStride]
 *   csvPathOrDir default: ../polymarket-btc-dataset/data/exports  (all CSVs)
 *   looStride    LOO is expensive; run it every Nth snapshot (default 40)
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { resolve, join, basename } from 'node:path';
import { fitBucket, modelQuote } from '../src/analytics/sentimentCore/distribution.js';
import { defaultSentimentCoreConfig as CFG } from '../src/analytics/sentimentCore/config.js';
import type { ExpiryBucket, MarketConstraint, MixtureParams } from '../src/analytics/sentimentCore/types.js';

const YEAR_MIN = 365.25 * 24 * 60;
const DEFAULT_PATH = '../polymarket-btc-dataset/data/exports';

interface Row {
  ts: string;
  strike: number;
  yesMid: number;
  spot: number;
  minsToExpiry: number;
}

interface Snapshot {
  ts: string;
  spot: number;
  minsToExpiry: number;
  rows: Row[];
}

// ─── Parse ───────────────────────────────────────────────────────────────────────

function parseCsv(path: string): Row[] {
  const text = readFileSync(path, 'utf8');
  const lines = text.split('\n');
  const out: Row[] = [];
  for (let i = 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    const f = line.split(',');
    const yesMid = Number(f[4]);
    const strike = Number(f[3]);
    const spot = Number(f[11]); // btc_close
    const mins = Number(f[13]);
    const lm = Number(f[14]);
    if (!Number.isFinite(yesMid) || !Number.isFinite(strike) || !Number.isFinite(spot) || spot <= 0) continue;
    // Drop obvious placeholders: an exact 0.5 that isn't genuinely near-the-money
    // (deep ITM/OTM strikes quoted 0.5 are un-booked backfill, not real quotes).
    if (yesMid === 0.5 && Math.abs(lm) > 0.05) continue;
    out.push({ ts: f[0]!, strike, yesMid, spot, minsToExpiry: mins });
  }
  return out;
}

function groupByTs(rows: Row[]): Snapshot[] {
  const map = new Map<string, Row[]>();
  for (const r of rows) (map.get(r.ts) ?? map.set(r.ts, []).get(r.ts)!).push(r);
  const snaps: Snapshot[] = [];
  for (const [ts, rs] of map) {
    rs.sort((a, b) => a.strike - b.strike);
    snaps.push({ ts, spot: rs[0]!.spot, minsToExpiry: rs[0]!.minsToExpiry, rows: rs });
  }
  snaps.sort((a, b) => a.ts.localeCompare(b.ts));
  return snaps;
}

// ─── Realized vol (σ_ref) from the spot path ───────────────────────────────────────

function realizedAnnualVol(snaps: Snapshot[]): number {
  const rets: number[] = [];
  for (let i = 1; i < snaps.length; i++) {
    const a = snaps[i - 1]!.spot;
    const b = snaps[i]!.spot;
    if (a > 0 && b > 0) rets.push(Math.log(b / a));
  }
  if (rets.length < 2) return CFG.fit.fallbackAnnualVol;
  const m = rets.reduce((s, x) => s + x, 0) / rets.length;
  const v = rets.reduce((s, x) => s + (x - m) ** 2, 0) / (rets.length - 1);
  return Math.sqrt(v) * Math.sqrt(YEAR_MIN); // per-minute → annual
}

// ─── Constraint builder ────────────────────────────────────────────────────────────

function bucketFor(tauDays: number): ExpiryBucket {
  const b = CFG.buckets;
  if (tauDays < b.daily[1]) return 'daily';
  if (tauDays < b.weekly[1]) return 'weekly';
  if (tauDays < b.monthly[1]) return 'monthly';
  return 'longer';
}

function toConstraints(snap: Snapshot): MarketConstraint[] {
  const tauYears = Math.max(snap.minsToExpiry, 0) / YEAR_MIN;
  const bucket = bucketFor(tauYears * 365.25);
  return snap.rows.map((r) => ({
    marketId: String(r.strike),
    kind: 'ABOVE' as const,
    strikes: [r.strike] as const,
    pRaw: r.yesMid,
    pDebiased: r.yesMid, // P1 tests the fit itself; debias is P2
    weight: 1,
    tauYears,
    tauHours: tauYears * 365.25 * 24,
    expiryBucket: bucket,
    depthUsd: 0,
    oiUsd: 0,
    bullishSign: 1 as const,
  }));
}

// ─── Metrics ────────────────────────────────────────────────────────────────────────

/** Raw-ladder monotonicity: P(above K) must be non-increasing in K. */
function monoViolations(snap: Snapshot): number {
  let v = 0;
  for (let i = 1; i < snap.rows.length; i++) if (snap.rows[i]!.yesMid > snap.rows[i - 1]!.yesMid + 1e-9) v++;
  return v;
}

/** Leave-one-out: refit without strike i (warm-started from the full fit), predict it. */
function looMeanAbs(cons: MarketConstraint[], spot: number, sigmaRef: number, warm: MixtureParams | null): number | null {
  if (cons.length < 4) return null; // need ≥3 left after dropping one
  const errs: number[] = [];
  for (let i = 0; i < cons.length; i++) {
    const held = cons[i]!;
    const rest = cons.filter((_, j) => j !== i);
    const fit = fitBucket({ spot, constraints: rest, sigmaRef, warmStart: warm, cfg: CFG });
    if (!fit) continue;
    errs.push(Math.abs(modelQuote(held, fit.params, spot) - held.pDebiased));
  }
  return errs.length ? errs.reduce((a, x) => a + x, 0) / errs.length : null;
}

// ─── Tau buckets for the breakdown ─────────────────────────────────────────────────

const TAU_BINS = [
  { label: '<1h', max: 60 },
  { label: '1-6h', max: 360 },
  { label: '6-24h', max: 1440 },
  { label: '1-3d', max: 4320 },
  { label: '3d+', max: Infinity },
];
function tauBin(mins: number): string {
  return TAU_BINS.find((b) => mins < b.max)!.label;
}

// ─── Aggregation ────────────────────────────────────────────────────────────────────

interface Acc {
  n: number;
  rmse: number[];
  loo: number[];
  medianStepPct: number[]; // |Δmedian|/spot between consecutive snapshots
  drift: number[];
}
const mkAcc = (): Acc => ({ n: 0, rmse: [], loo: [], medianStepPct: [], drift: [] });

interface FileSummary {
  file: string;
  fits: number;
  failures: number;
  rmseMed: number;
  looMed: number;
  jumpMedPct: number;
  monoPct: number;
}

function pct(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
}
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, x) => a + x, 0) / xs.length : NaN);
const f4 = (x: number) => (Number.isFinite(x) ? x.toFixed(4) : '—');
const f2 = (x: number) => (Number.isFinite(x) ? x.toFixed(2) : '—');

function replayFile(
  path: string,
  looStride: number,
  overall: Acc,
  byTau: Map<string, Acc>,
): FileSummary & { snaps: number; monoSnaps: number; monoTotal: number; iterSum: number; solveSum: number } {
  const rows = parseCsv(path);
  const snaps = groupByTs(rows);
  const sigmaRef = realizedAnnualVol(snaps);

  const local = mkAcc();
  let failures = 0;
  let fitCount = 0;
  let monoSnaps = 0;
  let monoTotal = 0;
  let iterSum = 0;
  let solveSum = 0;
  let warm: MixtureParams | null = null;
  let prevMedian: number | null = null;

  snaps.forEach((snap, idx) => {
    const cons = toConstraints(snap);
    if (cons.length < 3) return;

    const bin = tauBin(snap.minsToExpiry);
    const acc = byTau.get(bin) ?? byTau.set(bin, mkAcc()).get(bin)!;

    const mv = monoViolations(snap);
    if (mv > 0) monoSnaps++;
    monoTotal += mv;

    const fit = fitBucket({ spot: snap.spot, constraints: cons, sigmaRef, warmStart: warm, cfg: CFG });
    if (!fit) {
      failures++;
      return;
    }
    warm = fit.params;
    fitCount++;
    iterSum += fit.iterations;
    solveSum += fit.solveMs;

    for (const a of [overall, acc, local]) {
      a.n++;
      a.rmse.push(fit.fitRmse);
      a.drift.push(fit.drift);
    }
    if (prevMedian != null) {
      const step = Math.abs(fit.medianF - prevMedian) / snap.spot;
      overall.medianStepPct.push(step);
      acc.medianStepPct.push(step);
      local.medianStepPct.push(step);
    }
    prevMedian = fit.medianF;

    if (idx % looStride === 0) {
      const loo = looMeanAbs(cons, snap.spot, sigmaRef, fit.params);
      if (loo != null) {
        overall.loo.push(loo);
        acc.loo.push(loo);
        local.loo.push(loo);
      }
    }
  });

  return {
    file: basename(path, '.csv').replace('bitcoin-above-on-', ''),
    fits: fitCount,
    failures,
    rmseMed: pct(local.rmse, 0.5),
    looMed: pct(local.loo, 0.5),
    jumpMedPct: pct(local.medianStepPct, 0.5) * 100,
    monoPct: snaps.length ? (100 * monoSnaps) / snaps.length : NaN,
    snaps: snaps.length,
    monoSnaps,
    monoTotal,
    iterSum,
    solveSum,
  };
}

function main(): void {
  const target = resolve(process.cwd(), process.argv[2] ?? DEFAULT_PATH);
  const looStride = Number(process.argv[3] ?? 40);
  const files = statSync(target).isDirectory()
    ? readdirSync(target).filter((f) => f.endsWith('.csv')).sort().map((f) => join(target, f))
    : [target];

  console.log(`\nFiles: ${files.length}   LOO stride: every ${looStride} snapshots\n`);

  const overall = mkAcc();
  const byTau = new Map<string, Acc>();
  const summaries: FileSummary[] = [];
  let totalSnaps = 0;
  let totalMonoSnaps = 0;
  let totalMono = 0;
  let totalFits = 0;
  let totalFailures = 0;
  let iterSum = 0;
  let solveSum = 0;

  files.forEach((f, i) => {
    const s = replayFile(f, looStride, overall, byTau);
    summaries.push(s);
    totalSnaps += s.snaps;
    totalMonoSnaps += s.monoSnaps;
    totalMono += s.monoTotal;
    totalFits += s.fits;
    totalFailures += s.failures;
    iterSum += s.iterSum;
    solveSum += s.solveSum;
    if ((i + 1) % 20 === 0) console.error(`  …${i + 1}/${files.length} files`);
  });

  console.log('OVERALL');
  console.log(`  events: ${files.length}   snapshots: ${totalSnaps}   fits: ${totalFits}   failures: ${totalFailures}`);
  console.log(`  mean iters: ${f2(iterSum / totalFits)}   mean solve: ${f2(solveSum / totalFits)}ms`);
  console.log(`  in-sample RMSE   mean ${f4(mean(overall.rmse))}   median ${f4(pct(overall.rmse, 0.5))}   p90 ${f4(pct(overall.rmse, 0.9))}`);
  console.log(`  leave-one-out    mean ${f4(mean(overall.loo))}   median ${f4(pct(overall.loo, 0.5))}   p90 ${f4(pct(overall.loo, 0.9))}   (n=${overall.loo.length})`);
  console.log(`  median jump/min  mean ${f4(mean(overall.medianStepPct) * 100)}%  p90 ${f4(pct(overall.medianStepPct, 0.9) * 100)}%`);
  console.log(`  monotonicity     snapshots with a violation: ${totalMonoSnaps}/${totalSnaps} (${f2((100 * totalMonoSnaps) / totalSnaps)}%)   total: ${totalMono}`);

  console.log('\nBY TIME-TO-EXPIRY');
  console.log('  bucket    n        RMSE(med)  LOO(med)   medJump/min  drift(mean)  drift(p10..p90)');
  for (const b of TAU_BINS) {
    const a = byTau.get(b.label);
    if (!a || a.n === 0) continue;
    console.log(
      `  ${b.label.padEnd(8)} ${String(a.n).padEnd(8)} ${f4(pct(a.rmse, 0.5)).padEnd(10)} ${f4(pct(a.loo, 0.5)).padEnd(10)} ${(f4(pct(a.medianStepPct, 0.5) * 100) + '%').padEnd(12)} ${f4(mean(a.drift)).padEnd(12)} ${f4(pct(a.drift, 0.1))}..${f4(pct(a.drift, 0.9))}`,
    );
  }

  // Per-event distribution + worst offenders.
  const looMeds = summaries.map((s) => s.looMed).filter(Number.isFinite);
  const jumpMeds = summaries.map((s) => s.jumpMedPct).filter(Number.isFinite);
  console.log('\nACROSS EVENTS (per-event medians)');
  console.log(`  LOO      p10 ${f4(pct(looMeds, 0.1))}   median ${f4(pct(looMeds, 0.5))}   p90 ${f4(pct(looMeds, 0.9))}`);
  console.log(`  jump/min p10 ${f4(pct(jumpMeds, 0.1))}%  median ${f4(pct(jumpMeds, 0.5))}%  p90 ${f4(pct(jumpMeds, 0.9))}%`);

  const worst = [...summaries].filter((s) => Number.isFinite(s.looMed)).sort((a, b) => b.looMed - a.looMed).slice(0, 8);
  console.log('\nWORST EVENTS BY LOO');
  for (const s of worst) console.log(`  ${s.file.padEnd(22)} LOO ${f4(s.looMed)}   RMSE ${f4(s.rmseMed)}   jump ${f4(s.jumpMedPct)}%   mono ${f2(s.monoPct)}%`);
  console.log('');
}

main();
