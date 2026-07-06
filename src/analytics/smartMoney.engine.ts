import type { AssetMarketSet, MarketView } from './types.js';
import { bullishProbability } from './sentiment.engine.js';
import { weightedMean, clamp } from './math.js';
import { TIMEFRAME_BUCKETS, marketsInTimeframe, type Timeframe } from './timeframes.js';

/**
 * Smart Money vs Retail Engine
 * ────────────────────────────
 * Compares how *large, informed* capital is positioned against *retail* on an
 * asset. When the two diverge sharply, it often precedes a move.
 *
 * Primary basis — REAL HOLDERS (`proxy: 'holders'`). When per-market holder data
 * is synced, each binary market exposes AUM by wallet class per outcome. We take
 *   smart  = whale + dolphin + insider AUM   (large / informed capital)
 *   retail = shrimp AUM
 * and read each cohort's directional lean from how its capital splits across the
 * YES/NO outcomes (oriented to "bullish" by market structure), aggregated across
 * the asset's markets weighted by each cohort's AUM.
 *
 * Fallback basis — DEPTH (`proxy: 'depth'`). When too few markets have holder
 * data, we revert to the original heuristic: deep/liquid markets stand in for
 * "smart money", the thin long tail for retail. Clearly disclosed via `proxy`.
 *
 * Pure & deterministic.
 */

export type SmartMoneySignal =
  | 'SMART_BULLISH_DIVERGENCE' // smart money more bullish than retail
  | 'SMART_BEARISH_DIVERGENCE' // smart money more bearish than retail
  | 'ALIGNED';

export interface SmartMoneyResult {
  asset: string;
  horizon: string;
  retailSentiment: number | null; // 0..1
  smartMoneySentiment: number | null; // 0..1
  gap: number | null; // smart − retail, [-1,1]
  signal: SmartMoneySignal;
  smartMarketCount: number;
  retailMarketCount: number;
  confidence: number; // 0..1
  proxy: 'holders' | 'depth'; // discloses whether real capital or a heuristic
}

const GAP_THRESHOLD = 0.15; // |gap| beyond which we flag a divergence
// Minimum markets carrying a smart cohort before we trust the real-holder path.
const MIN_HOLDER_MARKETS = 2;

function depth(m: MarketView): number {
  return Math.max(0, m.volumeUsd) + Math.max(0, m.liquidityUsd);
}

/**
 * True when a market's YES outcome reads *bearish* (so a cohort's YES share must
 * be flipped to get its bullish lean). Mirrors `bullishProbability`'s orientation:
 * UP_DOWN "down" and HIT_PRICE "dip to $K" (lte) invert.
 */
function yesIsBearish(m: MarketView): boolean {
  return (
    (m.marketType === 'UP_DOWN' && m.structure.kind === 'UP_DOWN' && m.structure.direction === 'down') ||
    (m.marketType === 'HIT_PRICE' && m.structure.kind === 'HIT_PRICE' && m.structure.comparator === 'lte')
  );
}

function signalFor(gap: number): SmartMoneySignal {
  return gap >= GAP_THRESHOLD
    ? 'SMART_BULLISH_DIVERGENCE'
    : gap <= -GAP_THRESHOLD
      ? 'SMART_BEARISH_DIVERGENCE'
      : 'ALIGNED';
}

function emptyResult(set: AssetMarketSet, proxy: 'holders' | 'depth'): SmartMoneyResult {
  return {
    asset: set.asset,
    horizon: set.horizon,
    retailSentiment: null,
    smartMoneySentiment: null,
    gap: null,
    signal: 'ALIGNED',
    smartMarketCount: 0,
    retailMarketCount: 0,
    confidence: 0,
    proxy,
  };
}

/**
 * Real-holder path. Returns null (so the caller falls back to depth) when fewer
 * than `MIN_HOLDER_MARKETS` directional markets carry smart-cohort capital.
 */
function computeSmartMoneyHolders(set: AssetMarketSet): SmartMoneyResult | null {
  // A cohort's bullish lean in a market = its capital's YES share, oriented to
  // bullish. Weight each market by that cohort's AUM in it.
  const smartPairs: Array<{ bull: number; w: number }> = [];
  const retailPairs: Array<{ bull: number; w: number }> = [];

  for (const m of set.markets) {
    const h = m.holders;
    if (!h) continue;
    if (bullishProbability(m) == null) continue; // only directional markets
    const flip = yesIsBearish(m);

    const smartTotal = h.smartYesAumUsd + h.smartNoAumUsd;
    if (smartTotal > 0) {
      const yesShare = h.smartYesAumUsd / smartTotal;
      smartPairs.push({ bull: flip ? 1 - yesShare : yesShare, w: smartTotal });
    }
    const retailTotal = h.retailYesAumUsd + h.retailNoAumUsd;
    if (retailTotal > 0) {
      const yesShare = h.retailYesAumUsd / retailTotal;
      retailPairs.push({ bull: flip ? 1 - yesShare : yesShare, w: retailTotal });
    }
  }

  if (smartPairs.length < MIN_HOLDER_MARKETS) return null;

  const smartMoneySentiment = weightedMean(
    smartPairs.map((x) => x.bull),
    smartPairs.map((x) => x.w),
  );
  const retailSentiment = retailPairs.length
    ? weightedMean(
        retailPairs.map((x) => x.bull),
        retailPairs.map((x) => x.w),
      )
    : null;
  if (smartMoneySentiment == null) return null;

  const gap = retailSentiment == null ? null : smartMoneySentiment - retailSentiment;
  const smartAum = smartPairs.reduce((a, x) => a + x.w, 0);
  const capitalScore = clamp(Math.log10(smartAum + 1) / 7, 0, 1);
  const magnitudeScore = gap == null ? 0 : clamp(Math.abs(gap) / 0.4, 0, 1);
  const confidence = round3(clamp(0.6 * capitalScore + 0.4 * magnitudeScore, 0, 1));

  return {
    asset: set.asset,
    horizon: set.horizon,
    retailSentiment: retailSentiment == null ? null : round3(retailSentiment),
    smartMoneySentiment: round3(smartMoneySentiment),
    gap: gap == null ? null : round3(gap),
    signal: gap == null ? 'ALIGNED' : signalFor(gap),
    smartMarketCount: smartPairs.length,
    retailMarketCount: retailPairs.length,
    confidence,
    proxy: 'holders',
  };
}

function cohortSentiment(markets: Array<{ m: MarketView; bull: number }>): number | null {
  if (markets.length === 0) return null;
  return weightedMean(
    markets.map((x) => x.bull),
    markets.map((x) => Math.max(1, depth(x.m))),
  );
}

/** Depth-proxy fallback: top tercile of markets by depth ≈ smart money. */
function computeSmartMoneyDepth(set: AssetMarketSet): SmartMoneyResult {
  const directional = set.markets
    .map((m) => ({ m, bull: bullishProbability(m) }))
    .filter((x): x is { m: MarketView; bull: number } => x.bull != null);

  const empty = emptyResult(set, 'depth');
  // Need enough markets to form two meaningful cohorts.
  if (directional.length < 4) return empty;

  // Split by the 67th percentile of depth: top tercile = smart money.
  const sorted = [...directional].sort((a, b) => depth(b.m) - depth(a.m));
  const cut = Math.max(1, Math.floor(sorted.length / 3));
  const smart = sorted.slice(0, cut);
  const retail = sorted.slice(cut);

  const smartMoneySentiment = cohortSentiment(smart);
  const retailSentiment = cohortSentiment(retail);
  if (smartMoneySentiment == null || retailSentiment == null) return empty;

  const gap = smartMoneySentiment - retailSentiment;

  // Confidence scales with cohort depth (log-scaled) and gap magnitude.
  const smartDepth = smart.reduce((a, x) => a + depth(x.m), 0);
  const depthScore = clamp(Math.log10(smartDepth + 1) / 7, 0, 1);
  const magnitudeScore = clamp(Math.abs(gap) / 0.4, 0, 1);
  const confidence = round3(clamp(0.6 * depthScore + 0.4 * magnitudeScore, 0, 1));

  return {
    asset: set.asset,
    horizon: set.horizon,
    retailSentiment: round3(retailSentiment),
    smartMoneySentiment: round3(smartMoneySentiment),
    gap: round3(gap),
    signal: signalFor(gap),
    smartMarketCount: smart.length,
    retailMarketCount: retail.length,
    confidence,
    proxy: 'depth',
  };
}

/**
 * Smart-money vs retail. Prefers real holder capital; falls back to the depth
 * heuristic when holder coverage is insufficient.
 */
export function computeSmartMoney(set: AssetMarketSet): SmartMoneyResult {
  return computeSmartMoneyHolders(set) ?? computeSmartMoneyDepth(set);
}

// ─── Directional verdict + per-timeframe breakdown ─────────────────────────────

export type SmartLean = 'BEARISH' | 'LEAN_BEARISH' | 'NEUTRAL' | 'LEAN_BULLISH' | 'BULLISH';

/**
 * Turn a 0..1 bullish-lean into a plain directional label (0.5 = neutral). Lets
 * the UI say "smart money is bearish on BTC" instead of showing a bare 0.47.
 */
export function leanLabel(sentiment: number | null): SmartLean | null {
  if (sentiment == null) return null;
  if (sentiment <= 0.4) return 'BEARISH';
  if (sentiment < 0.45) return 'LEAN_BEARISH';
  if (sentiment <= 0.55) return 'NEUTRAL';
  if (sentiment < 0.6) return 'LEAN_BULLISH';
  return 'BULLISH';
}

export interface SmartMoneyTimeframe {
  timeframe: Timeframe;
  label: string; // human ("Daily")
  smartMoneySentiment: number | null; // 0..1
  retailSentiment: number | null;
  gap: number | null;
  lean: SmartLean | null; // directional verdict of the smart cohort
  signal: SmartMoneySignal; // smart-vs-retail divergence within the bucket
  marketCount: number; // markets carrying a smart cohort in the bucket
  proxy: 'holders' | 'depth';
}

/**
 * Smart-money lean per expiry bucket — answers "which way is informed money
 * leaning on this asset now vs later?". Each bucket reuses `computeSmartMoney`
 * (so it independently prefers real holders, falls back to depth) over just the
 * markets expiring in that window. Buckets with too little data report nulls.
 */
export function computeSmartMoneyTimeframes(
  set: AssetMarketSet,
  now = Date.now(),
): SmartMoneyTimeframe[] {
  return TIMEFRAME_BUCKETS.map((tf) => {
    const markets = marketsInTimeframe(set.markets, tf, now);
    const r = computeSmartMoney({ ...set, markets });
    return {
      timeframe: tf.key,
      label: tf.label,
      smartMoneySentiment: r.smartMoneySentiment,
      retailSentiment: r.retailSentiment,
      gap: r.gap,
      lean: leanLabel(r.smartMoneySentiment),
      signal: r.signal,
      marketCount: r.smartMarketCount,
      proxy: r.proxy,
    };
  });
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}

/** A historical smart-money reading (epoch ms + deep-cohort sentiment + gap). */
export interface SmartMoneyPoint {
  t: number;
  smart: number; // deep-cohort sentiment 0..1
  gap: number; // smart − retail
}

export interface SmartMoneyMomentum {
  momentum: number | null; // Δ deep-cohort sentiment over ~24h
  accumulation: boolean; // smart money rising AND leading retail bullish
}

const ACCUMULATION_MIN = 0.02; // minimum 24h rise in deep-cohort sentiment

/**
 * Smart-money momentum + accumulation. Momentum is the change in deep-cohort
 * sentiment vs the nearest reading ~24h ago. Accumulation flags the bullish
 * combination: deep markets growing more bullish *and* already ahead of retail
 * (positive gap) — the classic "informed money loading up" pattern. `history`
 * must be sorted ascending by `t`.
 */
export function computeSmartMoneyMomentum(
  smartNow: number,
  gapNow: number,
  tNow: number,
  history: SmartMoneyPoint[],
): SmartMoneyMomentum {
  const target = tNow - 24 * 3_600_000;
  let past: SmartMoneyPoint | null = null;
  for (const h of history) {
    if (h.t <= target) past = h;
    else break;
  }
  const momentum = past ? round3(smartNow - past.smart) : null;
  const accumulation = momentum != null && momentum > ACCUMULATION_MIN && gapNow > 0;
  return { momentum, accumulation };
}
