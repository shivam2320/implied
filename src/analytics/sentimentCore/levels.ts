/**
 * Support & Resistance (v2) — reads the shared sentiment pipeline.
 *
 * Consumes the cleaned, debiased, weighted `MarketConstraint`s and the fitted
 * distribution per bucket. It never re-reads raw prices and never re-implements
 * market-kind handling — the survival mapping (incl. future DIP reflection) lives
 * in `constraintSurvival`, the single authority.
 *
 * Three views per (asset, bucket, primary expiry):
 *   • Key Levels — strikes the crowd is near-certain about (floors / ceilings)
 *   • Cliffs — density-normalized probability walls (merged, span-capped)
 *   • Range Bands — the box, from renormalized range-bucket odds
 * Plus a `ladder_dislocations` feed (monotonicity + overround) and fit validation.
 */
import type { SentimentCoreConfig } from './config.js';
import { defaultSentimentCoreConfig } from './config.js';
import type { BucketFit, ExpiryBucket, MarketConstraint } from './types.js';
import { constraintSurvival, mixtureCdf } from './distribution.js';
import { clamp, isotonic } from './numeric.js';

const HOUR_MS = 3_600_000;

export type LevelStrength = 'decent' | 'strong' | 'very_strong';
export type CliffType = 'SUPPORT' | 'RESISTANCE';
export type DislocationReason = 'monotonicity' | 'overround';

export interface KeyLevel {
  price: number;
  above_odds: number; // S(K) = P(finish ≥ K)
  certainty: number; // support → S(K); resistance → 1 − S(K)
  strength: LevelStrength;
  depth_confidence: number; // from the defining strike's weight
  fit_agreement: number | null; // vs the fitted CDF (null if no fit)
  confidence: number; // depth × (0.5 + 0.5·fit_agreement)
  expiry_date: string;
}

export interface Cliff {
  type: CliffType;
  strike: number; // location: upper strike of the steepest step in the run
  span: [number, number]; // [K_low, K_high] of the merged wall
  magnitude: number; // total mass across the run (0..1), kept for continuity
  strength: number; // density = mass / span_pct
  from_probability: number; // S(K_low)
  to_probability: number; // S(K_high)
  depth_confidence: number; // min weight of strikes in the run
  fit_agreement: number | null;
  confidence: number;
  expiry_date: string;
}

export interface RangeBand {
  low: number;
  high: number;
}
export type RangeBands = Record<LevelStrength, RangeBand | null>;

export interface LadderDislocation {
  market_id: string;
  raw_p: number;
  adjusted_p: number;
  w: number;
  reason: DislocationReason;
}

export interface SecondaryExpiry {
  expiry_date: string;
  weight: number;
  n_markets: number;
}

export interface LevelsOutput {
  bucket: ExpiryBucket;
  expiry_date: string | null; // primary expiry (highest total weight); null if empty
  support: KeyLevel[]; // key (nearest) floor first
  resistance: KeyLevel[]; // key (nearest) ceiling first
  cliffs: Cliff[]; // strongest wall first
  range_bands: RangeBands;
  ladder_dislocations: LadderDislocation[];
  secondary_expiries: SecondaryExpiry[];
}

interface LadderPoint {
  strike: number;
  survival: number; // raw (debiased) S(K)
  adjusted: number; // isotonic S(K)
  weight: number;
  marketId: string;
}

// ─── Fix 1 + band filter (Fix 7): ladder points from the shared constraints ──────

function ladderPoints(cons: MarketConstraint[], spot: number, bandPct: number): Array<Omit<LadderPoint, 'adjusted'>> {
  const out: Array<Omit<LadderPoint, 'adjusted'>> = [];
  for (const c of cons) {
    const s = constraintSurvival(c); // ABOVE / UP_DOWN / DIP → {strike, survival}; RANGE → null
    if (!s) continue;
    if (Math.abs(s.strike - spot) / spot > bandPct) continue; // ± band around spot
    out.push({ strike: s.strike, survival: clamp(s.survival, 0, 1), weight: Math.max(0, c.weight), marketId: c.marketId });
  }
  // De-dupe strikes (keep the heaviest), then sort ascending.
  const byStrike = new Map<number, Omit<LadderPoint, 'adjusted'>>();
  for (const p of out) {
    const prev = byStrike.get(p.strike);
    if (!prev || p.weight > prev.weight) byStrike.set(p.strike, p);
  }
  return [...byStrike.values()].sort((a, b) => a.strike - b.strike);
}

// ─── Fix 2: weighted isotonic survival + monotonicity dislocations ───────────────

function isotonicLadder(
  points: Array<Omit<LadderPoint, 'adjusted'>>,
  cfg: SentimentCoreConfig,
): { curve: LadderPoint[]; dislocations: LadderDislocation[] } {
  if (points.length === 0) return { curve: [], dislocations: [] };
  const adj = isotonic(points.map((p) => p.survival), points.map((p) => p.weight), /* increasing */ false);
  const curve: LadderPoint[] = points.map((p, i) => ({ ...p, adjusted: clamp(adj[i]!, 0, 1) }));
  const dislocations: LadderDislocation[] = [];
  for (const p of curve) {
    if (Math.abs(p.survival - p.adjusted) > cfg.levels.isotonicFlag) {
      dislocations.push({ market_id: p.marketId, raw_p: round4(p.survival), adjusted_p: round4(p.adjusted), w: round3(p.weight), reason: 'monotonicity' });
    }
  }
  return { curve, dislocations };
}

// ─── Fix 6: validation against the fitted distribution ───────────────────────────

function levelFitAgreement(K: number, certainty: number, side: CliffType, fit: BucketFit | null): number | null {
  if (!fit) return null;
  const fitAbove = 1 - mixtureCdf(K, fit.params);
  const fitCertainty = side === 'SUPPORT' ? fitAbove : 1 - fitAbove;
  return clamp(1 - Math.abs(certainty - fitCertainty), 0, 1);
}
function cliffFitAgreement(kLow: number, kHigh: number, mass: number, fit: BucketFit | null): number | null {
  if (!fit) return null;
  const fitMass = mixtureCdf(kHigh, fit.params) - mixtureCdf(kLow, fit.params); // = F(hi) − F(lo)
  return clamp(1 - Math.abs(mass - fitMass), 0, 1);
}
function foldConfidence(depth: number, agreement: number | null): number {
  return round3(agreement == null ? depth : depth * (0.5 + 0.5 * agreement));
}

// ─── Fix 1 + 6: Key Levels ───────────────────────────────────────────────────────

function tierOf(certainty: number, t: { decent: number; strong: number; veryStrong: number }): LevelStrength {
  return certainty >= t.veryStrong ? 'very_strong' : certainty >= t.strong ? 'strong' : 'decent';
}

function collapseByTier(levels: KeyLevel[]): KeyLevel[] {
  const seen = new Set<LevelStrength>();
  const out: KeyLevel[] = [];
  for (const l of levels) {
    if (seen.has(l.strength)) continue;
    seen.add(l.strength);
    out.push(l);
  }
  return out;
}

function detectLevels(curve: LadderPoint[], bucket: ExpiryBucket, fit: BucketFit | null, expiry: string, cfg: SentimentCoreConfig): {
  support: KeyLevel[];
  resistance: KeyLevel[];
} {
  const t = cfg.levels.tiers[bucket === 'longer' ? 'longer' : bucket];
  const support: KeyLevel[] = [];
  const resistance: KeyLevel[] = [];
  for (const p of curve) {
    const S = p.adjusted;
    if (S >= t.decent) {
      const agreement = levelFitAgreement(p.strike, S, 'SUPPORT', fit);
      support.push(mkLevel(p, S, S, tierOf(S, t), agreement, expiry));
    } else if (1 - S >= t.decent) {
      const cert = 1 - S;
      const agreement = levelFitAgreement(p.strike, cert, 'RESISTANCE', fit);
      resistance.push(mkLevel(p, S, cert, tierOf(cert, t), agreement, expiry));
    }
  }
  support.sort((a, b) => b.price - a.price); // highest floor = key support
  resistance.sort((a, b) => a.price - b.price); // lowest ceiling = key resistance
  return { support: collapseByTier(support), resistance: collapseByTier(resistance) };
}

function mkLevel(p: LadderPoint, aboveOdds: number, certainty: number, strength: LevelStrength, agreement: number | null, expiry: string): KeyLevel {
  return {
    price: p.strike,
    above_odds: round4(aboveOdds),
    certainty: round4(certainty),
    strength,
    depth_confidence: round3(p.weight),
    fit_agreement: agreement == null ? null : round3(agreement),
    confidence: foldConfidence(p.weight, agreement),
    expiry_date: expiry,
  };
}

// ─── Fix 4: density-normalized cliffs with step merging ──────────────────────────

function detectCliffs(curve: LadderPoint[], spot: number, fit: BucketFit | null, expiry: string, cfg: SentimentCoreConfig): Cliff[] {
  const L = cfg.levels;
  // Per-step density on the isotonic curve.
  interface Step { i: number; drop: number; density: number }
  const steps: Step[] = [];
  for (let i = 0; i < curve.length - 1; i++) {
    const drop = curve[i]!.adjusted - curve[i + 1]!.adjusted;
    const gapFrac = (curve[i + 1]!.strike - curve[i]!.strike) / spot;
    if (gapFrac <= 0) continue;
    steps.push({ i, drop, density: drop / gapFrac });
  }
  // Merge consecutive steps whose density each clears the merge floor.
  const cliffs: Cliff[] = [];
  let run: Step[] = [];
  const flush = () => {
    if (run.length === 0) return;
    const first = run[0]!.i;
    const last = run[run.length - 1]!.i + 1; // upper strike index of the last step
    const kLow = curve[first]!.strike;
    const kHigh = curve[last]!.strike;
    const mass = curve[first]!.adjusted - curve[last]!.adjusted;
    const spanPct = (kHigh - kLow) / spot;
    if (mass >= L.cliffMassFloor && spanPct > 0 && spanPct <= L.cliffMaxSpanPct) {
      const steepest = run.reduce((a, b) => (b.drop > a.drop ? b : a));
      const location = curve[steepest.i + 1]!.strike;
      // Depth confidence = min weight of strikes in the run.
      let depth = Infinity;
      for (let j = first; j <= last; j++) depth = Math.min(depth, curve[j]!.weight);
      const agreement = cliffFitAgreement(kLow, kHigh, mass, fit);
      cliffs.push({
        type: location < spot ? 'SUPPORT' : 'RESISTANCE',
        strike: location,
        span: [kLow, kHigh],
        magnitude: round3(mass),
        strength: round2(mass / spanPct),
        from_probability: round4(curve[first]!.adjusted),
        to_probability: round4(curve[last]!.adjusted),
        depth_confidence: round3(depth),
        fit_agreement: agreement == null ? null : round3(agreement),
        confidence: foldConfidence(depth, agreement),
        expiry_date: expiry,
      });
    }
    run = [];
  };
  for (const s of steps) {
    if (s.density >= L.cliffMergeMinDensity) run.push(s);
    else flush();
  }
  flush();
  return cliffs.sort((a, b) => b.strength - a.strength);
}

// ─── Fix 5: renormalized range bands + overround dislocation ─────────────────────

function computeRangeBands(cons: MarketConstraint[], spot: number, bandPct: number, cfg: SentimentCoreConfig): {
  bands: RangeBands;
  dislocation: LadderDislocation | null;
} {
  const raw = cons
    .filter((c) => c.kind === 'RANGE' && c.strikes[0] != null && c.strikes[1] != null)
    .map((c) => ({ low: c.strikes[0]!, high: c.strikes[1]!, yes: c.pDebiased, w: Math.max(0, c.weight), id: c.marketId }))
    .filter((b) => Math.abs((b.low + b.high) / 2 - spot) / spot <= bandPct)
    .sort((a, b) => a.low - b.low);
  const empty: RangeBands = { decent: null, strong: null, very_strong: null };
  if (raw.length === 0) return { bands: empty, dislocation: null };

  // Fix 5: renormalize (negRisk group — exactly one resolves YES).
  const sum = raw.reduce((a, b) => a + b.yes, 0);
  const overround = sum - 1;
  const norm = raw.map((b) => ({ ...b, yes: sum > 0 ? b.yes / sum : 0 }));
  const totalW = raw.reduce((a, b) => a + b.w, 0);
  const dislocation: LadderDislocation | null =
    Math.abs(overround) > cfg.levels.overroundFlag && totalW > 0
      ? { market_id: `range-group@${round4(spot)}`, raw_p: round4(sum), adjusted_p: 1, w: round3(totalW), reason: 'overround' }
      : null;

  // Modal bucket, widen outward while the next bucket's NO odds stay below cutoff.
  let m = 0;
  for (let i = 1; i < norm.length; i++) if (norm[i]!.yes > norm[m]!.yes) m = i;
  const bandFor = (cutoff: number): RangeBand => {
    let lo = m;
    let hi = m;
    while (lo - 1 >= 0 && 1 - norm[lo - 1]!.yes < cutoff) lo -= 1;
    while (hi + 1 < norm.length && 1 - norm[hi + 1]!.yes < cutoff) hi += 1;
    return { low: norm[lo]!.low, high: norm[hi]!.high };
  };
  const c = cfg.levels.rangeNoCutoff;
  return { bands: { decent: bandFor(c.decent), strong: bandFor(c.strong), very_strong: bandFor(c.veryStrong) }, dislocation };
}

// ─── Fix 3: one curve per expiry, primary by weight ──────────────────────────────

export interface ComputeLevelsInput {
  bucket: ExpiryBucket;
  cons: MarketConstraint[]; // this bucket's debiased constraints (any expiries)
  fit: BucketFit | null;
  spot: number;
  nowMs: number;
  cfg?: SentimentCoreConfig;
}

function expiryKey(c: MarketConstraint, nowMs: number): number {
  return Math.round((nowMs + c.tauHours * HOUR_MS) / HOUR_MS); // expiry rounded to the hour
}

/** Full support/resistance for one bucket. Groups by expiry; reports the heaviest. */
export function computeBucketLevels(input: ComputeLevelsInput): LevelsOutput {
  const cfg = input.cfg ?? defaultSentimentCoreConfig;
  const { bucket, cons, fit, spot, nowMs } = input;
  const bandPct = cfg.levels.bandPct[bucket === 'longer' ? 'longer' : bucket];

  const empty: LevelsOutput = {
    bucket, expiry_date: null, support: [], resistance: [], cliffs: [],
    range_bands: { decent: null, strong: null, very_strong: null }, ladder_dislocations: [], secondary_expiries: [],
  };
  if (cons.length === 0 || spot <= 0) return empty;

  // Group by expiry; pick the highest-total-weight expiry as primary (Fix 3).
  const byExpiry = new Map<number, MarketConstraint[]>();
  for (const c of cons) {
    const k = expiryKey(c, nowMs);
    (byExpiry.get(k) ?? byExpiry.set(k, []).get(k)!).push(c);
  }
  const groups = [...byExpiry.entries()].map(([k, cs]) => ({ k, cs, weight: cs.reduce((a, c) => a + c.weight, 0) }));
  groups.sort((a, b) => b.weight - a.weight);
  const primary = groups[0]!;
  const expiry = new Date(primary.k * HOUR_MS).toISOString();

  const raw = ladderPoints(primary.cs, spot, bandPct);
  const { curve, dislocations } = isotonicLadder(raw, cfg);
  const { support, resistance } = detectLevels(curve, bucket, fit, expiry, cfg);
  const cliffs = detectCliffs(curve, spot, fit, expiry, cfg);
  const { bands, dislocation } = computeRangeBands(primary.cs, spot, bandPct, cfg);

  return {
    bucket,
    expiry_date: expiry,
    support,
    resistance,
    cliffs,
    range_bands: bands,
    ladder_dislocations: dislocation ? [...dislocations, dislocation] : dislocations,
    secondary_expiries: groups.slice(1).map((g) => ({ expiry_date: new Date(g.k * HOUR_MS).toISOString(), weight: round3(g.weight), n_markets: g.cs.length })),
  };
}

function round4(x: number): number {
  return Math.round(x * 10_000) / 10_000;
}
function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
function round2(x: number): number {
  return Math.round(x * 100) / 100;
}
