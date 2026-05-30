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

const MONEY = '\\$?\\s*([0-9][0-9,]*\\.?[0-9]*\\s*[kmb]?)';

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

  // ─── Price-structured crypto markets ──────────────────────────────────────
  // Range: "between X and Y", "X to Y", "X-Y"
  const rangeMatch =
    lower.match(new RegExp(`between\\s+${MONEY}\\s+and\\s+${MONEY}`, 'i')) ??
    lower.match(new RegExp(`${MONEY}\\s*(?:to|-|–|and)\\s*${MONEY}`, 'i'));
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

  // Up/Down: "up or down", "higher/lower", hourly/daily directional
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

  // Hit price: "hits X", "reaches X", "above/below X", "X by <date>"
  const hitMatch =
    lower.match(new RegExp(`(?:hit|reach|above|below|over|under|cross)\\w*\\s+${MONEY}`, 'i')) ??
    lower.match(new RegExp(`${MONEY}\\s+by\\b`, 'i'));
  if (asset && hitMatch) {
    const strike = parseMoney(hitMatch[1]!);
    if (strike != null) {
      const comparator: 'gte' | 'lte' = /(below|under|less than|<)/.test(lower) ? 'lte' : 'gte';
      return {
        category: 'CRYPTO_PRICE',
        marketType: 'HIT_PRICE',
        asset,
        structure: { kind: 'HIT_PRICE', strike, comparator },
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
