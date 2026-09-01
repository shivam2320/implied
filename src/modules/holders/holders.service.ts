import type { Market } from '@prisma/client';
import { NotFoundError } from '../../lib/errors.js';
import { findMarketById } from '../markets/markets.repository.js';
import type { MarketHolders } from '../../ingestion/holders.client.js';
import type { MarketHolderData } from '../../analytics/types.js';
import { config } from '../../config/index.js';

/**
 * Holders service.
 *
 * Read-only view over holder snapshots refreshed asynchronously by ingestion.
 * API traffic never calls the external holder service.
 *
 * We intentionally return the *raw* per-outcome numbers (AUM, holder counts,
 * whale/dolphin/shrimp composition) and let the frontend compute the derived
 * "lean" (which side has more capital) and per-outcome "share %". Keeping the
 * product math on the client keeps this endpoint a thin, cacheable data source.
 */

const TOP_HOLDERS = 10;
function n(v: number | null | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function toClassDto(c: { count: number; aumUsd: number; pct: number } | undefined) {
  if (!c) return null;
  return { count: c.count, aum_usd: c.aumUsd, pct: c.pct };
}

function toOutcomeDto(label: string, summary: MarketHolders['outcomes'][string]['summary']) {
  const comp = summary.composition ?? {};
  const largeAum = (comp.whales?.aumUsd ?? 0) + (comp.dolphins?.aumUsd ?? 0) + (comp.insiders?.aumUsd ?? 0);
  const smallAum = comp.shrimps?.aumUsd ?? 0;
  const aum = summary.aumUsd ?? 0;
  return {
    label,
    source: summary.source ?? null,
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
      large_wallets: { count: null, aum_usd: largeAum, pct: aum > 0 ? (largeAum / aum) * 100 : 0 },
      small_wallets: { count: null, aum_usd: smallAum, pct: aum > 0 ? (smallAum / aum) * 100 : 0 },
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

function captureWindow(raw: MarketHolders) {
  const values = Object.values(raw.outcomes)
    .map((outcome) => outcome.summary.capturedAt)
    .filter((value): value is string => typeof value === 'string' && Number.isFinite(Date.parse(value)))
    .map((value) => Date.parse(value));
  if (!values.length) return { oldest_at: null, newest_at: null };
  return { oldest_at: new Date(Math.min(...values)).toISOString(), newest_at: new Date(Math.max(...values)).toISOString() };
}

function toHoldersDto(marketId: string, raw: MarketHolders) {
  const outcomes = Object.entries(raw.outcomes).map(([label, o]) => toOutcomeDto(label, o.summary));
  const capture = captureWindow(raw);

  return {
    market: {
      id: marketId,
      condition_id: raw.market.conditionId ?? null,
      slug: raw.market.slug ?? null,
      question: raw.market.question ?? null,
      status: raw.market.status ?? null,
    },
    captured_at: capture.oldest_at,
    capture_window: capture,
    // Raw per-outcome capital + composition. Frontend derives lean + share %.
    outcomes,
  };
}

export interface HolderDtoOptions { nowMs?: number; maxAgeMs?: number }

export function holderFreshness(market: Market, stored: MarketHolderData, options: HolderDtoOptions = {}) {
  const nowMs = options.nowMs ?? Date.now();
  const maxAgeMs = options.maxAgeMs ?? config.holders.maxDataAgeMs;
  const capturedMs = market.holderDataCapturedAt?.getTime()
    ?? (Number.isFinite(stored.capturedAt) ? stored.capturedAt : null);
  const syncedMs = market.holderSyncedAt?.getTime() ?? null;
  let status: 'fresh' | 'stale' | 'invalid' = 'invalid';
  let reasonCode: string | null = 'source_capture_time_missing';
  if (capturedMs != null) {
    if (capturedMs > nowMs + 5 * 60_000) reasonCode = 'source_capture_time_in_future';
    else if (nowMs - capturedMs > maxAgeMs) { status = 'stale'; reasonCode = 'source_snapshot_too_old'; }
    else { status = 'fresh'; reasonCode = null; }
  }
  return {
    status,
    reason_code: reasonCode,
    captured_at: capturedMs == null ? null : new Date(capturedMs).toISOString(),
    synced_at: syncedMs == null ? null : new Date(syncedMs).toISOString(),
    age_seconds: capturedMs == null ? null : Math.max(0, (nowMs - capturedMs) / 1000),
    max_age_seconds: maxAgeMs / 1000,
    upstream_lag_seconds: capturedMs == null || syncedMs == null ? null : Math.max(0, (syncedMs - capturedMs) / 1000),
    sync_status: market.holderSyncStatus ?? (market.holderSyncedAt ? 'LEGACY_AVAILABLE' : 'NEVER_ATTEMPTED'),
    last_attempted_at: market.holderSyncAttemptedAt?.toISOString() ?? null,
    last_error_present: market.holderSyncError != null,
  };
}

function compactOutcome(label: 'yes' | 'no', aum: number, large: number, small: number, holders: number | null) {
  const pct = (value: number) => aum > 0 ? (value / aum) * 100 : 0;
  return {
    label,
    holders,
    shares: null,
    aum_usd: aum,
    avg_entry_price: null,
    weighted_avg_entry_price: null,
    total_pnl_usd: null,
    total_pnl_pct: null,
    inflow_24h_usd: null,
    composition: {
      large_wallets: { count: null, aum_usd: large, pct: pct(large) },
      small_wallets: { count: null, aum_usd: small, pct: pct(small) },
    },
    top_holders: [],
  };
}

/** Convert one already-synced Market row to the public holder DTO. */
export function persistedHoldersDto(market: Market, options: HolderDtoOptions = {}) {
  const stored = market.holderData as (MarketHolderData & { raw?: MarketHolders }) | null;
  if (!stored) return null;
  let freshness = holderFreshness(market, stored, options);
  if (stored.raw?.outcomes && stored.raw.market) {
    const returnedIds = [stored.raw.market.conditionId, stored.raw.market.id]
      .filter((value): value is string => typeof value === 'string')
      .map((value) => value.trim().toLowerCase());
    const identityMatched = returnedIds.includes(market.externalId.trim().toLowerCase())
      || stored.raw.market.slug?.trim().toLowerCase() === market.slug.trim().toLowerCase();
    if (!identityMatched) freshness = { ...freshness, status: 'invalid', reason_code: 'source_market_identity_mismatch' };
    return {
      ...toHoldersDto(market.id, stored.raw),
      source: 'persisted_worker_snapshot',
      source_identity: {
        matched: identityMatched,
        expected_condition_id: market.externalId,
        returned_condition_id: stored.raw.market.conditionId ?? stored.raw.market.id ?? null,
        expected_slug: market.slug,
        returned_slug: stored.raw.market.slug ?? null,
      },
      synced_at: market.holderSyncedAt?.toISOString() ?? null,
      freshness,
      recommendation: null,
    };
  }
  return {
    market: { id: market.id, condition_id: market.externalId, slug: market.slug, question: market.question ?? market.title, status: market.status },
    captured_at: Number.isFinite(stored.capturedAt) ? new Date(stored.capturedAt).toISOString() : null,
    outcomes: [
      compactOutcome('yes', stored.yesAumUsd, stored.smartYesAumUsd, stored.retailYesAumUsd, null),
      compactOutcome('no', stored.noAumUsd, stored.smartNoAumUsd, stored.retailNoAumUsd, null),
    ],
    source: 'persisted_worker_summary',
    synced_at: market.holderSyncedAt?.toISOString() ?? null,
    capture_window: {
      oldest_at: Number.isFinite(stored.capturedAt) ? new Date(stored.capturedAt).toISOString() : null,
      newest_at: Number.isFinite(stored.capturedAt) ? new Date(stored.capturedAt).toISOString() : null,
    },
    freshness,
    recommendation: null,
  };
}

/** Select a representative exact-settlement holder snapshot fail-closed:
 * fresh source data outranks liquidity, then newest capture wins. */
export function selectBestHolderSnapshot(markets: Market[], options: HolderDtoOptions = {}) {
  return markets
    .filter((market) => market.marketType === 'UP_DOWN' && market.holderData != null)
    .map((market) => ({ market, snapshot: persistedHoldersDto(market, options) }))
    .filter((candidate) => candidate.snapshot != null)
    .sort((a, b) => {
      const freshA = a.snapshot!.freshness.status === 'fresh' ? 1 : 0;
      const freshB = b.snapshot!.freshness.status === 'fresh' ? 1 : 0;
      if (freshA !== freshB) return freshB - freshA;
      const captureA = a.snapshot!.freshness.captured_at ? Date.parse(a.snapshot!.freshness.captured_at) : 0;
      const captureB = b.snapshot!.freshness.captured_at ? Date.parse(b.snapshot!.freshness.captured_at) : 0;
      return captureB - captureA || b.market.liquidityUsd - a.market.liquidityUsd;
    })[0]?.snapshot ?? null;
}

function unavailableHoldersDto(market: Market) {
  const attempted = market.holderSyncAttemptedAt?.toISOString() ?? market.holderSyncedAt?.toISOString() ?? null;
  const status = market.holderSyncStatus ?? 'NEVER_ATTEMPTED';
  const reason = status === 'EMPTY' ? 'upstream_market_not_tracked'
    : status === 'UNSUPPORTED_OUTCOMES' ? 'unsupported_or_incomplete_outcomes'
      : status === 'ERROR' ? 'last_sync_failed' : 'holder_snapshot_not_synced';
  return {
    market: { id: market.id, condition_id: market.externalId, slug: market.slug, question: market.question ?? market.title, status: market.status },
    captured_at: null,
    capture_window: { oldest_at: null, newest_at: null },
    outcomes: [],
    source: 'persisted_worker_state',
    synced_at: market.holderSyncedAt?.toISOString() ?? null,
    freshness: {
      status: 'unavailable', reason_code: reason, captured_at: null, synced_at: market.holderSyncedAt?.toISOString() ?? null,
      age_seconds: null, max_age_seconds: config.holders.maxDataAgeMs / 1000, upstream_lag_seconds: null,
      sync_status: status, last_attempted_at: attempted, last_error_present: market.holderSyncError != null,
    },
    recommendation: null,
  };
}

/**
 * Holder composition for a single market (by our id, slug, or externalId).
 * Data is populated by the ingestion worker and this method performs no network
 * I/O beyond the local database.
 */
export async function getMarketHolders(idOrSlug: string) {
  const market = await findMarketById(idOrSlug);
  if (!market) throw new NotFoundError('Market', idOrSlug);
  const snapshot = persistedHoldersDto(market);
  return snapshot ?? unavailableHoldersDto(market);
}
