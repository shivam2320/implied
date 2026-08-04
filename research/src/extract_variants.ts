/**
 * research/ — replay history through each fit VARIANT, emitting both scoreboards.
 *
 * PRODUCTION UNCHANGED. Each variant gets its own warm-start chain, so each is a
 * self-consistent model run through history, point-in-time throughout (trailing-only
 * sigma_ref; the fit at time t sees only that snapshot's quotes plus its own previous fit).
 *
 * Emits two files:
 *   pit.csv    one row per (event, horizon, variant) -- the tail/calibration audit.
 *              PIT = F_variant(S_T): where the realized terminal price fell in the
 *              fitted distribution. Sampled at fixed horizons and at most ONE row per
 *              event per horizon, because PITs within an event share a single realized
 *              outcome and are massively correlated -- the effective sample size is the
 *              number of EVENTS, not the number of snapshots.
 *   delta.csv  one row per (event, ts, strike) with every variant's curve delta side by
 *              side. The measured market slope is a property of the DATA and does not
 *              change between variants, so the delta ratio check just swaps this column.
 *
 * Run: npx tsx research/src/extract_variants.ts <csvDir> <outDir> [maxEvents] [strideMin]
 */
import { readdirSync, statSync, createWriteStream } from 'node:fs';
import { resolve, join, basename } from 'node:path';

// Production, read-only: the bump-and-reprice delta itself is UNMODIFIED. Variants A
// and B keep the two-component lognormal shape, so production's marketDelta applies
// directly to each variant's fitted params -- the delta code is not part of the change.
import { marketDelta, marketDeltaLogit } from '../../src/analytics/sentimentCore/momentum.js';
import { defaultSentimentCoreConfig as CFG } from '../../src/analytics/sentimentCore/config.js';
import type { MixtureParams } from '../../src/analytics/sentimentCore/types.js';

import { fitBucketVariant, VARIANTS, pit, type VariantName } from './fit_variants.js';
import { parseCsv, toConstraints, trailingAnnualVol } from './ladder.js';

// A is omitted: proven a no-op (production's bounds never bind; see verify_baseline.ts).
const ORDER: VariantName[] = ['baseline', 'B', 'B2', 'W'];

/** Minutes-to-expiry at which the calibration audit samples each event. */
const HORIZONS = [5, 15, 30, 60, 120, 240, 360, 720, 1440, 2880, 4320, 10080];

function main(): void {
  const dir = resolve(process.cwd(), process.argv[2] ?? '../polymarket-btc-dataset/data/exports');
  const outDir = resolve(process.cwd(), process.argv[3] ?? 'research/data');
  const maxEvents = Number(process.argv[4] ?? Infinity);
  const strideMin = Number(process.argv[5] ?? 5);

  const all = statSync(dir).isDirectory()
    ? readdirSync(dir).filter((f) => f.endsWith('.csv')).sort().map((f) => join(dir, f))
    : [dir];
  const files =
    Number.isFinite(maxEvents) && maxEvents < all.length
      ? Array.from({ length: maxEvents }, (_, i) => all[Math.floor((i * all.length) / maxEvents)]!)
      : all;

  const pitOut = createWriteStream(join(outDir, 'pit.csv'));
  pitOut.write('event,variant,horizon_min,mins_to_expiry,spot,terminal_spot,sigma_ref,pit,sigma_mix,log_skew,fit_rmse,at_sigma2_hi,at_mu2_lo\n');
  const dOut = createWriteStream(join(outDir, 'delta_variants.csv'));
  dOut.write(
    'event,ts,strike,yes_mid,btc_close,minutes_to_expiry,log_moneyness,' +
      ORDER.map((v) => `cd_${v},cdl_${v}`).join(',') +
      '\n',
  );

  console.error(`events ${files.length}/${all.length}  stride ${strideMin}min  variants ${ORDER.join(',')}`);
  const t0 = performance.now();
  let nFits = 0;
  let nPit = 0;

  files.forEach((path, fi) => {
    let snaps;
    try {
      snaps = parseCsv(path);
    } catch (e) {
      console.error(`  skip ${basename(path)}: ${(e as Error).message}`);
      return;
    }
    if (snaps.length < 10) return;
    const event = basename(path, '.csv');
    const spots = snaps.map((s) => s.spot);

    // Realized outcome: spot at the snapshot closest to expiry.
    let term = snaps[0]!;
    for (const s of snaps) if (s.minsToExpiry < term.minsToExpiry) term = s;
    const terminalSpot = term.spot;

    // Which snapshot index best represents each audit horizon, for THIS event.
    const horizonIdx = new Map<number, number>();
    for (const h of HORIZONS) {
      let best = -1;
      let bestErr = Infinity;
      snaps.forEach((s, i) => {
        const e = Math.abs(s.minsToExpiry - h);
        if (e < bestErr) {
          bestErr = e;
          best = i;
        }
      });
      // Only accept if we actually have a snapshot near that horizon.
      if (best >= 0 && bestErr <= Math.max(5, 0.15 * h)) horizonIdx.set(best, h);
    }

    const warm: Record<string, MixtureParams | null> = Object.fromEntries(ORDER.map((v) => [v, null]));
    let lastFitIdx = -Infinity;

    snaps.forEach((snap, idx) => {
      const isHorizon = horizonIdx.has(idx);
      if (!isHorizon && idx - lastFitIdx < strideMin) return;
      const cons = toConstraints(snap);
      if (cons.length < 3) return;
      const sigmaRef = trailingAnnualVol(spots, idx);

      const fits: Partial<Record<VariantName, ReturnType<typeof fitBucketVariant>>> = {};
      for (const v of ORDER) {
        const f = fitBucketVariant(
          { spot: snap.spot, constraints: cons, sigmaRef, warmStart: warm[v], cfg: CFG },
          VARIANTS[v],
        );
        if (f) warm[v] = f.params;
        fits[v] = f;
        nFits++;
      }
      if (ORDER.some((v) => !fits[v])) return;
      lastFitIdx = idx;

      if (isHorizon) {
        const h = horizonIdx.get(idx)!;
        for (const v of ORDER) {
          const f = fits[v]!;
          pitOut.write(
            `${event},${v},${h},${snap.minsToExpiry},${snap.spot},${terminalSpot},${sigmaRef.toFixed(5)},` +
              `${pit(terminalSpot, f.params).toFixed(8)},${f.sigmaMix.toFixed(6)},${f.logSkew.toFixed(6)},` +
              `${f.fitRmse.toFixed(6)},${f.atSigma2Hi ? 1 : 0},${f.atMu2Lo ? 1 : 0}\n`,
          );
          nPit++;
        }
      }

      for (const c of cons) {
        const K = c.strikes[0]!;
        const lm = Math.log(snap.spot / K);
        const cols = ORDER.map((v) => {
          const p = fits[v]!.params;
          return `${marketDelta(c, p, snap.spot, CFG).toExponential(8)},${marketDeltaLogit(c, p, snap.spot, CFG).toExponential(8)}`;
        }).join(',');
        dOut.write(
          `${event},${snap.ts},${K},${c.pRaw},${snap.spot},${snap.minsToExpiry},${lm.toFixed(6)},${cols}\n`,
        );
      }
    });

    if ((fi + 1) % 25 === 0) {
      console.error(`  ${fi + 1}/${files.length}  fits=${nFits}  pit=${nPit}  ${((performance.now() - t0) / 1000).toFixed(0)}s`);
    }
  });

  pitOut.end();
  dOut.end();
  console.error(`done: ${nFits} fits, ${nPit} pit rows, ${((performance.now() - t0) / 1000).toFixed(0)}s`);
}

main();
