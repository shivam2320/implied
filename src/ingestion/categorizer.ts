import type { MarketCategory, MarketType } from '@prisma/client';
import type { MarketStructure } from '../types/domain.js';

/**
 * Heuristic classification of raw market titles/questions into Implied's
 * taxonomy. This is intentionally rule-based and dependency-free so it runs in
 * the hot ingestion path with no model/network calls. The upstream source rarely
 * provides clean typing, so we parse the human-readable question.
 */

const ASSET_PATTERNS: Array<{ asset: string; re: RegExp }> = [
  { asset: 'BTC', re: /\b(btc|bitcoin)\b/i },
  { asset: 'ETH', re: /\b(eth|ether|ethereum)\b/i },
  { asset: 'SOL', re: /\b(sol|solana)\b/i },
  { asset: 'XRP', re: /\b(xrp|ripple)\b/i },
  { asset: 'DOGE', re: /\b(doge|dogecoin)\b/i },
];

export function detectAsset(text: string): string | null {
  for (const { asset, re } of ASSET_PATTERNS) {
    if (re.test(text)) return asset;
  }
  return null;
}

/** Parse "$100k", "100,000", "1.5m" style numbers into a float. */
export function parseMoney(token: string): number | null {
  const m = token.replace(/[$,\s]/g, '').match(/^([0-9]*\.?[0-9]+)([kmb])?$/i);
  if (!m) return null;
  let value = parseFloat(m[1]!);
  const suffix = m[2]?.toLowerCase();
  if (suffix === 'k') value *= 1_000;
  else if (suffix === 'm') value *= 1_000_000;
  else if (suffix === 'b') value *= 1_000_000_000;
  return value;
}

// Money token: optional $, digits/commas, optional decimal, optional ATTACHED
// k/m/b suffix. The suffix must NOT be space-separated — otherwise phrases like
// "$250,000 by December" capture the "b" in "by" and inflate the value ×1e9.
const MONEY = '\\$?\\s*([0-9][0-9,]*(?:\\.[0-9]+)?[kmb]?)(?![a-z0-9])';

// Like MONEY but the `$` is REQUIRED — used for price-range bounds so bare day
// numbers ("22-28") and years ("2026") can never be misread as prices.
const DOLLAR_MONEY = '\\$\\s*([0-9][0-9,]*(?:\\.[0-9]+)?[kmb]?)(?![a-z0-9])';

export interface Classification {
  category: MarketCategory;
  marketType: MarketType;
  asset: string | null;
  structure: MarketStructure;
}

/** Infer the exact measurement duration of an Up/Down contract. */
export function inferUpDownWindowMinutes(text: string): number {
  const lower = text.toLowerCase();
  const range = lower.match(
    /\b(\d{1,2})(?::(\d{2}))?\s*(am|pm)\s*[-–—]\s*(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i,
  );
  if (range) {
    const toMinutes = (hourRaw: string, minuteRaw: string | undefined, meridiem: string): number => {
      let hour = Number(hourRaw) % 12;
      if (meridiem.toLowerCase() === 'pm') hour += 12;
      return hour * 60 + Number(minuteRaw ?? 0);
    };
    const start = toMinutes(range[1]!, range[2], range[3]!);
    const end = toMinutes(range[4]!, range[5], range[6]!);
    const duration = (end - start + 24 * 60) % (24 * 60);
    if (duration > 0) return duration;
  }
  const explicit = lower.match(/\b(5|15|30|60)\s*(?:min|minute)s?\b/);
  if (explicit) return Number(explicit[1]);
  if (/\b(?:1\s*)?(?:hour|hourly)\b|next hour/.test(lower)) return 60;
  if (/\bweek|weekly\b/.test(lower)) return 7 * 24 * 60;
  return 24 * 60;
}

export function classifyMarket(title: string, question?: string | null): Classification {
  const text = `${title} ${question ?? ''}`.trim();
  const lower = text.toLowerCase();
  const titleLower = title.toLowerCase();
  // Asset ownership comes from the individual market question only. Shared
  // event descriptions can mention Bitcoin while describing sibling outcomes
  // such as Gold or the S&P 500, which must not be assigned to BTC.
  const asset = detectAsset(title);

  // ─── Event / macro / regulation / politics (no price structure) ───────────
  if (/\betf\b/.test(lower) && /(approv|launch|listed|spot)/.test(lower)) {
    return { category: 'ETF', marketType: 'EVENT', asset, structure: { kind: 'EVENT', event: 'etf' } };
  }
  if (/(fed|fomc|rate cut|rate hike|interest rate|cpi|inflation|recession|gdp)/.test(lower)) {
    return { category: 'MACRO', marketType: 'EVENT', asset, structure: { kind: 'EVENT', event: 'macro' } };
  }
  if (/(sec|lawsuit|regulat|ban|legal|congress|bill|sue)/.test(lower)) {
    return {
      category: 'REGULATION',
      marketType: 'EVENT',
      asset,
      structure: { kind: 'EVENT', event: 'regulation' },
    };
  }
  if (/(election|president|trump|biden|senate|governor|vote)/.test(lower)) {
    return {
      category: 'POLITICS',
      marketType: 'EVENT',
      asset,
      structure: { kind: 'EVENT', event: 'politics' },
    };
  }

  // Non-spot-price crypto markets that nonetheless mention a $ figure. These
  // must NOT feed the implied-price distribution (their "$" is a market cap, a
  // holdings balance, an FDV, etc., not a per-coin price). Treat as events.
  if (/(market\s*cap|mcap|dominance|\bfdv\b|holdings?|\bholds?\b|\bsells?\b|reserve|treasury|\betf\b\s*(flows?|inflows?|aum))/.test(lower)) {
    return { category: 'CRYPTO_PRICE', marketType: 'EVENT', asset, structure: { kind: 'EVENT', event: 'crypto-metric' } };
  }

  // ─── Price-structured crypto markets ──────────────────────────────────────

  // Up/Down: "up or down", "higher/lower", hourly/daily directional (no strike).
  if (asset && /(up or down|higher or lower|\bup\b|\bdown\b)/.test(lower)) {
    const direction: 'up' | 'down' = /\bdown\b/.test(lower) && !/up or down/.test(lower) ? 'down' : 'up';
    const windowMinutes = inferUpDownWindowMinutes(text);
    const windowHours = windowMinutes / 60;
    return {
      category: 'CRYPTO_PRICE',
      marketType: 'UP_DOWN',
      asset,
      structure: { kind: 'UP_DOWN', direction, windowHours, windowMinutes },
    };
  }

  // Threshold markets retain whether YES means the terminal price is beyond K
  // or the path touches K at any point. Touch and terminal odds are not binary
  // complements and must not share the same probability semantics.
  // Checked BEFORE range so a date range in the title (e.g. "June 22-28") can't
  // be mistaken for a price range — the explicit "$X" strike wins.
  if (asset) {
    // "Which level hits first?" is a competing-barrier contract, not a binary
    // probability of touching either one. Keep it out until it has a dedicated
    // joint first-passage model.
    const allDollarStrikes = [...lower.matchAll(new RegExp(DOLLAR_MONEY, 'gi'))];
    if (/\bfirst\b/.test(lower) && allDollarStrikes.length >= 2) {
      return { category: 'CRYPTO_PRICE', marketType: 'EVENT', asset, structure: { kind: 'EVENT', event: 'competing-barriers' } };
    }
    const upside = lower.match(
      new RegExp(
        `(?:hit|reach|above|over|exceed|surpass|cross|climb|rise|top|all[- ]time high)\\w*\\s+(?:to\\s+|of\\s+)?${MONEY}`,
        'i',
      ),
    );
    const downside = lower.match(
      new RegExp(`(?:dip|fall|drop|sink|crash|decline|below|under)\\w*\\s+(?:to\\s+|of\\s+)?${MONEY}`, 'i'),
    );

    const downStrike = downside ? parseMoney(downside[1]!) : null;
    const upStrike = upside ? parseMoney(upside[1]!) : null;
    // Contract semantics come from the question. Resolution rules often explain
    // a reach event with words such as "above", which must not reclassify it as
    // a terminal close constraint.
    const downBasis: 'terminal' | 'touch' = /\b(below|under)\b/.test(titleLower) ? 'terminal' : 'touch';
    const upBasis: 'terminal' | 'touch' = /\b(above|over)\b/.test(titleLower) ? 'terminal' : 'touch';

    if (downStrike != null) {
      return {
        category: 'CRYPTO_PRICE',
        marketType: 'HIT_PRICE',
        asset,
        structure: { kind: 'HIT_PRICE', strike: downStrike, comparator: 'lte', basis: downBasis },
      };
    }
    if (upStrike != null) {
      return {
        category: 'CRYPTO_PRICE',
        marketType: 'HIT_PRICE',
        asset,
        structure: { kind: 'HIT_PRICE', strike: upStrike, comparator: 'gte', basis: upBasis },
      };
    }
  }

  // Range: "between $X and $Y", "$X to $Y". Bounds MUST be $-denominated so date
  // ranges ("June 22-28") and years ("2026") are never parsed as prices.
  const rangeMatch =
    lower.match(new RegExp(`between\\s+${DOLLAR_MONEY}\\s+and\\s+${DOLLAR_MONEY}`, 'i')) ??
    lower.match(new RegExp(`${DOLLAR_MONEY}\\s*(?:to|-|–|and)\\s*${DOLLAR_MONEY}`, 'i'));
  if (asset && rangeMatch && /\b(price|trade|between|range)\b/.test(lower)) {
    const lo = parseMoney(rangeMatch[1]!);
    const hi = parseMoney(rangeMatch[2]!);
    if (lo != null || hi != null) {
      return {
        category: 'CRYPTO_PRICE',
        marketType: 'PRICE_RANGE',
        asset,
        structure: { kind: 'PRICE_RANGE', lower: lo, upper: hi },
      };
    }
  }

  return {
    category: asset ? 'CRYPTO_PRICE' : 'OTHER',
    marketType: 'UNKNOWN',
    asset,
    structure: { kind: 'UNKNOWN' },
  };
}
