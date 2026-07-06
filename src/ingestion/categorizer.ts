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

export function classifyMarket(title: string, question?: string | null): Classification {
  const text = `${title} ${question ?? ''}`.trim();
  const lower = text.toLowerCase();
  const asset = detectAsset(text);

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
    const windowHours = /hour|hourly|next hour/.test(lower)
      ? 1
      : /week|weekly/.test(lower)
        ? 168
        : 24;
    return {
      category: 'CRYPTO_PRICE',
      marketType: 'UP_DOWN',
      asset,
      structure: { kind: 'UP_DOWN', direction, windowHours },
    };
  }

  // Hit / threshold markets. Polymarket crypto markets are overwhelmingly of
  // this shape, in two directions:
  //   • upside   — "hit/reach/above $X"      ⇒ P(price ≥ strike)  (gte)
  //   • downside — "dip/fall/drop to $X"      ⇒ P(price ≤ strike)  (lte)
  // Checked BEFORE range so a date range in the title (e.g. "June 22-28") can't
  // be mistaken for a price range — the explicit "$X" strike wins.
  if (asset) {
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

    if (downStrike != null) {
      return {
        category: 'CRYPTO_PRICE',
        marketType: 'HIT_PRICE',
        asset,
        structure: { kind: 'HIT_PRICE', strike: downStrike, comparator: 'lte' },
      };
    }
    if (upStrike != null) {
      return {
        category: 'CRYPTO_PRICE',
        marketType: 'HIT_PRICE',
        asset,
        structure: { kind: 'HIT_PRICE', strike: upStrike, comparator: 'gte' },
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
