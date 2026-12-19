import { z } from 'zod';
import { config } from '../config/index.js';
import { UpstreamError } from '../lib/errors.js';
import { fetchTopHolderScores, type WalletScore } from './walletScore.client.js';

/**
 * Polymarket holder client. Fetches the top 100 positions per outcome from the
 * public Data API and normalizes them for the existing holder pipeline.
 *
 * Size thresholds match legion-sdk/apps/polymarket-analytics:
 * whale > $100k, dolphin >= $10k, shrimp < $10k current AUM.
 */

const HOLDER_LIMIT = 100;
const WHALE_AUM_USD = 100_000;
const DOLPHIN_AUM_USD = 10_000;

const HolderClassSchema = z.object({ count: z.number(), aumUsd: z.number(), pct: z.number() });
const CompositionSchema = z.object({
  whales: HolderClassSchema,
  dolphins: HolderClassSchema,
  shrimps: HolderClassSchema,
  newWallets: HolderClassSchema,
}).partial();

const TopHolderSchema = z.object({
  name: z.string().nullable().optional(),
  aumUsd: z.number(),
  pnlUsd: z.number().nullable().optional(),
  shares: z.number().nullable().optional(),
  pseudonym: z.string().nullable().optional(),
  holderClass: z.string().nullable().optional(),
  walletAddress: z.string().nullable().optional(),
  smartScore: z.number().nullable().optional(),
  smartScoreSampleSize: z.number().int().nullable().optional(),
  smartScoreConfidence: z.number().nullable().optional(),
});

const OutcomeSummarySchema = z.object({
  capturedAt: z.string().nullable().optional(),
  source: z.string().nullable().optional(),
  holders: z.number().nullable().optional(),
  shares: z.number().nullable().optional(),
  aumUsd: z.number().nullable().optional(),
  avgEntryPrice: z.number().nullable().optional(),
  weightedAvgEntryPrice: z.number().nullable().optional(),
  totalPnlUsd: z.number().nullable().optional(),
  totalPnlPct: z.number().nullable().optional(),
  smartScore: z.number().nullable().optional(),
  smartScoreCoveragePct: z.number().nullable().optional(),
  scoredHolders: z.number().int().nullable().optional(),
  inflow24hUsd: z.number().nullable().optional(),
  inflow24hShares: z.number().nullable().optional(),
  composition: CompositionSchema.optional(),
  topHolders: z.array(TopHolderSchema).optional(),
});

const HoldersResponseSchema = z.object({
  market: z.object({
    id: z.string().nullable().optional(),
    conditionId: z.string().nullable().optional(),
    slug: z.string().nullable().optional(),
    eventSlug: z.string().nullable().optional(),
    question: z.string().nullable().optional(),
    status: z.string().nullable().optional(),
  }),
  outcomes: z.record(z.string(), z.object({ summary: OutcomeSummarySchema })),
});

export type MarketHolders = z.infer<typeof HoldersResponseSchema>;

export interface HoldersLookup {
  slug: string;
  conditionId?: string | null;
}

const DataApiHolderSchema = z.object({
  proxy_wallet: z.string(),
  token_id: z.string().optional(),
  pseudonym: z.string().nullable().optional(),
  name: z.string().nullable().optional(),
  amount: z.number(),
  outcome_index: z.number().int().nullable().optional(),
  avg_price: z.number().nullable().optional(),
  entry_cost_usdc: z.number().nullable().optional(),
  current_price: z.number().nullable().optional(),
  current_value: z.number().nullable().optional(),
  total_pnl: z.number().nullable().optional(),
});

const DataApiResponseSchema = z.object({
  data: z.array(z.object({ token_id: z.string(), holders: z.array(DataApiHolderSchema) })),
  pagination: z.object({
    has_more: z.boolean().optional(),
    next_cursor: z.string().nullable().optional(),
  }).optional(),
});

type DataApiResponse = z.infer<typeof DataApiResponseSchema>;
type DataApiHolder = z.infer<typeof DataApiHolderSchema>;

function isConditionId(id: string | null | undefined): id is string {
  return typeof id === 'string' && /^0x[0-9a-fA-F]+$/.test(id);
}

function finite(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function holderAum(holder: DataApiHolder): number {
  const current = finite(holder.current_value);
  if (current != null) return Math.max(0, current);
  return Math.max(0, holder.amount) * Math.max(0, finite(holder.current_price) ?? 0);
}

function holderClass(aumUsd: number): 'whale' | 'dolphin' | 'shrimp' {
  if (aumUsd > WHALE_AUM_USD) return 'whale';
  if (aumUsd >= DOLPHIN_AUM_USD) return 'dolphin';
  return 'shrimp';
}

/** Normalize one top-100 Data API response for the existing holder pipeline. */
export function normalizeDataApiHolders(
  raw: DataApiResponse,
  lookup: HoldersLookup,
  capturedAt = new Date(),
  walletScores: ReadonlyMap<string, WalletScore> = new Map(),
): MarketHolders | null {
  const outcomes: MarketHolders['outcomes'] = {};

  raw.data.forEach((token, tokenIndex) => {
    const outcomeIndex = token.holders.find((holder) => holder.outcome_index != null)?.outcome_index ?? tokenIndex;
    const label = outcomeIndex === 0 ? 'yes' : outcomeIndex === 1 ? 'no' : `outcome_${outcomeIndex}`;
    const rows = token.holders.map((holder) => {
      const aumUsd = holderAum(holder);
      const walletScore = walletScores.get(holder.proxy_wallet.toLowerCase()) ?? null;
      return { holder, aumUsd, class: holderClass(aumUsd), walletScore };
    });
    const aumUsd = rows.reduce((sum, row) => sum + row.aumUsd, 0);
    const shares = rows.reduce((sum, row) => sum + Math.max(0, row.holder.amount), 0);
    const entryCost = rows.reduce((sum, row) => sum + Math.max(0, finite(row.holder.entry_cost_usdc) ?? 0), 0);
    const totalPnlUsd = rows.reduce((sum, row) => sum + (finite(row.holder.total_pnl) ?? 0), 0);
    const entryRows = rows.filter((row) => finite(row.holder.avg_price) != null);
    const avgEntryPrice = entryRows.length
      ? entryRows.reduce((sum, row) => sum + row.holder.avg_price!, 0) / entryRows.length
      : null;
    const weightedEntryShares = entryRows.reduce((sum, row) => sum + Math.max(0, row.holder.amount), 0);
    const weightedAvgEntryPrice = weightedEntryShares > 0
      ? entryRows.reduce((sum, row) => sum + row.holder.avg_price! * Math.max(0, row.holder.amount), 0) / weightedEntryShares
      : null;
    const cohort = (name: 'whale' | 'dolphin' | 'shrimp') => {
      const members = rows.filter((row) => row.class === name);
      const cohortAum = members.reduce((sum, row) => sum + row.aumUsd, 0);
      return { count: members.length, aumUsd: cohortAum, pct: aumUsd > 0 ? (cohortAum / aumUsd) * 100 : 0 };
    };
    const scoredRows = rows.filter((row) => row.walletScore != null && row.aumUsd > 0);
    const scoredAum = scoredRows.reduce((sum, row) => sum + row.aumUsd, 0);
    const smartScore = scoredAum > 0
      ? scoredRows.reduce((sum, row) => sum + row.walletScore!.score * row.aumUsd, 0) / scoredAum
      : null;

    outcomes[label] = {
      summary: {
        capturedAt: capturedAt.toISOString(),
        source: 'polymarket_data_api_v2_top_100',
        holders: rows.length,
        shares,
        aumUsd,
        avgEntryPrice,
        weightedAvgEntryPrice,
        totalPnlUsd,
        totalPnlPct: entryCost > 0 ? (totalPnlUsd / entryCost) * 100 : null,
        smartScore,
        smartScoreCoveragePct: aumUsd > 0 ? (scoredAum / aumUsd) * 100 : null,
        scoredHolders: scoredRows.length,
        composition: {
          whales: cohort('whale'),
          dolphins: cohort('dolphin'),
          shrimps: cohort('shrimp'),
        },
        topHolders: rows
          .sort((a, b) => b.aumUsd - a.aumUsd)
          .map(({ holder, aumUsd: currentAum, class: classification, walletScore }) => ({
            name: holder.name ?? holder.pseudonym ?? null,
            pseudonym: holder.pseudonym ?? null,
            walletAddress: holder.proxy_wallet,
            shares: holder.amount,
            aumUsd: currentAum,
            pnlUsd: finite(holder.total_pnl),
            holderClass: classification,
            smartScore: walletScore?.score ?? null,
            smartScoreSampleSize: walletScore?.sampleSize ?? null,
            smartScoreConfidence: walletScore?.confidence ?? null,
          })),
      },
    };
  });

  if (!outcomes.yes || !outcomes.no) return null;
  return HoldersResponseSchema.parse({
    market: { conditionId: lookup.conditionId ?? null, slug: lookup.slug },
    outcomes,
  });
}

/** Fetch the top 100 holders per outcome from Polymarket's public Data API. */
export async function fetchMarketHolders(lookup: HoldersLookup): Promise<MarketHolders | null> {
  if (!isConditionId(lookup.conditionId)) return null;
  const base = config.holders.apiUrl.replace(/\/$/, '');
  const params = new URLSearchParams({
    condition_id: lookup.conditionId,
    limit: String(HOLDER_LIMIT),
    include_pnl: 'true',
  });
  const url = `${base}/v2/holders?${params.toString()}`;
  const capturedAt = new Date();
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(8_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new UpstreamError(`Polymarket holders API returned ${res.status}`, { url, status: res.status });

  const parsed = DataApiResponseSchema.safeParse(await res.json());
  if (!parsed.success) {
    throw new UpstreamError('Polymarket holders API returned an unexpected shape', {
      url,
      issues: parsed.error.issues.slice(0, 5),
    });
  }
  const holderGroups = parsed.data.data.map((token) => token.holders.map((holder) => ({
    wallet: holder.proxy_wallet,
    aumUsd: holderAum(holder),
  })));
  const walletScores = await fetchTopHolderScores(holderGroups, lookup.conditionId);
  return normalizeDataApiHolders(parsed.data, lookup, capturedAt, walletScores);
}
