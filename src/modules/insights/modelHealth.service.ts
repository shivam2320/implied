/**
 * Model-health monitor — the LIVE version of the offline PIT + coverage backtest.
 *
 * Three stages: frozen forecast capture → forward evaluation → aggregation.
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
import { IMPLIED_MODEL_VERSION } from '../../analytics/sentimentCore/config.js';
import type { SentimentCoreSnapshot } from './sentimentCore.service.js';
import {
  MODEL_HEALTH_GATE_POLICY, aggregateGateStatus, heterogeneousCalibrationGate,
  pitUniformityGate, proportionGate, tailSymmetryGate, earliestIndependentByKey, type StatisticalGate,
} from './modelHealthStats.js';

const HEALTH_WINDOW_DAYS = 45;
const REALIZED_TOLERANCE_MS = 2 * 3_600_000; // accept a tick within ±2h of expiry
const quantile = (p: number, params: MixtureParams, lo: number, hi: number) => bisect((x) => mixtureCdf(x, params), lo, hi, p);

/** Stage 1 — persist each primary exact-settlement fit (called per asset per cycle). */
export async function captureModelFits(snap: SentimentCoreSnapshot, nowMs: number): Promise<number> {
  if (snap.spot == null || snap.spot <= 0) return 0;
  const data = [];
  const candidates = snap.series.length ? snap.series : snap.buckets;
  const existing = await prisma.modelFitEval.findMany({
    where: { asset: snap.asset, modelVersion: IMPLIED_MODEL_VERSION, expiresAt: { gt: new Date(nowMs) } },
    select: { expiresAt: true },
  });
  const capturedExpiries = new Set(existing.map((row) => row.expiresAt.getTime()));
  for (const b of candidates) {
    const d = b.distribution;
    if (!d) continue;
    // The fitted object carries its exact settlement. Never infer this from a
    // second analytics output or substitute a broad horizon boundary.
    const exp = b.expires_at ? new Date(b.expires_at) : null;
    if (!exp || exp.getTime() <= nowMs) continue;
    // One frozen forecast per settlement. Thousands of minute-by-minute updates
    // against the same realized price are not independent calibration samples.
    if (capturedExpiries.has(exp.getTime())) continue;
    const params: MixtureParams = { mu1: d.mu1, sigma1: d.sigma1, mu2: d.mu2, sigma2: d.sigma2, lambda: d.lambda };
    const lo = snap.spot * 0.2, hi = snap.spot * 5;
    data.push({
      asset: snap.asset, bucket: b.bucket, modelVersion: d.model_version,
      seriesId: b.series_id ?? `${snap.asset}:${exp.getTime()}`,
      leadHours: (exp.getTime() - nowMs) / 3_600_000,
      spot: snap.spot, median: d.median,
      params: params as unknown as object, fitRmse: b.fit_rmse ?? null, coverage: b.coverage ?? null,
      sentimentScore: b.score ?? null, sentimentLabel: b.label ?? null,
      p05: quantile(0.05, params, lo, hi), p25: quantile(0.25, params, lo, hi),
      p75: quantile(0.75, params, lo, hi), p95: quantile(0.95, params, lo, hi),
      firedAt: new Date(nowMs), expiresAt: exp,
    });
    capturedExpiries.add(exp.getTime());
  }
  if (!data.length) return 0;
  await prisma.modelFitEval.createMany({ data });
  return data.length;
}

/** Nearest spot tick to `at` (within ±tolerance); null if none. */
async function realizedSpotAt(asset: string, at: Date): Promise<{ price: number; observedAt: Date; lagSeconds: number } | null> {
  const before = await prisma.priceTick.findFirst({
    where: { asset, at: { lte: at, gte: new Date(at.getTime() - REALIZED_TOLERANCE_MS) } },
    orderBy: { at: 'desc' }, select: { price: true, at: true },
  });
  const after = await prisma.priceTick.findFirst({
    where: { asset, at: { gte: at, lte: new Date(at.getTime() + REALIZED_TOLERANCE_MS) } },
    orderBy: { at: 'asc' }, select: { price: true, at: true },
  });
  const selected = !before ? after : !after ? before
    : at.getTime() - before.at.getTime() <= after.at.getTime() - at.getTime() ? before : after;
  if (!selected) return null;
  return { price: selected.price, observedAt: selected.at, lagSeconds: Math.round((selected.at.getTime() - at.getTime()) / 1000) };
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
        realized: realized.price, realizedAt: realized.observedAt, realizedLagSeconds: realized.lagSeconds,
        pit: mixtureCdf(realized.price, params),
        in50: realized.price >= r.p25 && realized.price <= r.p75,
        in90: realized.price >= r.p05 && realized.price <= r.p95,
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
  gates: {
    pit_uniformity: StatisticalGate;
    coverage_50: StatisticalGate;
    coverage_90: StatisticalGate;
    median_centering: StatisticalGate;
    tail_symmetry: StatisticalGate;
    directional_interpretation: StatisticalGate;
  };
  gate_status: 'insufficient_sample' | 'partial' | 'pass' | 'warning' | 'fail';
  sample: { independence_unit: string; unique_settlements: number; serial_dependence_adjustment: string };
  checks: { probability: string; volatility: string; drift: string; skew: string; sentiment: string };
  verdict: string;
}

const SENT_DIR = 0.15; // |score| above this counts as a directional call

const gateLabel = (gate: StatisticalGate) => gate.status === 'pass' ? 'within gate' : gate.status.replaceAll('_', ' ');

/** Stage 3 — aggregate evaluated rows into the live per-metric health report. */
export async function getModelHealth(asset: string) {
  const since = new Date(Date.now() - HEALTH_WINDOW_DAYS * 86_400_000);
  const rows = await prisma.modelFitEval.findMany({
    where: { asset, modelVersion: IMPLIED_MODEL_VERSION, evaluated: true, firedAt: { gte: since } },
    select: { bucket: true, expiresAt: true, firedAt: true, pit: true, in50: true, in90: true, median: true, p05: true, p95: true, realized: true, spot: true, sentimentScore: true, realizedLagSeconds: true },
  });
  // Backward-compatible de-duplication for rows captured before the one-per-series
  // guard: one settlement outcome contributes exactly once.
  const independent = earliestIndependentByKey(rows, (row) => String(row.expiresAt.getTime()));
  const byBucket = new Map<string, typeof rows>();
  for (const r of independent) (byBucket.get(r.bucket) ?? byBucket.set(r.bucket, []).get(r.bucket)!).push(r);

  const buckets: BucketHealth[] = [];
  for (const bucket of ['daily', 'weekly', 'monthly', 'longer']) {
    const rs = byBucket.get(bucket) ?? [];
    const n = rs.length;
    const hist = new Array(10).fill(0);
    const pitRows = rs.filter((r) => r.pit != null);
    for (const r of pitRows) hist[Math.min(9, Math.max(0, Math.floor(r.pit! * 10)))]++;
    const pitHist = pitRows.length ? hist.map((h) => h / pitRows.length) : [];
    const calErr = pitHist.length ? pitHist.reduce((a, f) => a + Math.abs(f - 0.1), 0) / 10 : null;
    const coverage50Rows = rs.filter((r) => r.in50 != null);
    const coverage90Rows = rs.filter((r) => r.in90 != null);
    const in50Successes = coverage50Rows.filter((r) => r.in50).length;
    const in90Successes = coverage90Rows.filter((r) => r.in90).length;
    const in50 = coverage50Rows.length ? in50Successes / coverage50Rows.length : null;
    const in90 = coverage90Rows.length ? in90Successes / coverage90Rows.length : null;
    const centerRows = rs.filter((r) => r.realized != null);
    const medianAbove = centerRows.filter((r) => r.realized! > r.median).length;
    const medCal = centerRows.length ? medianAbove / centerRows.length : null;
    const leftCount = centerRows.filter((r) => r.realized! < r.p05).length;
    const rightCount = centerRows.filter((r) => r.realized! > r.p95).length;
    const tailL = centerRows.length ? leftCount / centerRows.length : null;
    const tailR = centerRows.length ? rightCount / centerRows.length : null;
    // sentiment direction: among directional calls, did price move that way?
    const dir = rs.filter((r) => r.sentimentScore != null && Math.abs(r.sentimentScore) >= SENT_DIR && r.realized != null);
    const directionalMatches = dir.filter((r) => (r.sentimentScore! > 0) === (r.realized! > r.spot)).length;
    const sentHit = dir.length ? directionalMatches / dir.length : null;
    const gates = {
      pit_uniformity: pitUniformityGate(hist),
      coverage_50: proportionGate(in50Successes, coverage50Rows.length, 0.5, MODEL_HEALTH_GATE_POLICY.coverage50.minN, MODEL_HEALTH_GATE_POLICY.coverage50.practicalTolerance),
      coverage_90: proportionGate(in90Successes, coverage90Rows.length, 0.9, MODEL_HEALTH_GATE_POLICY.coverage90.minN, MODEL_HEALTH_GATE_POLICY.coverage90.practicalTolerance),
      median_centering: proportionGate(medianAbove, centerRows.length, 0.5, MODEL_HEALTH_GATE_POLICY.median.minN, MODEL_HEALTH_GATE_POLICY.median.practicalTolerance),
      tail_symmetry: tailSymmetryGate(leftCount, rightCount, centerRows.length),
      directional_interpretation: proportionGate(directionalMatches, dir.length, 0.5, MODEL_HEALTH_GATE_POLICY.directionalInterpretation.minN, MODEL_HEALTH_GATE_POLICY.directionalInterpretation.practicalTolerance),
    };
    const primaryGates = [gates.pit_uniformity, gates.coverage_50, gates.coverage_90, gates.median_centering, gates.tail_symmetry];
    const gateStatus = aggregateGateStatus(primaryGates);
    const checks = {
      probability: gateLabel(gates.pit_uniformity),
      volatility: `${gateLabel(gates.coverage_50)} / ${gateLabel(gates.coverage_90)}`,
      drift: gateLabel(gates.median_centering),
      skew: gateLabel(gates.tail_symmetry),
      sentiment: `${gateLabel(gates.directional_interpretation)} (diagnostic only)`,
    };
    const verdict = gateStatus === 'pass' ? 'no material miscalibration detected'
      : gateStatus === 'partial' ? 'partially testable'
        : gateStatus === 'insufficient_sample' ? 'insufficient independent settlements'
          : gateStatus === 'warning' ? 'material estimate; statistically unresolved'
            : 'material statistically resolved miscalibration';

    buckets.push({
      bucket, n, in50: in50 == null ? null : round3(in50), in90: in90 == null ? null : round3(in90), pit_histogram: pitHist.map(round3), pit_calibration_error: calErr == null ? null : round3(calErr),
      median_calibration: medCal == null ? null : round3(medCal), tail_left: tailL == null ? null : round3(tailL), tail_right: tailR == null ? null : round3(tailR),
      sentiment_hit_rate: sentHit == null ? null : round3(sentHit), sentiment_n: dir.length,
      gates, gate_status: gateStatus,
      sample: { independence_unit: 'one_frozen_forecast_per_exact_settlement', unique_settlements: n, serial_dependence_adjustment: 'not_adjusted; p-values are monitoring diagnostics under an independence approximation' },
      checks, verdict,
    });
  }
  return {
    asset, model_version: IMPLIED_MODEL_VERSION, window_days: HEALTH_WINDOW_DAYS,
    gate_policy: {
      ...MODEL_HEALTH_GATE_POLICY,
      decision_rule: 'fail only when deviation is both practically material and p <= 0.01; warning when material but unresolved',
      multiple_testing: 'per-metric monitoring gates; no family-wise certification claim',
      directional_interpretation_in_overall_gate: false,
    },
    recommendation: null, buckets,
  };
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
    const seriesId = `${snap.asset}:${exp.getTime()}`;
    // Freeze one declaration set per exact settlement. Repeated hourly captures
    // share the same realized path/terminal outcome and are not new trials.
    const existing = await prisma.modelLevelEval.findFirst({
      where: { asset: snap.asset, modelVersion: IMPLIED_MODEL_VERSION, seriesId },
      select: { id: true },
    });
    if (existing) continue;
    const mk = (side: 'SUPPORT' | 'RESISTANCE', l: { price: number; certainty: number; strength: string; basis: string; event: string }) =>
      ({ asset: snap.asset, bucket: lv.bucket, modelVersion: IMPLIED_MODEL_VERSION, seriesId, basis: l.basis, event: l.event, side, tier: l.strength, price: l.price, certainty: l.certainty, firedAt: new Date(nowMs), expiresAt: exp });
    const data = [
      ...(lv.support || []).map((l: any) => mk('SUPPORT', l)),
      ...(lv.resistance || []).map((l: any) => mk('RESISTANCE', l)),
      ...(lv.barrier_support || []).map((l: any) => mk('SUPPORT', l)),
      ...(lv.barrier_resistance || []).map((l: any) => mk('RESISTANCE', l)),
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
    let realized: number | null = null;
    let held: boolean;
    if (r.basis === 'barrier') {
      const path = await prisma.priceTick.aggregate({
        where: { asset: r.asset, at: { gte: r.firedAt, lte: r.expiresAt } },
        _min: { price: true, at: true }, _max: { price: true, at: true },
      });
      if (path._min.at == null || path._max.at == null || path._min.price == null || path._max.price == null) continue;
      if (path._min.at.getTime() - r.firedAt.getTime() > REALIZED_TOLERANCE_MS || r.expiresAt.getTime() - path._max.at.getTime() > REALIZED_TOLERANCE_MS) continue;
      realized = r.side === 'SUPPORT' ? path._min.price : path._max.price;
      held = r.side === 'SUPPORT' ? path._min.price >= r.price : path._max.price <= r.price;
    } else {
      const terminal = await realizedSpotAt(r.asset, r.expiresAt);
      if (terminal == null) continue;
      realized = terminal.price;
      held = r.side === 'SUPPORT' ? realized >= r.price : realized <= r.price;
      await prisma.modelLevelEval.update({ where: { id: r.id }, data: { realized, realizedAt: terminal.observedAt, realizedLagSeconds: terminal.lagSeconds, held, evaluated: true } });
      n += 1;
      continue;
    }
    await prisma.modelLevelEval.update({ where: { id: r.id }, data: { realized, held, evaluated: true } });
    n += 1;
  }
  if (n) logger.info({ evaluated: n }, 'model-health: scored levels');
  return n;
}

export interface TierHold { bucket: string; basis: string; event: string | null; side: string; tier: string; n: number; declared: number; held_rate: number; gap: number; gate: StatisticalGate; verdict: string; }

/** Stage 3 — realized hold-rate per (bucket, side, tier) vs the declared certainty. */
export async function getLevelHoldRates(asset: string) {
  const since = new Date(Date.now() - HEALTH_WINDOW_DAYS * 86_400_000);
  const rows = await prisma.modelLevelEval.findMany({ where: { asset, modelVersion: IMPLIED_MODEL_VERSION, evaluated: true, firedAt: { gte: since } }, select: { bucket: true, basis: true, event: true, side: true, tier: true, certainty: true, held: true, seriesId: true, expiresAt: true, firedAt: true } });
  // Historical hourly captures for one settlement share one realized outcome and
  // are not independent trials. Keep the earliest frozen declaration per exact
  // settlement and group identity.
  const independent = earliestIndependentByKey(rows, (row) =>
    `${row.bucket}|${row.basis}|${row.event ?? ''}|${row.side}|${row.tier}|${row.seriesId ?? row.expiresAt.getTime()}`);
  const groups = new Map<string, typeof rows>();
  for (const r of independent) { const k = `${r.bucket}|${r.basis}|${r.event ?? ''}|${r.side}|${r.tier}`; (groups.get(k) ?? groups.set(k, []).get(k)!).push(r); }
  const tiers: TierHold[] = [];
  for (const [k, rs] of groups) {
    const [bucket, basis, event, side, tier] = k.split('|');
    const n = rs.length;
    const declared = rs.reduce((a, r) => a + r.certainty, 0) / n;
    const heldRate = rs.reduce((a, r) => a + (r.held ? 1 : 0), 0) / n;
    const gap = heldRate - declared;
    const gate = heterogeneousCalibrationGate(rs.map((row) => Boolean(row.held)), rs.map((row) => row.certainty));
    const verdict = gate.status === 'pass' ? 'no material calibration gap detected'
      : gate.status === 'insufficient_sample' ? 'insufficient independent settlements'
        : gate.status === 'warning' ? 'material gap; statistically unresolved'
          : gap < 0 ? 'declared probability materially overstated' : 'declared probability materially conservative';
    tiers.push({ bucket: bucket!, basis: basis!, event: event || null, side: side!, tier: tier!, n, declared: round3(declared), held_rate: round3(heldRate), gap: round3(gap), gate, verdict });
  }
  tiers.sort((a, b) => a.bucket.localeCompare(b.bucket) || a.side.localeCompare(b.side) || a.tier.localeCompare(b.tier));
  return {
    asset, model_version: IMPLIED_MODEL_VERSION, window_days: HEALTH_WINDOW_DAYS,
    gate_policy: {
      confidence_level: MODEL_HEALTH_GATE_POLICY.confidenceLevel,
      alpha: MODEL_HEALTH_GATE_POLICY.alpha,
      minimum_independent_settlements: MODEL_HEALTH_GATE_POLICY.levels.minN,
      practical_gap: MODEL_HEALTH_GATE_POLICY.levels.practicalTolerance,
      decision_rule: 'fail only when the calibration gap is both practically material and exact Poisson-binomial p <= 0.01',
    },
    sample: { independence_unit: 'one_frozen_level_declaration_per_exact_settlement_and_event_tier', repeated_intraday_captures: 'deduplicated' },
    recommendation: null,
    tiers,
  };
}
