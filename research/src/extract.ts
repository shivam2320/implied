/**
 * research/ — ladder + curve-delta extractor.  ONE-WAY IMPORT BRIDGE.
 *
 * This is the only place research/ touches production. It imports the REAL curve fit
 * and the REAL bump-and-reprice delta, read-only, so the analysis tests production's
 * actual delta rather than a re-implementation of it. Nothing is copied. Production
 * never imports anything from here and runs fine if research/ is deleted.
 *
 * What it does: replays the per-minute Polymarket ladder through `fitBucket` exactly
 * as the live pipeline does (warm-started, snapshot by snapshot, in time order), then
 * evaluates `marketDelta` / `marketDeltaLogit` for every strike at every snapshot, and
 * writes one flat CSV row per (event, ts, strike).
 *
 * POINT-IN-TIME. Everything a row sees existed at that row's timestamp:
 *   • the fit uses only that snapshot's quotes, warm-started from the previous snapshot
 *   • σ_ref is TRAILING realized vol over the preceding window only (production's
 *     replay script uses whole-file realized vol, which look-aheads; we do not)
 *
 * Run: npx tsx research/src/extract.ts <csvDir> <outCsv> [maxEvents] [strideMin]
 */
import { readFileSync, readdirSync, statSync, createWriteStream } from 'node:fs';
import { resolve, join, basename } from 'node:path';

// ── the one-way import: production curve fit + production bump-and-reprice delta ──
import { fitBucket, modelQuote } from '../../src/analytics/sentimentCore/distribution.js';
import { marketDelta, marketDeltaLogit } from '../../src/analytics/sentimentCore/momentum.js';
import { defaultSentimentCoreConfig as CFG } from '../../src/analytics/sentimentCore/config.js';
import type { ExpiryBucket, MarketConstraint, MixtureParams } from '../../src/analytics/sentimentCore/types.js';

const YEAR_MIN = 365.25 * 24 * 60;
/** Trailing window for the point-in-time realized-vol reference. */
const VOL_WINDOW_MIN = 240;
const VOL_MIN_RETURNS = 30;

interface Row {
  strike: number;
  yesMid: number;
}
interface Snapshot {
  ts: string;
  spot: number;
  minsToExpiry: number;
  rows: Row[];
}

// ─── Parse ───────────────────────────────────────────────────────────────────────

/**
 * Parse by HEADER NAME, not positional index. (`scripts/replay-fit.ts` indexes
 * positionally against an older column layout and no longer lines up with these
 * files — left alone here, but do not copy its offsets.)
 */
function parseCsv(path: string): Snapshot[] {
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
    // Un-booked backfill: an exact 0.5 on a strike that is not genuinely near-the-money
    // is padding, not a quote.
    if (yesMid === 0.5 && Math.abs(lm) > 0.05) continue;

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

// ─── Point-in-time σ_ref ─────────────────────────────────────────────────────────

/**
 * Trailing annualized realized vol from the spot path, using only bars at or before
 * index `end`. Returns the config fallback when there is not enough history yet.
 */
function trailingAnnualVol(spots: number[], end: number): number {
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

// ─── Constraints (same shape the live pipeline builds for an ABOVE ladder) ───────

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
    pDebiased: r.yesMid, // testing the fit/delta itself; debias is a separate stage
    weight: 1,
    tauYears,
    tauHours: tauYears * 365.25 * 24,
    expiryBucket: bucket,
    depthUsd: 0,
    oiUsd: 0,
    bullishSign: 1 as const,
  }));
}

// ─── Replay one event ────────────────────────────────────────────────────────────

const OUT_HEADER =
  'event,ts,strike,yes_mid,btc_close,minutes_to_expiry,log_moneyness,curve_delta,curve_delta_logit,model_p,fit_rmse,n_markets,sigma_ref,sigma_mix\n';

function replayEvent(path: string, strideMin: number, write: (s: string) => void): { snaps: number; fits: number; rows: number } {
  const event = basename(path, '.csv');
  const snaps = parseCsv(path);
  const spots = snaps.map((s) => s.spot);

  let warm: MixtureParams | null = null;
  let fits = 0;
  let rows = 0;
  let lastFitIdx = -Infinity;

  snaps.forEach((snap, idx) => {
    // Stride on the snapshot index (these files are 1-minute bars).
    if (idx - lastFitIdx < strideMin) return;
    const cons = toConstraints(snap);
    if (cons.length < 3) return;

    const sigmaRef = trailingAnnualVol(spots, idx);
    const fit = fitBucket({ spot: snap.spot, constraints: cons, sigmaRef, warmStart: warm, cfg: CFG });
    if (!fit) return;
    warm = fit.params;
    lastFitIdx = idx;
    fits++;

    for (const c of cons) {
      const d = marketDelta(c, fit.params, snap.spot, CFG);
      const dl = marketDeltaLogit(c, fit.params, snap.spot, CFG);
      const lm = Math.log(snap.spot / c.strikes[0]!);
      write(
        `${event},${snap.ts},${c.strikes[0]},${c.pRaw},${snap.spot},${snap.minsToExpiry},${lm.toFixed(6)},` +
          `${d.toExponential(8)},${dl.toExponential(8)},${modelQuote(c, fit.params).toFixed(6)},` +
          `${fit.fitRmse.toFixed(6)},${fit.nMarkets},${sigmaRef.toFixed(5)},${fit.sigmaMix.toFixed(6)}\n`,
      );
      rows++;
    }
  });

  return { snaps: snaps.length, fits, rows };
}

// ─── Main ────────────────────────────────────────────────────────────────────────

function main(): void {
  const dir = resolve(process.cwd(), process.argv[2] ?? '../polymarket-btc-dataset/data/exports');
  const outPath = resolve(process.cwd(), process.argv[3] ?? 'research/data/ladder_delta.csv');
  const maxEvents = Number(process.argv[4] ?? Infinity);
  const strideMin = Number(process.argv[5] ?? 5);

  const all = statSync(dir).isDirectory()
    ? readdirSync(dir).filter((f) => f.endsWith('.csv')).sort().map((f) => join(dir, f))
    : [dir];

  // Even spread across the file list rather than the first N (file order is
  // alphabetical by month name, so "first N" would be one slice of the calendar).
  const files =
    Number.isFinite(maxEvents) && maxEvents < all.length
      ? Array.from({ length: maxEvents }, (_, i) => all[Math.floor((i * all.length) / maxEvents)]!)
      : all;

  const out = createWriteStream(outPath);
  out.write(OUT_HEADER);
  const write = (s: string): void => {
    out.write(s);
  };

  console.error(`events: ${files.length}/${all.length}   stride: ${strideMin}min   -> ${outPath}`);
  let totFits = 0;
  let totRows = 0;
  const t0 = performance.now();
  files.forEach((f, i) => {
    try {
      const r = replayEvent(f, strideMin, write);
      totFits += r.fits;
      totRows += r.rows;
    } catch (e) {
      console.error(`  skip ${basename(f)}: ${(e as Error).message}`);
    }
    if ((i + 1) % 10 === 0) {
      const el = (performance.now() - t0) / 1000;
      console.error(`  ${i + 1}/${files.length}  fits=${totFits}  rows=${totRows}  ${el.toFixed(0)}s`);
    }
  });

  out.end();
  console.error(`done: ${totFits} fits, ${totRows} rows, ${((performance.now() - t0) / 1000).toFixed(0)}s`);
}

main();
