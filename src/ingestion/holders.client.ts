import { z } from 'zod';
import { config } from '../config/index.js';
import { logger } from '../lib/logger.js';
import { UpstreamError } from '../lib/errors.js';

/**
 * Holder-composition client.
 *
 * Talks to the causal-graph "holders" service, which exposes wallet-level
 * holdings per market outcome (AUM, share count, whale/dolphin/shrimp/insider
 * composition, top holders). This is *real* per-outcome capital data — unlike
 * the depth-proxy smart-money engine — so it drives the standalone Holders
 * feature rather than any heuristic.
 *
 * Routes (all return the same per-market holder shape):
 *   • standalone market by slug        → GET /api/markets/slug/{slug}/holders
 *   • standalone market by conditionId → GET /api/markets/{conditionId}/holders
 *   • multi-outcome event by eventKey  → GET /api/markets/event/{eventKey}/holders  ({ markets: [...] })
 *
 * We only need the standalone routes: every ingested Market carries a unique
 * `slug` and a `conditionId` (stored as `externalId`). We try conditionId first
 * (stable hash), then fall back to slug. A 404 from the service means the market
 * isn't tracked there and is surfaced as `null` (not an error).
 */

const HolderClassSchema = z.object({
  count: z.number(),
  aumUsd: z.number(),
  pct: z.number(),
});

const CompositionSchema = z
  .object({
    whales: HolderClassSchema,
    dolphins: HolderClassSchema,
    shrimps: HolderClassSchema,
    insiders: HolderClassSchema,
    newWallets: HolderClassSchema,
  })
  .partial();

const TopHolderSchema = z.object({
  name: z.string().nullable().optional(),
  aumUsd: z.number(),
  pnlUsd: z.number().nullable().optional(),
  shares: z.number().nullable().optional(),
  pseudonym: z.string().nullable().optional(),
  holderClass: z.string().nullable().optional(),
  walletAddress: z.string().nullable().optional(),
  isInsiderCandidate: z.boolean().nullable().optional(),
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
  // Keyed by outcome label ("yes"/"no", or candidate names for other markets).
  outcomes: z.record(z.object({ summary: OutcomeSummarySchema })),
});

export type MarketHolders = z.infer<typeof HoldersResponseSchema>;

export interface HoldersLookup {
  slug: string;
  conditionId?: string | null;
}

/** Whether an id looks like a Polymarket conditionId (0x-prefixed hex). */
function isConditionId(id: string | null | undefined): id is string {
  return typeof id === 'string' && /^0x[0-9a-fA-F]+$/.test(id);
}

async function fetchHoldersAt(url: string): Promise<MarketHolders | null> {
  const res = await fetch(url, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(8_000),
  });
  if (res.status === 404) return null;
  if (!res.ok) {
    throw new UpstreamError(`Holders service returned ${res.status}`, { url, status: res.status });
  }
  const parsed = HoldersResponseSchema.safeParse(await res.json());
  if (!parsed.success) {
    throw new UpstreamError('Holders service returned an unexpected shape', {
      url,
      issues: parsed.error.issues.slice(0, 5),
    });
  }
  return parsed.data;
}

/**
 * Fetch holder composition for a single market. Tries the conditionId route
 * first (when available), then the slug route. Returns `null` if the market
 * isn't tracked by the holders service (404 on both). Throws `UpstreamError`
 * for genuine failures so the caller can distinguish "no data" from "broke".
 */
export async function fetchMarketHolders(lookup: HoldersLookup): Promise<MarketHolders | null> {
  const base = config.holders.apiUrl.replace(/\/$/, '');
  const candidates: string[] = [];
  if (isConditionId(lookup.conditionId)) {
    candidates.push(`${base}/api/markets/${lookup.conditionId}/holders`);
  }
  candidates.push(`${base}/api/markets/slug/${encodeURIComponent(lookup.slug)}/holders`);

  let lastErr: unknown = null;
  for (const url of candidates) {
    try {
      const result = await fetchHoldersAt(url);
      if (result) return result;
    } catch (err) {
      lastErr = err;
      logger.warn({ url, err: (err as Error).message }, 'holders fetch failed, trying next route');
    }
  }
  // All routes 404'd cleanly → genuinely untracked market.
  if (!lastErr) return null;
  throw lastErr instanceof UpstreamError
    ? lastErr
    : new UpstreamError('Holders fetch failed', { message: (lastErr as Error).message });
}
