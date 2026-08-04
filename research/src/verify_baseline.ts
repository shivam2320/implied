/**
 * Two guardrails before any variant is trusted.
 *
 * 1. EQUIVALENCE — the research copy's `baseline` variant must reproduce production
 *    `fitBucket` parameter-for-parameter. If it does not, every before/after number
 *    downstream is measuring my copy's drift rather than the variant's effect.
 *
 * 2. DO THE BOUNDS EVEN BIND? Variant A only loosens box constraints. If production's
 *    bounds never bind at the solution, A is a no-op BY CONSTRUCTION and the thin crash
 *    tail must come from somewhere else (the vol anchor, or the strike ladder simply
 *    not reaching far enough down to constrain the left tail).
 *
 * Run: npx tsx research/src/verify_baseline.ts [csvDir] [nEvents]
 */
import { readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fitBucket } from '../../src/analytics/sentimentCore/distribution.js';
import { defaultSentimentCoreConfig as CFG } from '../../src/analytics/sentimentCore/config.js';
import { fitBucketVariant, VARIANTS } from './fit_variants.js';
import { parseCsv, toConstraints, trailingAnnualVol } from './ladder.js';
import type { MixtureParams } from '../../src/analytics/sentimentCore/types.js';

function maxRelDiff(a: MixtureParams, b: MixtureParams): number {
  const keys: (keyof MixtureParams)[] = ['mu1', 'sigma1', 'mu2', 'sigma2', 'lambda'];
  let m = 0;
  for (const k of keys) {
    const d = Math.abs(a[k] - b[k]) / Math.max(1e-9, Math.abs(a[k]));
    if (d > m) m = d;
  }
  return m;
}

function main(): void {
  const dir = resolve(process.cwd(), process.argv[2] ?? '../polymarket-btc-dataset/data/exports');
  const nEvents = Number(process.argv[3] ?? 8);
  const all = readdirSync(dir).filter((f) => f.endsWith('.csv')).sort();
  const files = Array.from({ length: nEvents }, (_, i) => join(dir, all[Math.floor((i * all.length) / nEvents)]!));

  let n = 0;
  let worst = 0;
  // Bound-binding counters, measured on PRODUCTION's own bounds.
  let atSigmaHi = 0;
  let atMuLo = 0;
  let atMuHi = 0;
  let nearSigmaHi = 0;
  const sigma2s: number[] = [];
  const mu2Rel: number[] = [];

  for (const f of files) {
    const snaps = parseCsv(f);
    const spots = snaps.map((s) => s.spot);
    let warmP: MixtureParams | null = null;
    let warmV: MixtureParams | null = null;

    snaps.forEach((snap, idx) => {
      if (idx % 5 !== 0) return;
      const cons = toConstraints(snap);
      if (cons.length < 3) return;
      const sigmaRef = trailingAnnualVol(spots, idx);

      const prod = fitBucket({ spot: snap.spot, constraints: cons, sigmaRef, warmStart: warmP, cfg: CFG });
      const res = fitBucketVariant({ spot: snap.spot, constraints: cons, sigmaRef, warmStart: warmV, cfg: CFG }, VARIANTS.baseline);
      if (!prod || !res) return;
      warmP = prod.params;
      warmV = res.params;

      n++;
      worst = Math.max(worst, maxRelDiff(prod.params, res.params));

      const lnSpot = Math.log(snap.spot);
      const hw = CFG.fit.muHalfWidth;
      const sHi = CFG.fit.sigmaBounds[1];
      if (prod.params.sigma2 >= sHi - 1e-6) atSigmaHi++;
      if (prod.params.sigma2 >= 0.9 * sHi) nearSigmaHi++;
      if (prod.params.mu2 <= lnSpot - hw + 1e-6) atMuLo++;
      if (prod.params.mu2 >= lnSpot + hw - 1e-6) atMuHi++;
      sigma2s.push(prod.params.sigma2);
      mu2Rel.push(prod.params.mu2 - lnSpot);
    });
  }

  const pct = (x: number) => `${((100 * x) / n).toFixed(2)}%`;
  const q = (xs: number[], p: number) => {
    const s = [...xs].sort((a, b) => a - b);
    return s[Math.min(s.length - 1, Math.floor(p * s.length))]!;
  };

  console.log(`\n1. EQUIVALENCE (research baseline vs production fitBucket)`);
  console.log(`   fits compared: ${n}`);
  console.log(`   worst relative parameter difference: ${worst.toExponential(3)}`);
  console.log(`   ${worst < 1e-9 ? 'PASS — research baseline IS production' : '*** FAIL — copy has drifted ***'}`);

  console.log(`\n2. DO PRODUCTION'S BOUNDS BIND?  (sigma2 hi = ${CFG.fit.sigmaBounds[1]}, mu2 half-width = ${CFG.fit.muHalfWidth})`);
  console.log(`   sigma2 AT upper bound   : ${atSigmaHi} / ${n}  (${pct(atSigmaHi)})`);
  console.log(`   sigma2 within 10% of it : ${nearSigmaHi} / ${n}  (${pct(nearSigmaHi)})`);
  console.log(`   mu2 AT lower bound      : ${atMuLo} / ${n}  (${pct(atMuLo)})`);
  console.log(`   mu2 AT upper bound      : ${atMuHi} / ${n}  (${pct(atMuHi)})`);
  console.log(`   sigma2 distribution     : p50 ${q(sigma2s, 0.5).toFixed(4)}  p90 ${q(sigma2s, 0.9).toFixed(4)}  p99 ${q(sigma2s, 0.99).toFixed(4)}  max ${Math.max(...sigma2s).toFixed(4)}`);
  console.log(`   mu2 - ln(spot)          : p01 ${q(mu2Rel, 0.01).toFixed(4)}  p10 ${q(mu2Rel, 0.1).toFixed(4)}  p50 ${q(mu2Rel, 0.5).toFixed(4)}  min ${Math.min(...mu2Rel).toFixed(4)}`);
  const binds = atSigmaHi + atMuLo > 0.005 * n;
  console.log(`\n   => ${binds ? 'bounds DO bind; variant A can matter' : 'bounds essentially NEVER bind => VARIANT A IS A NO-OP'}`);
}

main();
