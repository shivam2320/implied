/**
 * Live-quality-gated, multi-horizon frozen-surface time extractor.
 *
 * Baselines are fitted at the configured stride. A one-minute target is also fitted
 * without advancing the baseline warm state. Only fits accepted by the production
 * quality gate are emitted.
 *
 * Run:
 *   npx tsx research/src/extract_time_multihorizon.ts <csvDir> <outCsv>
 *     [maxEvents=313] [strideMin=5] [horizons=1,5,15,30,60,120]
 */
import { createWriteStream, readFileSync, readdirSync, statSync } from 'node:fs';
import { once } from 'node:events';
import { basename, join, resolve } from 'node:path';
import { finished } from 'node:stream/promises';
import { createGzip } from 'node:zlib';

import { fitBucket, isFitUsable, modelQuote } from '../../src/analytics/sentimentCore/distribution.js';
import {
  marketDelta,
  marketDeltaLogit,
  marketExactSpotMove,
  marketExactSpotMoveLogit,
  marketExactSpotTimeMove,
  marketExactSpotTimeMoveLogit,
} from '../../src/analytics/sentimentCore/momentum.js';
import { clamp, logit } from '../../src/analytics/sentimentCore/numeric.js';
import { defaultSentimentCoreConfig as CFG, resolveConfig } from '../../src/analytics/sentimentCore/config.js';
import type { BucketFit, ExpiryBucket, MarketConstraint, MixtureParams } from '../../src/analytics/sentimentCore/types.js';

const YEAR_MIN = 365.25 * 24 * 60;
const VOL_WINDOW_MIN = 240;
const VOL_MIN_RETURNS = 30;
const OFF = resolveConfig({ momentum: { deltaTauCorrection: { a: 0 } } });

// Research-only reproduction of the retired historical scaling. Production exact
// repricing is intentionally raw; keeping this explicit preserves the old M4
// challenger without contaminating the structural counterfactual implementation.
function legacyTauScale(tauHours: number): number {
  const { a, bHours } = CFG.momentum.deltaTauCorrection;
  return a <= 0 ? 1 : 1 - a * Math.exp(-Math.max(tauHours, 0) / bHours);
}

interface Row {
  strike: number;
  yesMid: number;
  yesBid: number | null;
  yesAsk: number | null;
}

interface Snapshot {
  ts: string;
  tsMs: number;
  spot: number;
  minsToExpiry: number;
  rows: Row[];
}

interface FittedSnapshot {
  snap: Snapshot;
  fit: BucketFit;
  constraints: Map<number, MarketConstraint>;
  sigmaRef: number;
}

function finiteOrNull(value: string | undefined): number | null {
  if (value == null || value.trim() === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseCsv(path: string): Snapshot[] {
  const lines = readFileSync(path, 'utf8').split('\n');
  const header = (lines[0] ?? '').split(',');
  const col = (name: string): number => {
    const index = header.indexOf(name);
    if (index < 0) throw new Error(`${basename(path)}: missing column "${name}"`);
    return index;
  };
  const iTs = col('ts');
  const iStrike = col('strike');
  const iMid = col('yes_mid');
  const iBid = header.indexOf('yes_bid');
  const iAsk = header.indexOf('yes_ask');
  const iClose = col('btc_close');
  const iMins = col('minutes_to_expiry');
  const iLm = col('log_moneyness');

  const byTs = new Map<string, Snapshot>();
  for (let lineIndex = 1; lineIndex < lines.length; lineIndex++) {
    const line = lines[lineIndex];
    if (!line) continue;
    const fields = line.split(',');
    const yesMid = Number(fields[iMid]);
    const strike = Number(fields[iStrike]);
    const spot = Number(fields[iClose]);
    const mins = Number(fields[iMins]);
    const lm = Number(fields[iLm]);
    if (![yesMid, strike, spot, mins, lm].every(Number.isFinite) || spot <= 0) continue;
    if (yesMid === 0.5 && Math.abs(lm) > 0.05) continue;
    const ts = fields[iTs]!;
    const tsMs = Date.parse(`${ts.replace(' ', 'T')}Z`);
    if (!Number.isFinite(tsMs)) continue;
    let snap = byTs.get(ts);
    if (!snap) {
      snap = { ts, tsMs, spot, minsToExpiry: mins, rows: [] };
      byTs.set(ts, snap);
    }
    snap.rows.push({
      strike,
      yesMid,
      yesBid: iBid >= 0 ? finiteOrNull(fields[iBid]) : null,
      yesAsk: iAsk >= 0 ? finiteOrNull(fields[iAsk]) : null,
    });
  }
  return [...byTs.values()]
    .map((snapshot) => ({ ...snapshot, rows: snapshot.rows.sort((a, b) => a.strike - b.strike) }))
    .sort((a, b) => a.tsMs - b.tsMs);
}

function trailingAnnualVol(spots: number[], end: number): number {
  const start = Math.max(1, end - VOL_WINDOW_MIN + 1);
  const returns: number[] = [];
  for (let index = start; index <= end; index++) {
    const from = spots[index - 1]!;
    const to = spots[index]!;
    if (from > 0 && to > 0) returns.push(Math.log(to / from));
  }
  if (returns.length < VOL_MIN_RETURNS) return CFG.fit.fallbackAnnualVol;
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1);
  const annualized = Math.sqrt(variance) * Math.sqrt(YEAR_MIN);
  return Number.isFinite(annualized) && annualized > 0 ? annualized : CFG.fit.fallbackAnnualVol;
}

function bucketFor(tauDays: number): ExpiryBucket {
  if (tauDays < CFG.buckets.daily[1]) return 'daily';
  if (tauDays < CFG.buckets.weekly[1]) return 'weekly';
  if (tauDays < CFG.buckets.monthly[1]) return 'monthly';
  return 'longer';
}

function toConstraints(snap: Snapshot): MarketConstraint[] {
  const tauYears = Math.max(snap.minsToExpiry, 0) / YEAR_MIN;
  const expiryBucket = bucketFor(tauYears * 365.25);
  return snap.rows.map((row) => ({
    marketId: String(row.strike),
    kind: 'ABOVE' as const,
    strikes: [row.strike] as const,
    pRaw: row.yesMid,
    pDebiased: row.yesMid,
    weight: 1,
    tauYears,
    tauHours: tauYears * 365.25 * 24,
    expiryBucket,
    depthUsd: 0,
    oiUsd: 0,
    bullishSign: 1 as const,
  }));
}

function quote(value: number | null): string {
  return value == null ? '' : String(value);
}

const HEADER = [
  'event', 'from_ts', 'to_ts', 'horizon_min', 'strike',
  'p_from', 'p_to', 'bid_to', 'ask_to', 'spot_from', 'spot_to', 'dS', 'tau_min',
  'stale_mid', 'pinned', 'actual_dp', 'actual_dlogit',
  'm0_current_linear_dp', 'm1_current_corrected_dp', 'm2_previous_linear_dp',
  'm3_previous_exact_dp', 'm4_previous_exact_corrected_dp',
  'm5_previous_exact_spot_time_dp',
  'm0_current_linear_dlogit', 'm1_current_corrected_dlogit', 'm2_previous_linear_dlogit',
  'm3_previous_exact_dlogit', 'm4_previous_exact_corrected_dlogit',
  'm5_previous_exact_spot_time_dlogit',
  'model_p_from', 'fit_rmse_from', 'fit_rmse_to',
  'sigma_ref_from', 'sigma_ref_to', 'standardized_moneyness',
].join(',') + '\n';

async function emitComparison(
  event: string,
  previous: FittedSnapshot,
  current: FittedSnapshot,
  write: (row: string) => Promise<void>,
): Promise<number> {
  const previousRows = new Map(previous.snap.rows.map((row) => [row.strike, row]));
  const outputRows: string[] = [];
  let emitted = 0;
  for (const currentRow of current.snap.rows) {
    const previousRow = previousRows.get(currentRow.strike);
    const previousConstraint = previous.constraints.get(currentRow.strike);
    const currentConstraint = current.constraints.get(currentRow.strike);
    if (!previousRow || !previousConstraint || !currentConstraint) continue;
    const fromSpot = previous.snap.spot;
    const toSpot = current.snap.spot;
    const dS = toSpot - fromSpot;
    const eps = CFG.debias.logitEps;
    const actualDp = currentRow.yesMid - previousRow.yesMid;
    const actualDlogit = logit(clamp(currentRow.yesMid, eps, 1 - eps)) -
      logit(clamp(previousRow.yesMid, eps, 1 - eps));
    const m0Dp = marketDelta(currentConstraint, current.fit.params, toSpot, OFF) * dS;
    const m1Dp = marketDelta(currentConstraint, current.fit.params, toSpot, CFG) * dS;
    const m2Dp = marketDelta(previousConstraint, previous.fit.params, fromSpot, CFG) * dS;
    const m3Dp = marketExactSpotMove(currentConstraint, previous.fit.params, fromSpot, toSpot, OFF);
    const m4Dp = m3Dp * legacyTauScale(currentConstraint.tauHours);
    const fromTauHours = previous.snap.minsToExpiry / 60;
    const toTauHours = current.snap.minsToExpiry / 60;
    const m5Dp = marketExactSpotTimeMove(
      currentConstraint, previous.fit.params, fromSpot, toSpot, fromTauHours, toTauHours,
    );
    const m0Logit = marketDeltaLogit(currentConstraint, current.fit.params, toSpot, OFF) * dS;
    const m1Logit = marketDeltaLogit(currentConstraint, current.fit.params, toSpot, CFG) * dS;
    const m2Logit = marketDeltaLogit(previousConstraint, previous.fit.params, fromSpot, CFG) * dS;
    const m3Logit = marketExactSpotMoveLogit(currentConstraint, previous.fit.params, fromSpot, toSpot, OFF);
    const m4Logit = m3Logit * legacyTauScale(currentConstraint.tauHours);
    const m5Logit = marketExactSpotTimeMoveLogit(
      currentConstraint, previous.fit.params, fromSpot, toSpot, fromTauHours, toTauHours, OFF,
    );
    const horizonMin = (current.snap.tsMs - previous.snap.tsMs) / 60_000;
    const modelPFrom = modelQuote(previousConstraint, previous.fit.params, fromSpot);
    const zDenom = previous.sigmaRef * Math.sqrt(Math.max(previousConstraint.tauYears, 1e-12));
    const standardizedMoneyness = zDenom > 0
      ? Math.log(fromSpot / currentRow.strike) / zDenom
      : NaN;
    const pinned = previousRow.yesMid <= 0.01 || previousRow.yesMid >= 0.99 ||
      currentRow.yesMid <= 0.01 || currentRow.yesMid >= 0.99;
    outputRows.push([
      event, previous.snap.ts, current.snap.ts, horizonMin, currentRow.strike,
      previousRow.yesMid, currentRow.yesMid, quote(currentRow.yesBid), quote(currentRow.yesAsk),
      fromSpot, toSpot, dS, current.snap.minsToExpiry,
      Number(previousRow.yesMid === currentRow.yesMid), Number(pinned), actualDp, actualDlogit,
      m0Dp, m1Dp, m2Dp, m3Dp, m4Dp, m5Dp,
      m0Logit, m1Logit, m2Logit, m3Logit, m4Logit, m5Logit,
      modelPFrom, previous.fit.fitRmse, current.fit.fitRmse,
      previous.sigmaRef, current.sigmaRef, standardizedMoneyness,
    ].join(',') + '\n');
    emitted++;
  }
  if (outputRows.length > 0) await write(outputRows.join(''));
  return emitted;
}

async function replayEvent(
  path: string,
  strideMin: number,
  horizonsMin: number[],
  write: (row: string) => Promise<void>,
): Promise<{ attemptedFits: number; acceptedFits: number; rejectedFits: number; rows: number }> {
  const event = basename(path, '.csv');
  const snapshots = parseCsv(path);
  const spots = snapshots.map((snapshot) => snapshot.spot);
  const fittedByTime = new Map<number, FittedSnapshot>();
  let baselineWarm: MixtureParams | null = null;
  const anchorMs = snapshots[0]?.tsMs ?? 0;
  let attemptedFits = 0;
  let acceptedFits = 0;
  let rejectedFits = 0;
  let rows = 0;
  for (let index = 0; index < snapshots.length; index++) {
    const snap = snapshots[index]!;
    const offsetMin = Math.round((snap.tsMs - anchorMs) / 60_000);
    const phase = ((offsetMin % strideMin) + strideMin) % strideMin;
    const isBaseline = phase === 0;
    const isOneMinuteTarget = horizonsMin.includes(1) && phase === 1;
    if (!isBaseline && !isOneMinuteTarget) continue;
    const constraints = toConstraints(snap);
    if (constraints.length < 3) continue;
    const sigmaRef = trailingAnnualVol(spots, index);
    const fit = fitBucket({
      spot: snap.spot,
      constraints,
      sigmaRef,
      warmStart: baselineWarm,
      cfg: CFG,
    });
    attemptedFits++;
    if (!isFitUsable(fit)) {
      rejectedFits++;
      continue;
    }
    acceptedFits++;
    const current: FittedSnapshot = {
      snap,
      fit: fit!,
      constraints: new Map(constraints.map((constraint) => [constraint.strikes[0]!, constraint])),
      sigmaRef,
    };
    if (isOneMinuteTarget) {
      const previous = fittedByTime.get(snap.tsMs - 60_000);
      if (previous) rows += await emitComparison(event, previous, current, write);
      continue;
    }
    for (const horizonMin of horizonsMin) {
      if (horizonMin === 1) continue;
      const previous = fittedByTime.get(snap.tsMs - horizonMin * 60_000);
      if (previous) rows += await emitComparison(event, previous, current, write);
    }
    baselineWarm = fit!.params;
    fittedByTime.set(snap.tsMs, current);
    const cutoff = snap.tsMs - Math.max(...horizonsMin) * 60_000;
    for (const timestamp of fittedByTime.keys()) if (timestamp < cutoff) fittedByTime.delete(timestamp);
  }
  return { attemptedFits, acceptedFits, rejectedFits, rows };
}

async function main(): Promise<void> {
  const input = resolve(process.cwd(), process.argv[2] ?? '../polymarket-btc-dataset/data/exports');
  const output = resolve(process.cwd(), process.argv[3] ?? 'research/data/time_multihorizon.csv.gz');
  const maxEvents = Number(process.argv[4] ?? 313);
  const strideMin = Number(process.argv[5] ?? 5);
  const horizonsMin = [...new Set((process.argv[6] ?? '1,5,15,30,60,120')
    .split(',').map(Number).filter((value) => Number.isFinite(value) && value > 0))]
    .sort((a, b) => a - b);
  if (!(strideMin > 1) || horizonsMin.length === 0 ||
      horizonsMin.some((h) => h !== 1 && h % strideMin !== 0)) {
    throw new Error('stride must exceed 1; every horizon except 1 must be a stride multiple');
  }
  const all = statSync(input).isDirectory()
    ? readdirSync(input).filter((name) => name.endsWith('.csv')).sort().map((name) => join(input, name))
    : [input];
  const files = Number.isFinite(maxEvents) && maxEvents < all.length
    ? Array.from({ length: maxEvents }, (_, index) => all[Math.floor(index * all.length / maxEvents)]!)
    : all;
  const fileStream = createWriteStream(output);
  const completion = finished(fileStream);
  const stream = output.endsWith('.gz') ? createGzip({ level: 1 }) : fileStream;
  if (stream !== fileStream) stream.pipe(fileStream);
  stream.write(HEADER);
  const write = async (row: string): Promise<void> => {
    if (!stream.write(row)) await once(stream, 'drain');
  };
  console.error(`events=${files.length}/${all.length} stride=${strideMin}m horizons=${horizonsMin.join(',')}m -> ${output}`);
  let attemptedFits = 0;
  let acceptedFits = 0;
  let rejectedFits = 0;
  let rows = 0;
  const started = performance.now();
  for (let index = 0; index < files.length; index++) {
    const file = files[index]!;
    try {
      const result = await replayEvent(file, strideMin, horizonsMin, write);
      attemptedFits += result.attemptedFits;
      acceptedFits += result.acceptedFits;
      rejectedFits += result.rejectedFits;
      rows += result.rows;
    } catch (error) {
      console.error(`skip ${basename(file)}: ${(error as Error).message}`);
    }
    if ((index + 1) % 10 === 0 || index + 1 === files.length) {
      console.error(`${index + 1}/${files.length} fits=${acceptedFits}/${attemptedFits} rejected=${rejectedFits} rows=${rows} elapsed=${((performance.now() - started) / 1000).toFixed(0)}s`);
    }
  }
  stream.end();
  await completion;
  console.error(`done fits=${acceptedFits}/${attemptedFits} rejected=${rejectedFits} rows=${rows}`);
}

main().catch((error: unknown) => {
  console.error(error);
  process.exitCode = 1;
});
