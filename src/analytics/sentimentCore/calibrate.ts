/**
 * calibrate.ts — backtest + (A, B) grid-search harness (skeleton).
 *
 * Replays historical order books through the *identical* `runAsset` pipeline (no
 * look-ahead) and scores each (A, B) pair by the information coefficient of the
 * headline pre-tanh signal against forward 4h / 24h spot returns. Only the history
 * loader is a stub — everything downstream is wired.
 *
 * Run: `tsx src/analytics/sentimentCore/calibrate.ts` (once the loader is filled in).
 */
import { runAsset } from './pipeline.js';
import { computeScore } from './score.js';
import { emptyState, type SentimentCoreState } from './persistence.js';
import { resolveConfig, type DeepPartial, type SentimentCoreConfig } from './config.js';
import type { RawMarket, SpotReader, VolReader, RealizedVolReader } from './sources.js';

/** One replay frame: everything the pipeline needs at a single instant. */
export interface ReplayFrame {
  nowMs: number;
  asset: string;
  rawMarkets: RawMarket[];
  /** Realized spot at (nowMs + 4h) and (nowMs + 24h), for forward-return scoring. */
  fwdSpot4h: number | null;
  fwdSpot24h: number | null;
  spotNow: number;
}

export interface ReplaySources {
  spotReader: SpotReader;
  volReader: VolReader;
  realizedVolReader?: RealizedVolReader;
}

export interface CalibrationScore {
  A: number;
  B: number;
  ic4h: number;
  ic24h: number;
  n: number;
}

/** Pearson correlation (information coefficient). */
export function informationCoefficient(xs: number[], ys: number[]): number {
  const n = Math.min(xs.length, ys.length);
  if (n < 2) return 0;
  const mx = xs.reduce((a, b) => a + b, 0) / n;
  const my = ys.reduce((a, b) => a + b, 0) / n;
  let cov = 0;
  let vx = 0;
  let vy = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i]! - mx;
    const dy = ys[i]! - my;
    cov += dx * dy;
    vx += dx * dx;
    vy += dy * dy;
  }
  if (vx === 0 || vy === 0) return 0;
  return cov / Math.sqrt(vx * vy);
}

/**
 * Replay a chronological history once and collect the headline pre-tanh signal
 * alongside forward returns. The score/label depend on (A, B) only through the
 * final tanh, so we record the *linear* headline (A·bias + B·momentum_z is
 * reconstructed per candidate) — here we record bias and momentum_z separately so
 * the grid search doesn't need to re-replay the (expensive) fit for each (A, B).
 */
export interface ReplayRecord {
  bias: number;
  momentumZ: number;
  ret4h: number | null;
  ret24h: number | null;
}

export function replayHistory(
  frames: ReplayFrame[],
  sources: ReplaySources,
  cfg: SentimentCoreConfig,
): ReplayRecord[] {
  let state: SentimentCoreState = emptyState();
  const records: ReplayRecord[] = [];
  for (const f of frames) {
    const res = runAsset({
      asset: f.asset,
      rawMarkets: f.rawMarkets,
      nowMs: f.nowMs,
      spotReader: sources.spotReader,
      volReader: sources.volReader,
      realizedVolReader: sources.realizedVolReader,
      state,
      cfg,
    });
    state = res.state;
    const h = res.headline;
    if (h && h.bias != null) {
      records.push({
        bias: h.bias,
        momentumZ: h.momentum_z,
        ret4h: f.fwdSpot4h != null ? Math.log(f.fwdSpot4h / f.spotNow) : null,
        ret24h: f.fwdSpot24h != null ? Math.log(f.fwdSpot24h / f.spotNow) : null,
      });
    }
  }
  return records;
}

/** Grid-search (A, B) against forward-return IC over pre-collected replay records. */
export function gridSearch(
  records: ReplayRecord[],
  aGrid: number[],
  bGrid: number[],
): CalibrationScore[] {
  const out: CalibrationScore[] = [];
  for (const A of aGrid) {
    for (const B of bGrid) {
      const sig: number[] = [];
      const r4: number[] = [];
      const r24: number[] = [];
      for (const rec of records) {
        const s = computeScore(rec.bias, rec.momentumZ, resolveConfig({ score: { A, B } })).linear;
        if (rec.ret4h != null) {
          sig.push(s);
          r4.push(rec.ret4h);
        }
        if (rec.ret24h != null) r24.push(rec.ret24h);
      }
      out.push({
        A,
        B,
        ic4h: informationCoefficient(sig, r4),
        ic24h: informationCoefficient(sig.slice(0, r24.length), r24),
        n: sig.length,
      });
    }
  }
  return out.sort((a, b) => b.ic4h - a.ic4h);
}

// ─── Entrypoint ──────────────────────────────────────────────────────────────────

/** TODO: load real historical frames (replayed CLOB books + forward spot). */
export function loadHistory(_opts: { asset: string; fromMs: number; toMs: number }): ReplayFrame[] {
  throw new Error('loadHistory: not implemented — wire the historical CLOB/spot replay source here');
}

export async function main(): Promise<void> {
  const cfg = resolveConfig();
  void cfg;
  // const frames = loadHistory({ asset: 'BTC', fromMs, toMs });
  // const records = replayHistory(frames, sources, cfg);
  // const scores = gridSearch(records, [0.5, 0.75, 1.0, 1.25], [0.2, 0.4, 0.6]);
  // console.table(scores.slice(0, 10));
  throw new Error('calibrate.main: fill in loadHistory + sources to run the backtest');
}

// Allow `override` typing to be re-exported for callers building configs.
export type { DeepPartial };
