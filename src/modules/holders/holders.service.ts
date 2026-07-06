import { NotFoundError } from '../../lib/errors.js';
import { cached } from '../../lib/cache.js';
import { cacheKey } from '../../lib/redis.js';
import { findMarketById } from '../markets/markets.repository.js';
import { fetchMarketHolders, type MarketHolders } from '../../ingestion/holders.client.js';

/**
 * Holders service.
 *
 * Live proxy over the holder-composition service: resolve our market → look up
 * its holder data by slug/conditionId → return per-outcome AUM + wallet
 * composition. Short-lived Redis cache keeps repeated dashboard hits cheap.
 *
 * We intentionally return the *raw* per-outcome numbers (AUM, holder counts,
 * whale/dolphin/shrimp composition) and let the frontend compute the derived
 * "lean" (which side has more capital) and per-outcome "share %". Keeping the
 * product math on the client keeps this endpoint a thin, cacheable data source.
 */

const TOP_HOLDERS = 10;
const CACHE_TTL_SECONDS = 60;

function n(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function toClassDto(c: { count: number; aumUsd: number; pct: number } | undefined) {
  if (!c) return null;
  return { count: c.count, aum_usd: c.aumUsd, pct: c.pct };
}

function toOutcomeDto(label: string, summary: MarketHolders['outcomes'][string]['summary']) {
  const comp = summary.composition ?? {};
  return {
    label,
    holders: n(summary.holders),
    shares: n(summary.shares),
    aum_usd: n(summary.aumUsd),
    avg_entry_price: n(summary.avgEntryPrice),
    weighted_avg_entry_price: n(summary.weightedAvgEntryPrice),
    total_pnl_usd: n(summary.totalPnlUsd),
    total_pnl_pct: n(summary.totalPnlPct),
    inflow_24h_usd: n(summary.inflow24hUsd),
    composition: {
      whales: toClassDto(comp.whales),
      dolphins: toClassDto(comp.dolphins),
      shrimps: toClassDto(comp.shrimps),
      insiders: toClassDto(comp.insiders),
      new_wallets: toClassDto(comp.newWallets),
    },
    top_holders: (summary.topHolders ?? []).slice(0, TOP_HOLDERS).map((h) => ({
      name: h.name ?? null,
      aum_usd: h.aumUsd,
      pnl_usd: n(h.pnlUsd),
      shares: n(h.shares),
      holder_class: h.holderClass ?? null,
      wallet_address: h.walletAddress ?? null,
      is_insider_candidate: h.isInsiderCandidate ?? false,
    })),
  };
}

function toHoldersDto(marketId: string, raw: MarketHolders) {
  const outcomes = Object.entries(raw.outcomes).map(([label, o]) => toOutcomeDto(label, o.summary));
  const capturedAt =
    Object.values(raw.outcomes)
      .map((o) => o.summary.capturedAt)
      .find((c): c is string => typeof c === 'string') ?? null;

  return {
    market: {
      id: marketId,
      condition_id: raw.market.conditionId ?? null,
      slug: raw.market.slug ?? null,
      question: raw.market.question ?? null,
      status: raw.market.status ?? null,
    },
    captured_at: capturedAt,
    // Raw per-outcome capital + composition. Frontend derives lean + share %.
    outcomes,
  };
}

/**
 * Holder composition for a single market (by our id, slug, or externalId).
 * 404s if the market is unknown to us, *or* if the holders service doesn't
 * track it (no holder data available for that market).
 */
export async function getMarketHolders(idOrSlug: string) {
  const market = await findMarketById(idOrSlug);
  if (!market) throw new NotFoundError('Market', idOrSlug);

  return cached(cacheKey.holders(market.id), CACHE_TTL_SECONDS, async () => {
    const raw = await fetchMarketHolders({ slug: market.slug, conditionId: market.externalId });
    if (!raw) throw new NotFoundError('Holder data', market.slug);
    return toHoldersDto(market.id, raw);
  });
}
