/**
 * Guardrails for the blended delta, before any expensive run.
 *
 * 1. EQUIVALENCE: marketDeltaBlend(1,1) must equal production marketDelta exactly.
 * 2. LINEARITY: is delta(wCalm,wWide) ~= wCalm*delta(1,0) + wWide*delta(0,1)? If yes, the
 *    extractor only needs to emit the two component deltas and Python can construct any
 *    blend, so w can be scanned continuously without re-extracting.
 * 3. IS THE SLIDE BLEND JUST A SCALAR? Check delta(w,w) / delta(1,1) against w. If that
 *    is flat at w for every strike, the one-parameter blend cannot change the SHAPE of
 *    the delta across strikes, only its level -- which decides what the test can prove.
 *
 * Run: npx tsx research/src/verify_blend.ts [csvDir] [nEvents]
 */
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fitBucket } from '../../src/analytics/sentimentCore/distribution.js';
import { marketDelta, marketDeltaLogit } from '../../src/analytics/sentimentCore/momentum.js';
import { defaultSentimentCoreConfig as CFG } from '../../src/analytics/sentimentCore/config.js';
import { marketDeltaBlend, marketDeltaLogitBlend } from './delta_blend.js';
import { parseCsv, toConstraints, trailingAnnualVol } from './ladder.js';
import type { MixtureParams } from '../../src/analytics/sentimentCore/types.js';

function main(): void {
  const dir = resolve(process.cwd(), process.argv[2] ?? '../polymarket-btc-dataset/data/exports');
  const nEvents = Number(process.argv[3] ?? 6);
  const all = readdirSync(dir).filter((f) => f.endsWith('.csv')).sort();
  const files = Array.from({ length: nEvents }, (_, i) => join(dir, all[Math.floor((i * all.length) / nEvents)]!));

  let n = 0;
  let worstEq = 0;
  let worstEqL = 0;
  let worstLin = 0;
  const scalarDev: number[] = []; // |delta(w,w)/delta(1,1) - w| across strikes
  const W = 0.7;

  for (const f of files) {
    const snaps = parseCsv(f);
    const spots = snaps.map((s) => s.spot);
    let warm: MixtureParams | null = null;
    snaps.forEach((snap, idx) => {
      if (idx % 25 !== 0) return;
      const cons = toConstraints(snap);
      if (cons.length < 3) return;
      const fit = fitBucket({ spot: snap.spot, constraints: cons, sigmaRef: trailingAnnualVol(spots, idx), warmStart: warm, cfg: CFG });
      if (!fit) return;
      warm = fit.params;

      for (const c of cons) {
        const prod = marketDelta(c, fit.params, snap.spot, CFG);
        const prodL = marketDeltaLogit(c, fit.params, snap.spot, CFG);
        const b11 = marketDeltaBlend(c, fit.params, snap.spot, 1, 1, CFG);
        const b11L = marketDeltaLogitBlend(c, fit.params, snap.spot, 1, 1, CFG);
        const calm = marketDeltaBlend(c, fit.params, snap.spot, 1, 0, CFG);
        const wide = marketDeltaBlend(c, fit.params, snap.spot, 0, 1, CFG);
        const mixed = marketDeltaBlend(c, fit.params, snap.spot, 0.8, 0.3, CFG);
        const slide = marketDeltaBlend(c, fit.params, snap.spot, W, W, CFG);

        worstEq = Math.max(worstEq, Math.abs(b11 - prod) / Math.max(1e-12, Math.abs(prod)));
        worstEqL = Math.max(worstEqL, Math.abs(b11L - prodL) / Math.max(1e-12, Math.abs(prodL)));
        const lin = 0.8 * calm + 0.3 * wide;
        if (Math.abs(mixed) > 1e-9) worstLin = Math.max(worstLin, Math.abs(lin - mixed) / Math.abs(mixed));
        if (Math.abs(prod) > 1e-8) scalarDev.push(Math.abs(slide / prod - W));
        n++;
      }
    });
  }

  const q = (xs: number[], p: number) => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(p * s.length))] ?? NaN;
  };

  console.log(`\ncontract-snapshots checked: ${n}`);
  console.log(`\n1. EQUIVALENCE  blend(1,1) vs production marketDelta`);
  console.log(`   worst relative diff (prob/$) : ${worstEq.toExponential(3)}`);
  console.log(`   worst relative diff (logit/$): ${worstEqL.toExponential(3)}`);
  console.log(`   ${Math.max(worstEq, worstEqL) < 1e-12 ? 'PASS — blend(1,1) IS production marketDelta' : '*** FAIL ***'}`);

  console.log(`\n2. LINEARITY  delta(0.8,0.3) vs 0.8*delta(1,0) + 0.3*delta(0,1)`);
  console.log(`   worst relative error: ${worstLin.toExponential(3)}`);
  console.log(`   ${worstLin < 1e-3 ? 'PASS — component deltas are additive; any blend can be built in post' : 'NOT linear — must recompute per w'}`);

  console.log(`\n3. IS THE SLIDE BLEND A PURE SCALAR?  |delta(w,w)/delta(1,1) - w| at w=${W}`);
  console.log(`   p50 ${q(scalarDev, 0.5).toExponential(2)}   p95 ${q(scalarDev, 0.95).toExponential(2)}   max ${Math.max(...scalarDev).toExponential(2)}`);
  console.log(`   => ${q(scalarDev, 0.95) < 1e-3 ? 'YES: one-parameter slide only rescales delta, it cannot reshape it across strikes' : 'NO: the slide blend does reshape delta across strikes'}`);
}

main();
