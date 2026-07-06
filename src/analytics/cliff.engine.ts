import type { AssetMarketSet } from './types.js';
import { survivalCurve, inBand } from './expectedPrice.engine.js';
import { clamp } from './math.js';

/**
 * Distribution Cliff Detection
 * ────────────────────────────
 * Finds the price levels where the crowd packs a lot of probability mass into a
 * narrow band — visible as a steep drop in the survival curve S(x)=P(price ≥ x)
 * between two adjacent strikes. These "cliffs" are the prediction-market analog
 * of support/resistance:
 *
 *   strikes:  100k → 80%,  105k → 72%,  110k → 18%
 *   ΔS(105k→110k) = 72 − 18 = 54   ⇒  RESISTANCE @ 110k, magnitude 54
 *
 * A cliff above spot is RESISTANCE (the crowd doubts price clears it); below spot
 * it is SUPPORT (the crowd doubts price falls through it).
 *
 * Pure & deterministic given the AssetMarketSet.
 */

export type CliffType = 'RESISTANCE' | 'SUPPORT';

export interface Cliff {
  type: CliffType;
  strike: number; // upper strike of the steep pair
  fromStrike: number; // lower strike
  cliffMagnitude: number; // ΔP across the pair, in points (0..100)
  fromProbability: number; // S(fromStrike), 0..1
  toProbability: number; // S(strike), 0..1
  confidence: number; // 0..1, from the volume behind the pair
}

export interface CliffResult {
  asset: string;
  horizon: string;
  cliffs: Cliff[];
}

// Minimum ΔP (in points) for a gap to count as a cliff. Real crypto markets
// strike densely (every $5–10k), so survival drops per step are modest; 10pts
// surfaces meaningful walls without flagging noise.
const MIN_MAGNITUDE = 10;

export function computeCliffs(set: AssetMarketSet): CliffResult {
  const curve = survivalCurve(set); // sorted asc by strike, band-filtered
  const cliffs: Cliff[] = [];

  for (let i = 0; i < curve.length - 1; i++) {
    const lo = curve[i]!;
    const hi = curve[i + 1]!;
    const drop = lo.survival - hi.survival; // mass concentrated in (lo, hi]
    const magnitude = drop * 100;
    if (magnitude < MIN_MAGNITUDE) continue;

    const type: CliffType = set.spot != null && hi.strike < set.spot ? 'SUPPORT' : 'RESISTANCE';
    // Confidence from the (log-scaled) volume backing the two strikes.
    const vol = lo.volumeUsd + hi.volumeUsd;
    const confidence = round3(clamp(Math.log10(vol + 1) / 7, 0, 1));

    cliffs.push({
      type,
      strike: hi.strike,
      fromStrike: lo.strike,
      cliffMagnitude: round2(magnitude),
      fromProbability: round4(lo.survival),
      toProbability: round4(hi.survival),
      confidence,
    });
  }

  cliffs.sort((a, b) => b.cliffMagnitude - a.cliffMagnitude);
  return { asset: set.asset, horizon: set.horizon, cliffs };
}

/**
 * Near-Certain Support / Resistance
 * ─────────────────────────────────
 * A simpler, trader-aligned definition of support & resistance from the binary
 * "BTC above $X" ladders: a strike is a level when the market is *near-certain*
 * about it (odds ≥ 98.5c on one side).
 *
 *   • SUPPORT    — P(price ≥ strike) ≥ 0.985: the crowd is ~certain price holds
 *                  above this strike → a floor. Highest such strike is the key support.
 *   • RESISTANCE — P(price ≥ strike) ≤ 0.015 (i.e. P(below) ≥ 0.985): ~certain
 *                  price stays below → a ceiling. Lowest such strike is the key resistance.
 *
 * The band between key support and key resistance is the range the market is
 * effectively certain price stays within by expiry.
 */

// A level's conviction tier. A strike qualifies as a level once its certainty
// clears the `decent` threshold; the tier reflects how certain the market is.
export type LevelStrength = 'decent' | 'strong' | 'very_strong';

/** Per-timeframe certainty thresholds (0..1). `decent` is the inclusion floor. */
export interface LevelTiers {
  decent: number;
  strong: number;
  veryStrong: number;
}

export interface KeyLevel {
  price: number;
  aboveOdds: number; // P(price ≥ strike), 0..1
  certainty: number; // support → aboveOdds; resistance → 1 − aboveOdds
  strength: LevelStrength;
}

export interface LevelsResult {
  asset: string;
  support: KeyLevel[]; // highest floor first (key support leads)
  resistance: KeyLevel[]; // lowest ceiling first (key resistance leads)
}

function tierOf(certainty: number, t: LevelTiers): LevelStrength {
  return certainty >= t.veryStrong ? 'very_strong' : certainty >= t.strong ? 'strong' : 'decent';
}

/**
 * Collapse a sorted level list to one row per strength tier — keeping the first
 * (innermost, nearest-spot) strike of each. Certainty rises monotonically away
 * from spot, so once a tier is reached every deeper strike merely repeats it;
 * the strike where each tier *begins* is the informative level. Input must be
 * pre-sorted innermost-first (support: price desc, resistance: price asc), which
 * is exactly what {@link computeLevels} returns.
 */
export function collapseLevelsByTier(levels: KeyLevel[]): KeyLevel[] {
  const seen = new Set<LevelStrength>();
  const out: KeyLevel[] = [];
  for (const l of levels) {
    if (seen.has(l.strength)) continue;
    seen.add(l.strength);
    out.push(l);
  }
  return out;
}

export function computeLevels(set: AssetMarketSet, tiers: LevelTiers): LevelsResult {
  const curve = survivalCurve(set); // {strike, survival, volumeUsd}, asc, band-filtered
  const support: KeyLevel[] = [];
  const resistance: KeyLevel[] = [];
  for (const pt of curve) {
    // Support: market is ≥`decent` sure price stays ABOVE this strike.
    if (pt.survival >= tiers.decent) {
      support.push({
        price: pt.strike,
        aboveOdds: round4(pt.survival),
        certainty: round4(pt.survival),
        strength: tierOf(pt.survival, tiers),
      });
    } else if (1 - pt.survival >= tiers.decent) {
      // Resistance: market is ≥`decent` sure price stays BELOW this strike.
      const certainty = 1 - pt.survival;
      resistance.push({
        price: pt.strike,
        aboveOdds: round4(pt.survival),
        certainty: round4(certainty),
        strength: tierOf(certainty, tiers),
      });
    }
  }
  support.sort((a, b) => b.price - a.price); // highest qualifying strike = key support
  resistance.sort((a, b) => a.price - b.price); // lowest qualifying strike = key resistance
  return { asset: set.asset, support, resistance };
}

/**
 * Tiered Range Bands
 * ──────────────────
 * Polymarket runs day/hour "what price band?" events that partition the price
 * axis into adjacent buckets ("between $62k and $64k?"), each with its own YES
 * odds. The highest-odds bucket is the crowd's *modal* expectation; widening out
 * from it gives three nested bands of increasing certainty that price lands
 * inside:
 *
 *   bucket      YES   NO
 *   58–60k       1%   99c
 *   60–62k      29%   71c
 *   62–64k      71%   30c   ← modal
 *   64–66k       2%   98c
 *
 *   decent      62–64k   (core: the modal bucket; neighbours still ≥70c to be OUT)
 *   strong      60–64k   (widen through buckets that are <98c to be OUT — contested)
 *   very_strong 58–66k   (widen to the near-certain-out edges, ~99c NO)
 *
 * Each tier is the contiguous run of buckets around the mode whose NO odds stay
 * below the tier cutoff — a wider band = more certain price is inside, but less
 * precise. Reads PRICE_RANGE markets only (HIT_PRICE ladders drive support/
 * resistance). Confidence is deliberately omitted for now — it will later be
 * derived from trader-level data rather than raw bucket odds.
 *
 * Pure & deterministic given the AssetMarketSet.
 */
export type RangeStrength = 'decent' | 'strong' | 'very_strong';

export interface RangeBand {
  low: number;
  high: number;
}

export type RangeBands = Record<RangeStrength, RangeBand | null>;

// Per-tier NO-odds cutoff: a neighbouring bucket joins the band while its NO odds
// stay strictly below the cutoff (i.e. it isn't yet near-certain to be excluded).
// 0.70 keeps the contested core, 0.98 the still-live shoulders, 0.995 the last
// non-zero edges before the dead tails.
const RANGE_NO_CUTOFF: Record<RangeStrength, number> = {
  decent: 0.7,
  strong: 0.98,
  very_strong: 0.995,
};

export function computeRangeBands(set: AssetMarketSet): RangeBands {
  const buckets = set.markets
    .filter((m) => m.marketType === 'PRICE_RANGE' && m.structure.kind === 'PRICE_RANGE')
    .map((m) => {
      const s = m.structure as Extract<typeof m.structure, { kind: 'PRICE_RANGE' }>;
      return { low: s.lower, high: s.upper, yes: m.probability };
    })
    .filter((b): b is { low: number; high: number; yes: number } => b.low != null && b.high != null)
    .filter((b) => inBand((b.low + b.high) / 2, set.spot)) // drop mis-parsed far bands
    .sort((a, b) => a.low - b.low);

  const empty: RangeBands = { decent: null, strong: null, very_strong: null };
  if (buckets.length === 0) return empty;

  // Modal bucket: the crowd's single most likely band.
  let m = 0;
  for (let i = 1; i < buckets.length; i++) if (buckets[i]!.yes > buckets[m]!.yes) m = i;

  // Expand outward from the mode while the next bucket's NO odds stay below cutoff.
  const bandFor = (cutoff: number): RangeBand => {
    let lo = m;
    let hi = m;
    while (lo - 1 >= 0 && 1 - buckets[lo - 1]!.yes < cutoff) lo -= 1;
    while (hi + 1 < buckets.length && 1 - buckets[hi + 1]!.yes < cutoff) hi += 1;
    return { low: buckets[lo]!.low, high: buckets[hi]!.high };
  };

  return {
    decent: bandFor(RANGE_NO_CUTOFF.decent),
    strong: bandFor(RANGE_NO_CUTOFF.strong),
    very_strong: bandFor(RANGE_NO_CUTOFF.very_strong),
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
