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
  const largeAum = (comp.whales?.aumUsd ?? 0) + (comp.dolphins?.aumUsd ?? 0);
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
    smart_score: n(summary.smartScore),
    smart_score_coverage_pct: n(summary.smartScoreCoveragePct),
    scored_holders: n(summary.scoredHolders),
    inflow_24h_usd: n(summary.inflow24hUsd),
    composition: {
      whales: toClassDto(comp.whales),
      dolphins: toClassDto(comp.dolphins),
      shrimps: toClassDto(comp.shrimps),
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
      smart_score: n(h.smartScore),
      smart_score_sample_size: n(h.smartScoreSampleSize),
      smart_score_confidence: n(h.smartScoreConfidence),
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

function toHoldersDto(market: Market, raw: MarketHolders) {
  const outcomes = Object.entries(raw.outcomes).map(([label, o]) => toOutcomeDto(label, o.summary));
  const capture = captureWindow(raw);

  return {
    market: {
      id: market.id,
      condition_id: raw.market.conditionId ?? market.externalId,
      slug: raw.market.slug ?? market.slug,
      question: raw.market.question ?? market.question ?? market.title,
      status: raw.market.status ?? market.status,
      market_type: market.marketType,
      structure: market.structure,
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
    smart_score: null,
    smart_score_coverage_pct: null,
    scored_holders: null,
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
      ...toHoldersDto(market, stored.raw),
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
    // `markets` is already scoped to the dashboard's exact settlement. Holder
    // data is valid for any binary Polymarket market (not only short-lived
    // UP_DOWN markets); canonical distribution series are usually HIT_PRICE.
    .filter((market) => market.holderData != null)
    .map((market) => ({ market, snapshot: persistedHoldersDto(market, options) }))
    .filter((candidate) => candidate.snapshot != null)
    .sort((a, b) => {
      const freshA = a.snapshot!.freshness.status === 'fresh' ? 1 : 0;
      const freshB = b.snapshot!.freshness.status === 'fresh' ? 1 : 0;
      if (freshA !== freshB) return freshB - freshA;
      if (a.market.liquidityUsd !== b.market.liquidityUsd) return b.market.liquidityUsd - a.market.liquidityUsd;
      const captureA = a.snapshot!.freshness.captured_at ? Date.parse(a.snapshot!.freshness.captured_at) : 0;
      const captureB = b.snapshot!.freshness.captured_at ? Date.parse(b.snapshot!.freshness.captured_at) : 0;
      return captureB - captureA;
    })[0]?.snapshot ?? null;
}

/**
 * Combine the terminal threshold ladder for one exact settlement into a single
 * directional holder view. YES/NO is normalized through each contract's
 * comparator, so capital from different strikes is never presented as though
 * it belonged to one arbitrary contract.
 */
export function aggregateSettlementHolderSnapshots(markets: Market[], options: HolderDtoOptions = {}) {
  type CombinedRow = {
    wallet: string;
    name: string | null;
    aumUsd: number;
    pnlUsd: number;
    shares: number;
    smartScore: number | null;
    smartScoreSampleSize: number | null;
    smartScoreConfidence: number | null;
  };

  const terminalMarkets = markets.filter((market) => {
    const structure = market.structure as Record<string, unknown> | null;
    return market.marketType === 'HIT_PRICE' && structure?.basis === 'terminal';
  });
  const sides = { above: new Map<string, CombinedRow>(), below: new Map<string, CombinedRow>() };
  const captures: number[] = [];
  const syncs: number[] = [];
  let includedMarkets = 0;

  for (const market of terminalMarkets) {
    const stored = market.holderData as (MarketHolderData & { raw?: MarketHolders }) | null;
    if (!stored?.raw?.outcomes || holderFreshness(market, stored, options).status !== 'fresh') continue;
    const snapshot = persistedHoldersDto(market, options);
    if (!snapshot || ('source_identity' in snapshot && snapshot.source_identity.matched === false)) continue;
    const structure = market.structure as Record<string, unknown>;
    const yesSide: keyof typeof sides = structure.comparator === 'lte' ? 'below' : 'above';
    includedMarkets++;
    if (snapshot.captured_at) captures.push(Date.parse(snapshot.captured_at));
    if (snapshot.synced_at) syncs.push(Date.parse(snapshot.synced_at));

    for (const [label, outcome] of Object.entries(stored.raw.outcomes)) {
      const normalized = label.trim().toLowerCase();
      if (normalized !== 'yes' && normalized !== 'no') continue;
      const side: keyof typeof sides = normalized === 'yes' ? yesSide : yesSide === 'above' ? 'below' : 'above';
      for (const [index, holder] of (outcome.summary.topHolders ?? []).entries()) {
        const wallet = holder.walletAddress?.toLowerCase() ?? `${market.id}:${label}:${index}`;
        const existing = sides[side].get(wallet);
        const aumUsd = Math.max(0, holder.aumUsd);
        const pnlUsd = n(holder.pnlUsd) ?? 0;
        const shares = n(holder.shares) ?? 0;
        if (existing) {
          existing.aumUsd += aumUsd;
          existing.pnlUsd += pnlUsd;
          existing.shares += shares;
          if (existing.smartScore == null && holder.smartScore != null) {
            existing.smartScore = holder.smartScore;
            existing.smartScoreSampleSize = n(holder.smartScoreSampleSize);
            existing.smartScoreConfidence = n(holder.smartScoreConfidence);
          }
        } else {
          sides[side].set(wallet, {
            wallet,
            name: holder.name ?? holder.pseudonym ?? null,
            aumUsd,
            pnlUsd,
            shares,
            smartScore: n(holder.smartScore),
            smartScoreSampleSize: n(holder.smartScoreSampleSize),
            smartScoreConfidence: n(holder.smartScoreConfidence),
          });
        }
      }
    }
  }

  if (includedMarkets === 0 || captures.length === 0) return null;
  const walletTotals = new Map<string, number>();
  for (const rows of Object.values(sides)) {
    for (const row of rows.values()) walletTotals.set(row.wallet, (walletTotals.get(row.wallet) ?? 0) + row.aumUsd);
  }
  const walletClass = (wallet: string) => {
    const total = walletTotals.get(wallet) ?? 0;
    return total > 100_000 ? 'whale' : total >= 10_000 ? 'dolphin' : 'shrimp';
  };
  const outcomeDto = (label: 'above' | 'below') => {
    const rows = [...sides[label].values()];
    const aumUsd = rows.reduce((sum, row) => sum + row.aumUsd, 0);
    const cohort = (classification: 'whale' | 'dolphin' | 'shrimp') => {
      const members = rows.filter((row) => walletClass(row.wallet) === classification);
      const cohortAum = members.reduce((sum, row) => sum + row.aumUsd, 0);
      return { count: members.length, aum_usd: cohortAum, pct: aumUsd > 0 ? cohortAum / aumUsd * 100 : 0 };
    };
    const scored = rows.filter((row) => row.smartScore != null && row.aumUsd > 0);
    const scoredAum = scored.reduce((sum, row) => sum + row.aumUsd, 0);
    return {
      label,
      source: 'polymarket_data_api_v2_settlement_aggregate',
      holders: rows.length,
      shares: rows.reduce((sum, row) => sum + row.shares, 0),
      aum_usd: aumUsd,
      avg_entry_price: null,
      weighted_avg_entry_price: null,
      total_pnl_usd: rows.reduce((sum, row) => sum + row.pnlUsd, 0),
      total_pnl_pct: null,
      smart_score: scoredAum > 0 ? scored.reduce((sum, row) => sum + row.smartScore! * row.aumUsd, 0) / scoredAum : null,
      smart_score_coverage_pct: aumUsd > 0 ? scoredAum / aumUsd * 100 : null,
      scored_holders: scored.length,
      inflow_24h_usd: null,
      composition: {
        whales: cohort('whale'), dolphins: cohort('dolphin'), shrimps: cohort('shrimp'), new_wallets: null,
        large_wallets: null, small_wallets: null,
      },
      top_holders: rows.sort((a, b) => b.aumUsd - a.aumUsd).slice(0, TOP_HOLDERS).map((row) => ({
        name: row.name,
        aum_usd: row.aumUsd,
        pnl_usd: row.pnlUsd,
        shares: row.shares,
        holder_class: walletClass(row.wallet),
        wallet_address: row.wallet.startsWith('0x') ? row.wallet : null,
        smart_score: row.smartScore,
        smart_score_sample_size: row.smartScoreSampleSize,
        smart_score_confidence: row.smartScoreConfidence,
      })),
    };
  };
  const capturedAt = Math.min(...captures);
  const syncedAt = syncs.length ? Math.max(...syncs) : null;
  const nowMs = options.nowMs ?? Date.now();
  const maxAgeMs = options.maxAgeMs ?? config.holders.maxDataAgeMs;
  const first = terminalMarkets[0]!;
  return {
    market: {
      id: `settlement:${first.asset ?? 'unknown'}:${first.expiresAt?.getTime() ?? 'unknown'}`,
      condition_id: null,
      slug: null,
      question: `Combined holder positions across ${includedMarkets} terminal threshold markets`,
      status: 'OPEN',
      market_type: 'SETTLEMENT_BUNDLE',
      structure: { kind: 'SETTLEMENT_BUNDLE', basis: 'terminal', market_count: includedMarkets },
    },
    captured_at: new Date(capturedAt).toISOString(),
    capture_window: { oldest_at: new Date(capturedAt).toISOString(), newest_at: new Date(Math.max(...captures)).toISOString() },
    outcomes: [outcomeDto('above'), outcomeDto('below')],
    source: 'persisted_worker_settlement_bundle',
    synced_at: syncedAt == null ? null : new Date(syncedAt).toISOString(),
    freshness: {
      status: 'fresh' as const,
      reason_code: null,
      captured_at: new Date(capturedAt).toISOString(),
      synced_at: syncedAt == null ? null : new Date(syncedAt).toISOString(),
      age_seconds: Math.max(0, (nowMs - capturedAt) / 1000),
      max_age_seconds: maxAgeMs / 1000,
      upstream_lag_seconds: syncedAt == null ? null : Math.max(0, (syncedAt - capturedAt) / 1000),
      sync_status: 'AVAILABLE',
      last_attempted_at: syncedAt == null ? null : new Date(syncedAt).toISOString(),
      last_error_present: false,
    },
    coverage: { included_markets: includedMarkets, eligible_markets: terminalMarkets.length },
    recommendation: null,
  };
}

function unavailableHoldersDto(market: Market) {
  const attempted = market.holderSyncAttemptedAt?.toISOString() ?? market.holderSyncedAt?.toISOString() ?? null;
  const status = market.holderSyncStatus ?? 'NEVER_ATTEMPTED';
  const reason = status === 'EMPTY' ? 'upstream_market_not_tracked'
    : status === 'UNSUPPORTED_OUTCOMES' ? 'unsupported_or_incomplete_outcomes'
      : status === 'ERROR' ? 'last_sync_failed' : 'holder_snapshot_not_synced';
  return {
    market: { id: market.id, condition_id: market.externalId, slug: market.slug, question: market.question ?? market.title, status: market.status, market_type: market.marketType, structure: market.structure },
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
