import type { SentimentLabel } from '@prisma/client';
import type { AssetMarketSet, MarketView } from './types.js';
import type { SentimentResult, BreakoutResult } from '../types/domain.js';
import { clamp, ratePerHour, tanhScale, weightedMean } from './math.js';
import { TIMEFRAME_BUCKETS, marketsInTimeframe, type Timeframe } from './timeframes.js';

/**
 * Sentiment Engine
 * ────────────────
 * Converts directional prediction markets into a bounded bullish/bearish score
 * plus its first and second derivatives (momentum, acceleration) and a
 * conviction measure.
 *
 *   • Bias       — volume-weighted bullish probability across directional and
 *                  upside markets, recentered to [-1, 1].
 *   • Momentum   — volume-weighted OLS slope of each market's probability series
 *                  (per hour), sign-aligned to "bullish".
 *   • Acceleration — change in momentum between the older and newer half of the
 *                  window (second derivative proxy).
 *   • Conviction — blend of log-scaled volume and cross-market agreement.
 */

/** A market's contribution to "bullish probability" in [0,1], or null if N/A. */
export function bullishProbability(m: MarketView): number | null {
  switch (m.marketType) {
    case 'UP_DOWN':
      return m.structure.kind === 'UP_DOWN' && m.structure.direction === 'down'
        ? 1 - m.probability
        : m.probability;
    case 'HIT_PRICE': {
      if (m.structure.kind !== 'HIT_PRICE') return m.probability;
      // Directional reading of the YES probability:
      //   • gte ("reach $K", K usually > spot): reaching higher is bullish → p
      //   • lte ("dip to $K", K usually < spot): NOT dipping is bullish → 1 − p
      return m.structure.comparator === 'gte' ? m.probability : 1 - m.probability;
    }
    default:
      return null;
  }
}

// |strike − spot| / spot below this ⇒ at-the-money coin-flip, not directional.
const ATM_BAND = 0.01;

// Sentiment beyond ±this counts as a full-strength direction for the smart-money
// alignment check; near-neutral sentiment shouldn't be sharpened either way.
const SENT_DIRECTION_REF = 0.3;
// Max conviction swing (±) from smart-money alignment when it fully agrees/opposes.
const SMART_ALIGN_WEIGHT = 0.2;

export interface SentimentContext {
  /**
   * Smart-money bullish lean in [0,1] (0.5 = neutral), holder-backed only. When
   * provided, conviction gains a direction-aware alignment term: it's nudged up
   * when large/informed capital leans the SAME way as the score and down when it
   * leans the opposite (informed money fading the crowd ⇒ trust the read less).
   * Pass null when no real holder capital is available — conviction then uses the
   * original volume+agreement blend unchanged.
   */
  smartLean?: number | null;
}

/**
 * Conviction in [0,1]: how much to trust the sentiment read. Base = volume scale
 * × cross-market agreement. A holder-backed smart-money lean adjusts it up or down
 * by how well informed capital aligns with the score's direction.
 */
function convictionScore(
  volScale: number,
  agreement: number,
  score: number,
  smartLean: number | null,
): number {
  const base = 0.6 * volScale + 0.4 * agreement;
  if (smartLean == null) return clamp(base, 0, 1);
  const smartDir = clamp((smartLean - 0.5) * 2, -1, 1); // smart lean → [-1,1]
  const sentDir = clamp(score / SENT_DIRECTION_REF, -1, 1); // soft crowd direction
  const alignment = sentDir * smartDir; // [-1,1]: + when they agree, − when opposed
  return clamp(base + SMART_ALIGN_WEIGHT * alignment, 0, 1);
}

/**
 * Directional skew of the "above $X" / "dip to $X" threshold ladder, comparing
 * the odds of breaking UP vs DOWN at distance from spot. An "above $60k at 98c"
 * market (strike below spot) encodes downside — only a 2% chance of breaking
 * *below* $60k — so every threshold market contributes to one side by where its
 * strike sits relative to spot:
 *
 *   gte, strike > spot → break-up   odds = YES        (reach higher)
 *   gte, strike < spot → break-down odds = 1 − YES    (fall through a floor)
 *   lte, strike < spot → break-down odds = YES        (dip to)
 *
 * skew = (breakUp − breakDown) / (breakUp + breakDown) ∈ [-1, 1] — *normalized*,
 * so 0.5c-up vs 2c-down reads clearly bearish (−0.6) even though both are tiny.
 * Unlike a flat mean of "above $X" odds, this doesn't wash deep-ITM against
 * deep-OTM. Returns null unless both sides have markets (asymmetry undefined
 * otherwise). ATM strikes (±1% of spot) are excluded as non-directional.
 */
export function computeLadderSkew(set: AssetMarketSet): number | null {
  const spot = set.spot;
  if (spot == null || spot <= 0) return null;

  let upW = 0;
  let upSum = 0;
  let downW = 0;
  let downSum = 0;
  for (const m of set.markets) {
    if (m.marketType !== 'HIT_PRICE' || m.structure.kind !== 'HIT_PRICE') continue;
    const { strike, comparator } = m.structure;
    if (Math.abs(strike - spot) / spot < ATM_BAND) continue; // skip ATM
    const w = Math.max(1, m.volumeUsd);
    const aboveSpot = strike > spot;

    if (comparator === 'gte') {
      if (aboveSpot) {
        upSum += m.probability * w; // P(break up)
        upW += w;
      } else {
        downSum += (1 - m.probability) * w; // P(break down) = 1 − YES
        downW += w;
      }
    } else if (!aboveSpot) {
      downSum += m.probability * w; // "dip to $K" below spot
      downW += w;
    }
    // lte above spot ("won't fall to a level above spot") is nonsensical → ignored
  }

  if (upW === 0 || downW === 0) return null; // need both sides for asymmetry
  const breakUp = upSum / upW;
  const breakDown = downSum / downW;
  const total = breakUp + breakDown;
  if (total < 0.01) return null; // no break odds either way ⇒ no signal
  return Math.round(clamp((breakUp - breakDown) / total, -1, 1) * 1000) / 1000;
}

export function computeSentiment(set: AssetMarketSet, ctx?: SentimentContext): SentimentResult {
  const contributing = set.markets
    .map((m) => ({ m, bull: bullishProbability(m) }))
    .filter((x): x is { m: MarketView; bull: number } => x.bull != null);

  if (contributing.length === 0) {
    return {
      asset: set.asset,
      score: 0,
      label: 'NEUTRAL',
      momentum: 0,
      acceleration: 0,
      conviction: 0,
    };
  }

  const weights = contributing.map((c) => Math.max(1, c.m.volumeUsd));
  const bullProbs = contributing.map((c) => c.bull);
  const meanBull = weightedMean(bullProbs, weights) ?? 0.5;

  // Static directional bias in [-1, 1]. UP_DOWN markets read directly; the
  // "above $X" / "dip to $X" ladder contributes via its matched-distance skew
  // (break-up vs break-down odds at equal distance from spot) — which, unlike a
  // flat mean of the ladder odds, doesn't wash deep-ITM against deep-OTM. When
  // both are present we average them; we fall back to the flat mean only when
  // neither directional read is available (e.g. a one-sided ladder).
  const updown = contributing.filter((c) => c.m.marketType === 'UP_DOWN');
  const updownBias =
    updown.length > 0
      ? ((weightedMean(
          updown.map((c) => c.bull),
          updown.map((c) => Math.max(1, c.m.volumeUsd)),
        ) ?? 0.5) -
          0.5) *
        2
      : null;
  const ladderSkew = computeLadderSkew(set);
  const biasParts = [updownBias, ladderSkew].filter((b): b is number => b != null);
  const bias = biasParts.length
    ? biasParts.reduce((a, b) => a + b, 0) / biasParts.length
    : (meanBull - 0.5) * 2; // fallback: flat mean

  // Momentum: volume-weighted slope of each market's bullish-prob series.
  const slopes: number[] = [];
  const accelParts: number[] = [];
  for (const c of contributing) {
    const s = c.m.series;
    if (s.length < 3) {
      slopes.push(0);
      accelParts.push(0);
      continue;
    }
    // Re-orient the series to "bullish probability" for down-markets.
    const flip = c.m.marketType === 'UP_DOWN' && c.m.structure.kind === 'UP_DOWN' && c.m.structure.direction === 'down';
    const oriented = s.map((pt) => ({ t: pt.t, p: flip ? 1 - pt.p : pt.p }));
    const slope = ratePerHour(oriented);
    slopes.push(slope);

    const mid = Math.floor(oriented.length / 2);
    const slopeOld = ratePerHour(oriented.slice(0, mid + 1));
    const slopeNew = ratePerHour(oriented.slice(mid));
    accelParts.push(slopeNew - slopeOld);
  }

  const momentum = weightedMean(slopes, weights) ?? 0;
  const acceleration = weightedMean(accelParts, weights) ?? 0;

  // Score blends static bias with momentum (momentum scaled up since slopes are small).
  const score = clamp(tanhScale(0.7 * bias + 12 * momentum), -1, 1);

  // Conviction: volume scale × agreement (inverse dispersion of bullish probs),
  // then adjusted by smart-money alignment with the score when holder-backed.
  const totalVol = weights.reduce((a, b) => a + b, 0);
  const volScale = clamp(Math.log10(totalVol + 1) / 7, 0, 1); // ~10M volume ⇒ ~1
  const spread =
    bullProbs.reduce((acc, p) => acc + Math.abs(p - meanBull), 0) / bullProbs.length;
  const agreement = clamp(1 - spread / 0.5, 0, 1);
  const conviction = convictionScore(volScale, agreement, score, ctx?.smartLean ?? null);

  return {
    asset: set.asset,
    score: Math.round(score * 1000) / 1000,
    label: labelFor(score),
    momentum: Math.round(momentum * 1e6) / 1e6,
    acceleration: Math.round(acceleration * 1e6) / 1e6,
    conviction: Math.round(conviction * 1000) / 1000,
  };
}

function labelFor(score: number): SentimentLabel {
  if (score <= -0.5) return 'STRONGLY_BEARISH';
  if (score <= -0.15) return 'BEARISH';
  if (score < 0.15) return 'NEUTRAL';
  if (score < 0.5) return 'BULLISH';
  return 'STRONGLY_BULLISH';
}

// ─── Per-timeframe sentiment ───────────────────────────────────────────────────

export interface SentimentTimeframe {
  timeframe: Timeframe;
  label: string; // human ("Daily")
  score: number | null; // -1..1
  sentimentLabel: SentimentLabel | null; // STRONGLY_BEARISH … STRONGLY_BULLISH
  momentum: number | null;
  conviction: number | null;
  marketCount: number; // directional markets in the bucket
}

// A timeframe needs at least this many directional markets to report sentiment
// (a single market is too noisy to label).
const MIN_TF_SENTIMENT_MARKETS = 2;

/**
 * Sentiment per expiry bucket — "how bullish/bearish is the crowd on this asset
 * now vs later?". Reuses `computeSentiment` over the markets expiring in each
 * window. Buckets below the minimum market count report nulls (insufficient).
 */
export function computeSentimentTimeframes(
  set: AssetMarketSet,
  now = Date.now(),
): SentimentTimeframe[] {
  return TIMEFRAME_BUCKETS.map((tf) => {
    const markets = marketsInTimeframe(set.markets, tf, now);
    const directional = markets.filter((m) => bullishProbability(m) != null);
    if (directional.length < MIN_TF_SENTIMENT_MARKETS) {
      return {
        timeframe: tf.key,
        label: tf.label,
        score: null,
        sentimentLabel: null,
        momentum: null,
        conviction: null,
        marketCount: directional.length,
      };
    }
    const s = computeSentiment({ ...set, markets });
    return {
      timeframe: tf.key,
      label: tf.label,
      score: s.score,
      sentimentLabel: s.label,
      momentum: s.momentum,
      conviction: s.conviction,
      marketCount: directional.length,
    };
  });
}

/** A historical sentiment-score reading (epoch ms + score in [-1,1]). */
export interface SentimentPoint {
  t: number;
  score: number;
}

export interface SentimentWindows {
  change1h: number | null;
  change4h: number | null;
  change24h: number | null;
  /** 0..1 — how strong & directionally consistent the recent drift is. */
  trendStrength: number;
}

/**
 * Discrete sentiment deltas over fixed lookbacks (the trader-facing view of
 * "what changed"). For each window we take the score now minus the nearest
 * reading at-or-before (now − window); a window with no prior data yields null.
 * Trend strength rewards drift that is both sizable and sign-consistent across
 * the windows. `history` must be sorted ascending by `t`.
 */
export function computeSentimentWindows(
  scoreNow: number,
  tNow: number,
  history: SentimentPoint[],
): SentimentWindows {
  const changeOver = (windowMs: number): number | null => {
    const target = tNow - windowMs;
    let past: SentimentPoint | null = null;
    for (const h of history) {
      if (h.t <= target) past = h; // ascending ⇒ last match is nearest-before
      else break;
    }
    return past ? Math.round((scoreNow - past.score) * 1000) / 1000 : null;
  };

  const change1h = changeOver(3_600_000);
  const change4h = changeOver(4 * 3_600_000);
  const change24h = changeOver(24 * 3_600_000);

  const changes = [change1h, change4h, change24h].filter((c): c is number => c != null);
  let trendStrength = 0;
  if (changes.length) {
    const signSum = changes.reduce((a, c) => a + Math.sign(c), 0);
    const consistency = Math.abs(signSum) / changes.length; // 1 ⇒ all same sign
    const avgMag = changes.reduce((a, c) => a + Math.abs(c), 0) / changes.length;
    trendStrength = clamp(consistency * clamp(avgMag / 0.5, 0, 1), 0, 1);
  }

  return { change1h, change4h, change24h, trendStrength: Math.round(trendStrength * 1000) / 1000 };
}

/**
 * Breakout probability: how likely the asset is to break a key upside level
 * soon. Driven by upside HIT_PRICE markets near/above spot, weighted by volume,
 * and boosted when those probabilities are themselves rising.
 */
export function computeBreakout(set: AssetMarketSet): BreakoutResult {
  const upsideHits = set.markets.filter(
    (m) =>
      m.marketType === 'HIT_PRICE' &&
      m.structure.kind === 'HIT_PRICE' &&
      m.structure.comparator === 'gte' &&
      (set.spot == null || m.structure.strike >= set.spot),
  );

  if (upsideHits.length === 0) {
    return { asset: set.asset, breakoutProbability: 0 };
  }

  const weights = upsideHits.map((m) => Math.max(1, m.volumeUsd));
  const base = weightedMean(
    upsideHits.map((m) => m.probability),
    weights,
  ) ?? 0;

  // Momentum boost: bounded contribution from how fast these odds are rising.
  const slopes = upsideHits.map((m) => (m.series.length < 3 ? 0 : ratePerHour(m.series)));
  const momentum = weightedMean(slopes, weights) ?? 0;
  const boosted = clamp(base + 0.2 * Math.tanh(Math.max(0, momentum) * 6), 0, 1);

  return { asset: set.asset, breakoutProbability: Math.round(boosted * 1000) / 1000 };
}
