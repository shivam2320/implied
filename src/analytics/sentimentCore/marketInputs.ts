/**
 * Module 1 — Clean prices and per-market weights.
 *
 * Turns raw markets (metadata + order book) into `MarketConstraint`s the fit
 * consumes: extracts the book mid, applies staleness/spread/expiry exclusions,
 * classifies each market (UP_DOWN / ABOVE / RANGE / DIP / EXCLUDED), computes the
 * per-market weight, and de-duplicates negRisk-grouped listings.
 */
import { parseMoney } from '../../ingestion/categorizer.js';
import type { SentimentCoreConfig } from './config.js';
import { defaultSentimentCoreConfig } from './config.js';
import type { ConstraintKind, ExpiryBucket, MarketConstraint } from './types.js';
import type { BookSnapshot, RawMarket } from './sources.js';

const YEAR_MS = 365.25 * 24 * 3_600_000;
const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;

// A $-denominated money token, e.g. "$70,000", "$100k", "$2.5m".
const DOLLAR = '\\$\\s*([0-9][0-9,]*(?:\\.[0-9]+)?[kmb]?)(?![a-z0-9])';

// Markets that carry no usable terminal-price constraint.
const EXCLUDED_RE =
  /(market\s*cap|mcap|dominance|\bfdv\b|treasury|reserve|holdings?|\bfed\b|fomc|rate\s*(cut|hike)|interest rate|\bcpi\b|inflation|recession|\bgdp\b|\betf\b|\bsec\b|lawsuit|regulat|\bban\b|election|president|senate|congress)/i;

export interface BookQuote {
  mid: number;
  spread: number;
  ageHours: number;
  oneSidedOrEmpty: boolean;
}

/** Derive mid / spread / book-age from a snapshot. */
export function quoteFromBook(book: BookSnapshot, nowMs: number): BookQuote {
  const oneSidedOrEmpty =
    book.bestBid == null || book.bestAsk == null || book.bestBid <= 0 || book.bestAsk <= 0;
  const mid = oneSidedOrEmpty ? NaN : (book.bestBid! + book.bestAsk!) / 2;
  const spread = oneSidedOrEmpty ? NaN : book.bestAsk! - book.bestBid!;
  const ageHours = (nowMs - book.lastUpdateMs) / HOUR_MS;
  return { mid, spread, ageHours, oneSidedOrEmpty };
}

/**
 * Per-market weight: book depth (saturating), freshness decay, and a spread
 * penalty that reaches 0 at the configured spread cap. Exposed for direct testing.
 */
export function computeWeight(
  depth1cUsd: number,
  ageHours: number,
  spread: number,
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): number {
  const depthTerm = Math.min(1, Math.max(0, depth1cUsd) / cfg.inputs.depthRefUsd);
  const freshness = Math.exp(-Math.max(0, ageHours) / cfg.inputs.bookAgeHalflifeHours);
  const spreadTerm = Math.max(0, 1 - spread / cfg.inputs.spreadCap);
  return depthTerm * freshness * spreadTerm;
}

export function bucketForDays(days: number, cfg: SentimentCoreConfig): ExpiryBucket {
  const b = cfg.buckets;
  if (days < b.daily[1]) return 'daily';
  if (days < b.weekly[1]) return 'weekly';
  if (days < b.monthly[1]) return 'monthly';
  return 'longer';
}

interface StrikeExtraction {
  kind: ConstraintKind;
  strikes: number[];
  bullishSign: 1 | -1 | 0;
  /** How to derive pRaw (fit convention) from the book mid. */
  flipToUp: boolean; // UP_DOWN "down" quote → 1 − mid
}

/** Parse the first / all $-strikes out of a title. */
function dollarStrikes(text: string): number[] {
  const re = new RegExp(DOLLAR, 'ig');
  const out: number[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const v = parseMoney(m[1]!);
    if (v != null) out.push(v);
  }
  return out;
}

/**
 * Classify a market title into a constraint kind + strikes. Returns null for
 * EXCLUDED markets (events, non-price, or unparseable). `spot` disambiguates DIP
 * (a below-spot barrier) from ABOVE.
 */
export function classify(
  title: string,
  description: string | null | undefined,
  spot: number,
  tauHours: number,
  sessionOpenPrice: number | null | undefined,
  cfg: SentimentCoreConfig,
): StrikeExtraction | null {
  const text = `${title} ${description ?? ''}`;
  const lower = text.toLowerCase();

  if (EXCLUDED_RE.test(lower)) return null; // event / macro / non-price
  if (tauHours < cfg.inputs.intradayMinHours) return null; // intraday noise

  // RANGE: two $-bounds with range phrasing. Checked before ABOVE/DIP.
  const rangeMatch =
    lower.match(new RegExp(`between\\s+${DOLLAR}\\s+and\\s+${DOLLAR}`, 'i')) ??
    lower.match(new RegExp(`${DOLLAR}\\s*(?:to|-|–|and)\\s*${DOLLAR}`, 'i'));
  if (rangeMatch && /\b(between|range|price|trade)\b/.test(lower)) {
    const k1 = parseMoney(rangeMatch[1]!);
    const k2 = parseMoney(rangeMatch[2]!);
    if (k1 != null && k2 != null && k1 !== k2) {
      const lo = Math.min(k1, k2);
      const hi = Math.max(k1, k2);
      return { kind: 'RANGE', strikes: [lo, hi], bullishSign: 0, flipToUp: false };
    }
  }

  // UP_DOWN: directional, no strike — needs a session open price.
  const isUpDown = /(up or down|higher or lower)/.test(lower);
  const bareDirectional = /\b(up|down|higher|lower)\b/.test(lower) && !dollarStrikes(text).length;
  if (isUpDown || bareDirectional) {
    if (sessionOpenPrice == null || sessionOpenPrice <= 0) return null;
    const isDown = /\b(down|lower)\b/.test(lower) && !isUpDown;
    return { kind: 'UP_DOWN', strikes: [sessionOpenPrice], bullishSign: 1, flipToUp: isDown };
  }

  // DIP: a below-spot barrier ("dip/touch/fall/drop to $K", K < spot).
  const dipMatch = lower.match(
    new RegExp(`(?:dip|touch|fall|drop|sink|decline|reach)\\w*\\s+(?:to\\s+|of\\s+)?${DOLLAR}`, 'i'),
  );
  if (/\b(dip|touch|fall|drop|sink)\b/.test(lower) && dipMatch) {
    const k = parseMoney(dipMatch[1]!);
    if (k != null && k < spot) {
      return { kind: 'DIP', strikes: [k], bullishSign: -1, flipToUp: false };
    }
  }

  // ABOVE: "above/reach/hit/over/exceed $K".
  const aboveMatch = lower.match(
    new RegExp(`(?:above|reach|hit|over|exceed|surpass|cross|climb|rise|top)\\w*\\s+(?:to\\s+|of\\s+)?${DOLLAR}`, 'i'),
  );
  if (aboveMatch) {
    const k = parseMoney(aboveMatch[1]!);
    if (k != null) return { kind: 'ABOVE', strikes: [k], bullishSign: 1, flipToUp: false };
  }

  return null;
}

export interface BuildConstraintsInput {
  asset: string;
  spot: number;
  rawMarkets: RawMarket[];
  nowMs: number;
  cfg?: SentimentCoreConfig;
}

/**
 * Build the clean constraint set for one asset: classify, filter, weight, bucket,
 * and de-duplicate negRisk-grouped listings by (kind, strikes, expiry-hour).
 */
export function buildConstraints(input: BuildConstraintsInput): MarketConstraint[] {
  const cfg = input.cfg ?? defaultSentimentCoreConfig;
  const { spot, nowMs } = input;
  const out: MarketConstraint[] = [];

  for (const raw of input.rawMarkets) {
    const q = quoteFromBook(raw.book, nowMs);
    const tauMs = raw.expiryMs - nowMs;
    const tauHours = tauMs / HOUR_MS;

    // Staleness / quality exclusions.
    if (q.oneSidedOrEmpty) continue;
    if (q.ageHours >= cfg.inputs.maxBookAgeHours) continue;
    if (q.spread >= cfg.inputs.maxSpread) continue;
    if (tauMs / 60_000 < cfg.inputs.minTauMinutes) continue;

    const cls = classify(raw.title, raw.description, spot, tauHours, raw.sessionOpenPrice, cfg);
    if (!cls) continue;

    const pRaw = cls.flipToUp ? 1 - q.mid : q.mid;
    if (!(pRaw >= 0 && pRaw <= 1)) continue;

    const weight = computeWeight(raw.book.depthWithin1cUsd, q.ageHours, q.spread, cfg);
    if (weight <= 0) continue;

    const days = tauMs / DAY_MS;
    out.push({
      marketId: raw.marketId,
      kind: cls.kind,
      strikes: cls.strikes,
      pRaw,
      pDebiased: pRaw, // Module 3 overwrites this
      weight,
      tauYears: tauMs / YEAR_MS,
      tauHours,
      expiryBucket: bucketForDays(days, cfg),
      depthUsd: raw.book.depthWithin1cUsd,
      oiUsd: raw.book.oiUsd,
      bullishSign: cls.bullishSign,
    });
  }

  return dedupeNegRisk(out, nowMs);
}

/**
 * De-duplicate the same economic constraint listed across multiple (negRisk)
 * series: key by (kind, strikes, expiry-hour), keep the highest-weight instance.
 */
function dedupeNegRisk(constraints: MarketConstraint[], nowMs: number): MarketConstraint[] {
  const best = new Map<string, MarketConstraint>();
  for (const c of constraints) {
    const expiryHour = Math.round((nowMs + c.tauHours * HOUR_MS) / HOUR_MS);
    const key = `${c.kind}|${c.strikes.join(',')}|${expiryHour}`;
    const prev = best.get(key);
    if (!prev || c.weight > prev.weight) best.set(key, c);
  }
  return [...best.values()];
}
