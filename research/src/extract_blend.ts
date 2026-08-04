/**
 * research/ — replay history emitting the blended delta over a (wCalm, wWide) grid.
 *
 * PRODUCTION UNCHANGED. The FIT is production's `fitBucket` (prior work established the
 * curve shape is not the cause), point-in-time and warm-started exactly as live. Only the
 * DELTA math varies, via the research copy in delta_blend.ts.
 *
 * The grid is computed directly rather than interpolated: verify_blend.ts showed the
 * component blend is NOT linear in (wCalm, wWide) (worst 3.4e-1 relative error), so
 * building blends by combining two pure component deltas in post would be wrong.
 *
 * Run: npx tsx research/src/extract_blend.ts <csvDir> <outCsv> [maxEvents] [strideMin]
 */
import { readdirSync, statSync, createWriteStream } from 'node:fs';
import { resolve, join, basename } from 'node:path';

import { fitBucket } from '../../src/analytics/sentimentCore/distribution.js';
import { marketDelta } from '../../src/analytics/sentimentCore/momentum.js';
import { defaultSentimentCoreConfig as CFG } from '../../src/analytics/sentimentCore/config.js';
import type { MixtureParams } from '../../src/analytics/sentimentCore/types.js';

import { marketDeltaBlend, marketDeltaLogitBlend } from './delta_blend.js';
import { parseCsv, toConstraints, trailingAnnualVol } from './ladder.js';

/** (wCalm, wWide). (1,1) is production. */
const GRID: Array<[number, number]> = [
  [1.0, 1.0], // = production sticky-moneyness
  [1.0, 0.5],
  [1.0, 0.0], // calm rides with spot, crash/melt-up bell anchored to absolute levels
  [0.7, 1.0],
  [0.7, 0.5],
  [0.7, 0.0],
  [0.4, 1.0],
  [0.4, 0.5],
  [0.4, 0.0],
];
const tag = (w: [number, number]) => `${w[0]}_${w[1]}`.replace(/\./g, '');

function main(): void {
  const dir = resolve(process.cwd(), process.argv[2] ?? '../polymarket-btc-dataset/data/exports');
  const outPath = resolve(process.cwd(), process.argv[3] ?? 'research/data/delta_blend.csv');
  const maxEvents = Number(process.argv[4] ?? Infinity);
  const strideMin = Number(process.argv[5] ?? 5);

  const all = statSync(dir).isDirectory()
    ? readdirSync(dir).filter((f) => f.endsWith('.csv')).sort().map((f) => join(dir, f))
    : [dir];
  const files =
    Number.isFinite(maxEvents) && maxEvents < all.length
      ? Array.from({ length: maxEvents }, (_, i) => all[Math.floor((i * all.length) / maxEvents)]!)
      : all;

  const out = createWriteStream(outPath);
  out.write(
    'event,ts,strike,yes_mid,btc_close,minutes_to_expiry,log_moneyness,cd_prod,' +
      GRID.map((w) => `cdl_${tag(w)}`).join(',') +
      ',cd_1_0\n',
  );

  console.error(`events ${files.length}/${all.length}  stride ${strideMin}min  grid ${GRID.length}`);
  const t0 = performance.now();
  let rows = 0;

  files.forEach((path, fi) => {
    let snaps;
    try {
      snaps = parseCsv(path);
    } catch (e) {
      console.error(`  skip ${basename(path)}: ${(e as Error).message}`);
      return;
    }
    const event = basename(path, '.csv');
    const spots = snaps.map((s) => s.spot);
    let warm: MixtureParams | null = null;
    let lastFitIdx = -Infinity;

    snaps.forEach((snap, idx) => {
      if (idx - lastFitIdx < strideMin) return;
      const cons = toConstraints(snap);
      if (cons.length < 3) return;
      const fit = fitBucket({
        spot: snap.spot,
        constraints: cons,
        sigmaRef: trailingAnnualVol(spots, idx),
        warmStart: warm,
        cfg: CFG,
      });
      if (!fit) return;
      warm = fit.params;
      lastFitIdx = idx;

      for (const c of cons) {
        const K = c.strikes[0]!;
        const lm = Math.log(snap.spot / K);
        const cdProd = marketDelta(c, fit.params, snap.spot, CFG);
        const cells = GRID.map((w) =>
          marketDeltaLogitBlend(c, fit.params, snap.spot, w[0], w[1], CFG).toExponential(7),
        ).join(',');
        // Probability-unit delta for the (1,0) blend, to state the fix in delta's own units.
        const cd10 = marketDeltaBlend(c, fit.params, snap.spot, 1, 0, CFG);
        out.write(
          `${event},${snap.ts},${K},${c.pRaw},${snap.spot},${snap.minsToExpiry},${lm.toFixed(6)},` +
            `${cdProd.toExponential(7)},${cells},${cd10.toExponential(7)}\n`,
        );
        rows++;
      }
    });

    if ((fi + 1) % 25 === 0) {
      console.error(`  ${fi + 1}/${files.length}  rows=${rows}  ${((performance.now() - t0) / 1000).toFixed(0)}s`);
    }
  });

  out.end();
  console.error(`done: ${rows} rows, ${((performance.now() - t0) / 1000).toFixed(0)}s`);
}

main();
