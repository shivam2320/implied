/**
 * Verification of the SHIPPED near-expiry delta correction.
 *
 * Runs against the real production `marketDelta` / `marketDeltaLogit` (read-only import),
 * on real fitted mixtures from real ladder snapshots. Checks:
 *
 *   1. KILL SWITCH. With a = 0 the correction must be EXACTLY 1, so delta must be
 *      bit-identical to the un-corrected bump-and-reprice formula (recomputed here
 *      independently from production's own modelQuote). This is the revert path: flip a
 *      config number, no code change, no redeploy of logic.
 *   2. FAR HORIZON UNTOUCHED. For tau >= 1 day the correction must be within ~2% of 1,
 *      and >= 3 days within ~0.1%.
 *   3. NEAR EXPIRY SCALED as designed, in the direction that reduces steepness.
 *   4. NOTHING ELSE MOVED. The corrected delta must equal (uncorrected x f(tau)) exactly
 *      for every contract -- i.e. the ONLY behavioural change is that scalar.
 *
 * Run: npx tsx research/src/verify_shipped.ts [csvDir] [nEvents]
 */
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fitBucket, modelQuote } from '../../src/analytics/sentimentCore/distribution.js';
import { marketDelta, marketDeltaLogit } from '../../src/analytics/sentimentCore/momentum.js';
import { defaultSentimentCoreConfig as CFG } from '../../src/analytics/sentimentCore/config.js';
import { clamp, logit } from '../../src/analytics/sentimentCore/numeric.js';
import type { SentimentCoreConfig } from '../../src/analytics/sentimentCore/config.js';
import type { MarketConstraint, MixtureParams } from '../../src/analytics/sentimentCore/types.js';
import { parseCsv, toConstraints, trailingAnnualVol } from './ladder.js';

/** Config with the correction disabled — the documented kill switch. */
const OFF: SentimentCoreConfig = {
  ...CFG,
  momentum: { ...CFG.momentum, deltaTauCorrection: { a: 0, bHours: CFG.momentum.deltaTauCorrection.bHours } },
};

/** The pre-change formula, reproduced here so "identical to today" is actually tested. */
function rawDelta(c: MarketConstraint, p: MixtureParams, spot: number): number {
  const bump = CFG.momentum.spotBump;
  const shift = (d: number): MixtureParams => ({ ...p, mu1: p.mu1 + d, mu2: p.mu2 + d });
  return (modelQuote(c, shift(Math.log(1 + bump))) - modelQuote(c, shift(Math.log(1 - bump)))) / (2 * bump * spot);
}
function rawDeltaLogit(c: MarketConstraint, p: MixtureParams, spot: number): number {
  const bump = CFG.momentum.spotBump;
  const eps = CFG.debias.logitEps;
  const shift = (d: number): MixtureParams => ({ ...p, mu1: p.mu1 + d, mu2: p.mu2 + d });
  const lUp = logit(clamp(modelQuote(c, shift(Math.log(1 + bump))), eps, 1 - eps));
  const lDn = logit(clamp(modelQuote(c, shift(Math.log(1 - bump))), eps, 1 - eps));
  return (lUp - lDn) / (2 * bump * spot);
}

function f(tauHours: number): number {
  const { a, bHours } = CFG.momentum.deltaTauCorrection;
  return 1 - a * Math.exp(-Math.max(tauHours, 0) / bHours);
}

function main(): void {
  const dir = resolve(process.cwd(), process.argv[2] ?? '../polymarket-btc-dataset/data/exports');
  const nEvents = Number(process.argv[3] ?? 6);
  const all = readdirSync(dir).filter((x) => x.endsWith('.csv')).sort();
  const files = Array.from({ length: nEvents }, (_, i) => join(dir, all[Math.floor((i * all.length) / nEvents)]!));

  let n = 0;
  let worstOff = 0;      // |killswitch delta - raw delta| relative
  let worstOffL = 0;
  let worstFactor = 0;   // |corrected / raw - f(tau)| relative
  let worstFactorL = 0;
  let maxFarDev = 0;     // |f - 1| for tau >= 24h
  let maxVeryFarDev = 0; // |f - 1| for tau >= 72h
  let nFar = 0;
  let nNear = 0;
  let sumNearF = 0;

  for (const path of files) {
    const snaps = parseCsv(path);
    const spots = snaps.map((s) => s.spot);
    let warm: MixtureParams | null = null;
    snaps.forEach((snap, idx) => {
      if (idx % 20 !== 0) return;
      const cons = toConstraints(snap);
      if (cons.length < 3) return;
      const fit = fitBucket({ spot: snap.spot, constraints: cons, sigmaRef: trailingAnnualVol(spots, idx), warmStart: warm, cfg: CFG });
      if (!fit) return;
      warm = fit.params;

      for (const c of cons) {
        const raw = rawDelta(c, fit.params, snap.spot);
        const rawL = rawDeltaLogit(c, fit.params, snap.spot);
        const off = marketDelta(c, fit.params, snap.spot, OFF);
        const offL = marketDeltaLogit(c, fit.params, snap.spot, OFF);
        const on = marketDelta(c, fit.params, snap.spot, CFG);
        const onL = marketDeltaLogit(c, fit.params, snap.spot, CFG);
        const fac = f(c.tauHours);

        // 1. kill switch === today's behaviour, bit-for-bit
        if (off !== raw) worstOff = Math.max(worstOff, Math.abs(off - raw) / Math.max(1e-30, Math.abs(raw)));
        if (offL !== rawL) worstOffL = Math.max(worstOffL, Math.abs(offL - rawL) / Math.max(1e-30, Math.abs(rawL)));

        // 4. the only change is multiplication by f(tau)
        if (Math.abs(raw) > 1e-15) worstFactor = Math.max(worstFactor, Math.abs(on / raw - fac) / fac);
        if (Math.abs(rawL) > 1e-15) worstFactorL = Math.max(worstFactorL, Math.abs(onL / rawL - fac) / fac);

        // 2 / 3. horizon behaviour
        if (c.tauHours >= 24) {
          maxFarDev = Math.max(maxFarDev, Math.abs(fac - 1));
          nFar++;
        }
        if (c.tauHours >= 72) maxVeryFarDev = Math.max(maxVeryFarDev, Math.abs(fac - 1));
        if (c.tauHours < 6) {
          nNear++;
          sumNearF += fac;
        }
        n++;
      }
    });
  }

  const ok = (b: boolean) => (b ? 'PASS' : '*** FAIL ***');
  console.log(`\ncontract-snapshots checked: ${n}   (near <6h: ${nNear}, far >=24h: ${nFar})`);

  console.log(`\n1. KILL SWITCH (a = 0) — must be identical to the pre-change formula`);
  console.log(`   marketDelta      worst relative diff: ${worstOff.toExponential(3)}`);
  console.log(`   marketDeltaLogit worst relative diff: ${worstOffL.toExponential(3)}`);
  console.log(`   ${ok(worstOff === 0 && worstOffL === 0)} — a = 0 reverts behaviour exactly, with no code change`);

  console.log(`\n2. FAR HORIZON UNTOUCHED`);
  console.log(`   max |f-1| for tau >= 1 day : ${maxFarDev.toExponential(3)}  (${(100 * maxFarDev).toFixed(2)}%)`);
  console.log(`   max |f-1| for tau >= 3 days: ${maxVeryFarDev.toExponential(3)}  (${(100 * maxVeryFarDev).toFixed(3)}%)`);
  console.log(`   ${ok(maxFarDev < 0.025 && maxVeryFarDev < 0.002)} — long-horizon deltas effectively unchanged`);

  console.log(`\n3. NEAR EXPIRY SCALED DOWN (reduces the measured over-steepness)`);
  console.log(`   mean f(tau) for tau < 6h: ${(sumNearF / Math.max(nNear, 1)).toFixed(4)}`);
  console.log(`   f(0h)=${f(0).toFixed(4)} f(1h)=${f(1).toFixed(4)} f(6h)=${f(6).toFixed(4)} f(24h)=${f(24).toFixed(4)} f(72h)=${f(72).toFixed(4)}`);
  console.log(`   ${ok(f(0) > 0.7 && f(0) < 0.8 && f(72) > 0.999)}`);

  console.log(`\n4. NOTHING ELSE MOVED — corrected must equal raw x f(tau) exactly`);
  console.log(`   marketDelta      worst deviation: ${worstFactor.toExponential(3)}`);
  console.log(`   marketDeltaLogit worst deviation: ${worstFactorL.toExponential(3)}`);
  console.log(`   ${ok(worstFactor < 1e-12 && worstFactorL < 1e-12)} — the only behavioural change is that scalar\n`);
}

main();
