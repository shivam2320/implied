/**
 * Model-health monitor — the LIVE version of the offline PIT + coverage backtest.
 *
 * Three stages, mirroring the SignalOutcome pattern (fire-time capture → forward
 * evaluation → aggregate):
 *   1. captureModelFits()   — every cycle, log each bucket's fitted θ + predicted
 *                              quantile bands + the expiry when its outcome is known.
 *   2. evaluatePendingFits() — once expiry passes, fill in the realized terminal spot
 *                              and compute PIT = F_model(realized) + interval hits.
 *   3. getModelHealth()      — aggregate evaluated rows into PIT histogram + 50/90
 *                              coverage per bucket. Flat PIT + on-target coverage =
 *                              the distribution is still matching reality.
 *
 * No look-ahead: bands are frozen at fire time; only expired rows are ever scored.
 */
import { prisma } from '../../lib/prisma.js';
import { logger } from '../../lib/logger.js';
import { mixtureCdf } from '../../analytics/sentimentCore/distribution.js';
import { bisect } from '../../analytics/sentimentCore/numeric.js';
import type { MixtureParams } from '../../analytics/sentimentCore/types.js';
import type { SentimentCoreSnapshot } from './sentimentCore.service.js';

const HEALTH_WINDOW_DAYS = 45;
const REALIZED_TOLERANCE_MS = 2 * 3_600_000; // accept a tick within ±2h of expiry
const LEVEL_THROTTLE_MS = 55 * 60_000; // capture each bucket's levels ~hourly, not every cycle
const quantile = (p: number, params: MixtureParams, lo: number, hi: number) => bisect((x) => mixtureCdf(x, params), lo, hi, p);

/** Stage 1 — persist every bucket's fit + predicted bands (called per asset per cycle). */
export async function captureModelFits(snap: SentimentCoreSnapshot, nowMs: number): Promise<number> {
  if (snap.spot == null || snap.spot <= 0) return 0;
  const data = [];
  for (const b of snap.buckets) {
    const d = b.distribution;
    if (!d) continue;
    // The terminal price is known at the bucket's (heaviest) expiry — from the levels
    // output. Skip buckets without a resolvable future expiry (can't be scored).
    const lvl = snap.levels.find((l) => l.bucket === b.bucket);
    const exp = lvl?.expiry_date ? new Date(lvl.expiry_date) : null;
    if (!exp || exp.getTime() <= nowMs) continue;
    const params: MixtureParams = { mu1: d.mu1, sigma1: d.sigma1, mu2: d.mu2, sigma2: d.sigma2, lambda: d.lambda };
    const lo = snap.spot * 0.2, hi = snap.spot * 5;
    data.push({
      asset: snap.asset, bucket: b.bucket, spot: snap.spot, median: d.median,
      params: params as unknown as object, fitRmse: b.fit_rmse ?? null, coverage: b.coverage ?? null,
      sentimentScore: b.score ?? null, sentimentLabel: b.label ?? null,
      p05: quantile(0.05, params, lo, hi), p25: quantile(0.25, params, lo, hi),
      p75: quantile(0.75, params, lo, hi), p95: quantile(0.95, params, lo, hi),
      firedAt: new Date(nowMs), expiresAt: exp,
    });
  }
  if (!data.length) return 0;
  await prisma.modelFitEval.createMany({ data });
  return data.length;
}

/** Nearest spot tick to `at` (within ±tolerance); null if none. */
async function realizedSpotAt(asset: string, at: Date): Promise<number | null> {
  const before = await prisma.priceTick.findFirst({
    where: { asset, at: { lte: new Date(at.getTime() + REALIZED_TOLERANCE_MS) } },
    orderBy: { at: 'desc' }, select: { price: true, at: true },
  });
  if (before && Math.abs(before.at.getTime() - at.getTime()) <= REALIZED_TOLERANCE_MS) return before.price;
  return null;
}

/** Stage 2 — score every fit whose expiry has passed. Returns rows evaluated. */
export async function evaluatePendingFits(nowMs = Date.now(), limit = 3000): Promise<number> {
  const due = await prisma.modelFitEval.findMany({
    where: { evaluated: false, expiresAt: { lte: new Date(nowMs) } },
    orderBy: { expiresAt: 'asc' }, take: limit,
  });
  let n = 0;
  for (const r of due) {
    const realized = await realizedSpotAt(r.asset, r.expiresAt);
    if (realized == null) continue; // no tick near expiry yet — retry next cycle
    const params = r.params as unknown as MixtureParams;
    await prisma.modelFitEval.update({
      where: { id: r.id },
      data: {
        realized, pit: mixtureCdf(realized, params),
        in50: realized >= r.p25 && realized <= r.p75,
        in90: realized >= r.p05 && realized <= r.p95,
        evaluated: true,
      },
    });
    n += 1;
  }
  if (n) logger.info({ evaluated: n }, 'model-health: scored fits');
  return n;
}

export interface BucketHealth {
  bucket: string;
  n: number;
  // width / VOLATILITY
  in50: number | null; // 50%-band coverage (target 0.50)
  in90: number | null; // 90%-band coverage (target 0.90)
  pit_histogram: number[]; // 10 bins, each ~0.10 if calibrated
  pit_calibration_error: number | null; // mean |bin − 0.10| — 0 = perfectly flat
  // center / DRIFT — P(realized > median); 0.50 = honestly centered
  median_calibration: number | null;
  // asymmetry / SKEW — realized tail hits; both ≈ 0.05 & equal = honest
  tail_left: number | null;
  tail_right: number | null;
  // SENTIMENT direction — P(price moved the way sentiment leaned). ~0.50 = efficient
  // market (no directional edge, expected); < 0.45 = inverted (a real problem).
  sentiment_hit_rate: number | null;
  sentiment_n: number;
  checks: { probability: string; volatility: string; drift: string; skew: string; sentiment: string };
  verdict: string;
}

const SENT_DIR = 0.15; // |score| above this counts as a directional call

const flag = (ok: boolean, warn: string) => (ok ? 'ok' : warn);

/** Stage 3 — aggregate evaluated rows into the live per-metric health report. */
export async function getModelHealth(asset: string): Promise<{ asset: string; window_days: number; buckets: BucketHealth[] }> {
  const since = new Date(Date.now() - HEALTH_WINDOW_DAYS * 86_400_000);
  const rows = await prisma.modelFitEval.findMany({
    where: { asset, evaluated: true, firedAt: { gte: since } },
    select: { bucket: true, pit: true, in50: true, in90: true, median: true, p05: true, p95: true, realized: true, spot: true, sentimentScore: true },
  });
  const byBucket = new Map<string, typeof rows>();
  for (const r of rows) (byBucket.get(r.bucket) ?? byBucket.set(r.bucket, []).get(r.bucket)!).push(r);

  const empty = { in50: null, in90: null, pit_histogram: [], pit_calibration_error: null, median_calibration: null, tail_left: null, tail_right: null, sentiment_hit_rate: null, sentiment_n: 0 };
  const buckets: BucketHealth[] = [];
  for (const bucket of ['daily', 'weekly', 'monthly', 'longer']) {
    const rs = byBucket.get(bucket) ?? [];
    if (!rs.length) { buckets.push({ bucket, n: 0, ...empty, checks: { probability: 'no data', volatility: 'no data', drift: 'no data', skew: 'no data', sentiment: 'no data' }, verdict: 'no data' }); continue; }
    const n = rs.length;
    const hist = new Array(10).fill(0);
    for (const r of rs) if (r.pit != null) hist[Math.min(9, Math.max(0, Math.floor(r.pit * 10)))]++;
    const pitHist = hist.map((h) => h / n);
    const calErr = pitHist.reduce((a, f) => a + Math.abs(f - 0.1), 0) / 10;
    const in50 = rs.reduce((a, r) => a + (r.in50 ? 1 : 0), 0) / n;
    const in90 = rs.reduce((a, r) => a + (r.in90 ? 1 : 0), 0) / n;
    const medCal = rs.reduce((a, r) => a + (r.realized != null && r.realized > r.median ? 1 : 0), 0) / n; // drift
    const tailL = rs.reduce((a, r) => a + (r.realized != null && r.realized < r.p05 ? 1 : 0), 0) / n; // skew
    const tailR = rs.reduce((a, r) => a + (r.realized != null && r.realized > r.p95 ? 1 : 0), 0) / n;
    // sentiment direction: among directional calls, did price move that way?
    const dir = rs.filter((r) => r.sentimentScore != null && Math.abs(r.sentimentScore) >= SENT_DIR && r.realized != null);
    const sentHit = dir.length ? dir.reduce((a, r) => a + ((r.sentimentScore! > 0) === (r.realized! > r.spot) ? 1 : 0), 0) / dir.length : null;

    const ends = pitHist[0]! + pitHist[9]!, mid = pitHist[4]! + pitHist[5]!;
    const checks = {
      probability: flag(calErr < 0.04, 'PIT not flat'),
      volatility: flag(Math.abs(in90 - 0.9) < 0.06, in90 < 0.84 ? 'too narrow' : 'too wide'),
      drift: flag(Math.abs(medCal - 0.5) < 0.07, medCal > 0.5 ? 'center low (realized above)' : 'center high'),
      skew: flag(Math.abs(tailL - tailR) < 0.05, tailL > tailR ? 'left tail heavy' : 'right tail heavy'),
      // efficient market ⇒ ~0.50 is expected & fine; only a systematically inverted signal is a fault.
      sentiment: sentHit == null || dir.length < 10 ? 'thin sample' : sentHit >= 0.47 ? 'ok' : 'inverted (signal backwards)',
    };
    const faults = [checks.probability, checks.volatility, checks.drift, checks.skew].filter((c) => c !== 'ok');
    const verdict = faults.length === 0 ? 'calibrated' : ends > 0.28 || in90 < 0.84 ? 'too narrow (overconfident)' : mid > 0.28 || in90 > 0.96 ? 'too wide (underconfident)' : `off: ${faults.join(', ')}`;

    buckets.push({
      bucket, n, in50: round3(in50), in90: round3(in90), pit_histogram: pitHist.map(round3), pit_calibration_error: round3(calErr),
      median_calibration: round3(medCal), tail_left: round3(tailL), tail_right: round3(tailR),
      sentiment_hit_rate: sentHit == null ? null : round3(sentHit), sentiment_n: dir.length, checks, verdict,
    });
  }
  return { asset, window_days: HEALTH_WINDOW_DAYS, buckets };
}

const round3 = (x: number) => Math.round(x * 1000) / 1000;

// ─── Support/Resistance hold-rate (the calibrateThresholds harness, live) ─────────

/** Stage 1 — log each declared key level (throttled hourly per asset+bucket). */
export async function captureLevelEvals(snap: SentimentCoreSnapshot, nowMs: number): Promise<number> {
  if (snap.spot == null || snap.spot <= 0) return 0;
  let inserted = 0;
  for (const lv of snap.levels) {
    const exp = lv.expiry_date ? new Date(lv.expiry_date) : null;
    if (!exp || exp.getTime() <= nowMs) continue;
    const last = await prisma.modelLevelEval.findFirst({ where: { asset: snap.asset, bucket: lv.bucket }, orderBy: { firedAt: 'desc' }, select: { firedAt: true } });
    if (last && nowMs - last.firedAt.getTime() < LEVEL_THROTTLE_MS) continue;
    const mk = (side: 'SUPPORT' | 'RESISTANCE', l: { price: number; certainty: number; strength: string }) =>
      ({ asset: snap.asset, bucket: lv.bucket, side, tier: l.strength, price: l.price, certainty: l.certainty, firedAt: new Date(nowMs), expiresAt: exp });
    const data = [
      ...(lv.support || []).map((l: any) => mk('SUPPORT', l)),
      ...(lv.resistance || []).map((l: any) => mk('RESISTANCE', l)),
    ];
    if (data.length) { await prisma.modelLevelEval.createMany({ data }); inserted += data.length; }
  }
  return inserted;
}

/** Stage 2 — score declared levels whose expiry has passed. */
export async function evaluatePendingLevels(nowMs = Date.now(), limit = 5000): Promise<number> {
  const due = await prisma.modelLevelEval.findMany({ where: { evaluated: false, expiresAt: { lte: new Date(nowMs) } }, orderBy: { expiresAt: 'asc' }, take: limit });
  let n = 0;
  for (const r of due) {
    const realized = await realizedSpotAt(r.asset, r.expiresAt);
    if (realized == null) continue;
    const held = r.side === 'SUPPORT' ? realized >= r.price : realized <= r.price;
    await prisma.modelLevelEval.update({ where: { id: r.id }, data: { realized, held, evaluated: true } });
    n += 1;
  }
  if (n) logger.info({ evaluated: n }, 'model-health: scored levels');
  return n;
}

export interface TierHold { bucket: string; side: string; tier: string; n: number; declared: number; held_rate: number; gap: number; verdict: string; }

/** Stage 3 — realized hold-rate per (bucket, side, tier) vs the declared certainty. */
export async function getLevelHoldRates(asset: string): Promise<{ asset: string; window_days: number; tiers: TierHold[] }> {
  const since = new Date(Date.now() - HEALTH_WINDOW_DAYS * 86_400_000);
  const rows = await prisma.modelLevelEval.findMany({ where: { asset, evaluated: true, firedAt: { gte: since } }, select: { bucket: true, side: true, tier: true, certainty: true, held: true } });
  const groups = new Map<string, typeof rows>();
  for (const r of rows) { const k = `${r.bucket}|${r.side}|${r.tier}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(r); }
  const tiers: TierHold[] = [];
  for (const [k, rs] of groups) {
    const [bucket, side, tier] = k.split('|');
    const n = rs.length;
    const declared = rs.reduce((a, r) => a + r.certainty, 0) / n;
    const heldRate = rs.reduce((a, r) => a + (r.held ? 1 : 0), 0) / n;
    const gap = heldRate - declared;
    tiers.push({ bucket: bucket!, side: side!, tier: tier!, n, declared: round3(declared), held_rate: round3(heldRate), gap: round3(gap),
      verdict: n < 10 ? 'thin sample' : gap < -0.05 ? `over-stated by ${Math.round(-gap * 100)}pp` : gap > 0.05 ? 'conservative' : 'holds as claimed' });
  }
  tiers.sort((a, b) => a.bucket.localeCompare(b.bucket) || a.side.localeCompare(b.side) || a.tier.localeCompare(b.tier));
  return { asset, window_days: HEALTH_WINDOW_DAYS, tiers };
}
