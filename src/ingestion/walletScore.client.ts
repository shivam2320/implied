import { z } from 'zod';
import { config } from '../config/index.js';
import { logger } from '../lib/logger.js';
import { redis } from '../lib/redis.js';

const CLOSED_POSITION_LIMIT = 100;
const MIN_SAMPLE_SIZE = 5;
const CACHE_TTL_SECONDS = 24 * 60 * 60;
const ERROR_TTL_SECONDS = 30 * 60;
const SCORE_CONCURRENCY = 5;

const ClosedPositionSchema = z.object({
  condition_id: z.string(),
  avg_price: z.number().nullable().optional(),
  total_size: z.number().nullable().optional(),
  realized_pnl: z.number().nullable().optional(),
  total_pnl: z.number().nullable().optional(),
  status: z.string().optional(),
});

const ClosedPositionsResponseSchema = z.object({
  data: z.array(ClosedPositionSchema),
  pagination: z.object({ has_more: z.boolean().optional() }).optional(),
});

type ClosedPosition = z.infer<typeof ClosedPositionSchema>;

export interface WalletScore {
  score: number; // 0..100, 50 = neutral
  sampleSize: number;
  winRate: number;
  roi: number;
  confidence: number; // 0..1, sample-size reliability
}

function finite(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const round = (value: number, digits = 4) => {
  const scale = 10 ** digits;
  return Math.round(value * scale) / scale;
};

/**
 * Score historical wallet skill without using the market currently being
 * analysed. Win rate has a Beta(5,5) prior and the final score is shrunk toward
 * neutral until the wallet has a meaningful sample.
 */
export function computeWalletScore(
  positions: ClosedPosition[],
  excludedConditionId?: string | null,
): WalletScore | null {
  const excluded = excludedConditionId?.trim().toLowerCase() ?? null;
  const observations = positions.flatMap((position) => {
    if (position.status && position.status !== 'CLOSED') return [];
    if (excluded && position.condition_id.trim().toLowerCase() === excluded) return [];
    const avgPrice = finite(position.avg_price);
    const size = finite(position.total_size);
    const pnl = finite(position.realized_pnl) ?? finite(position.total_pnl);
    const invested = avgPrice != null && size != null ? avgPrice * size : 0;
    if (pnl == null || !Number.isFinite(invested) || invested <= 0) return [];
    return [{ pnl, invested, returnPct: pnl / invested }];
  });
  if (observations.length < MIN_SAMPLE_SIZE) return null;

  const sampleSize = observations.length;
  const wins = observations.filter((row) => row.pnl > 0).length;
  const winRate = wins / sampleSize;
  const shrunkWinRate = (wins + 5) / (sampleSize + 10);
  const totalPnl = observations.reduce((sum, row) => sum + row.pnl, 0);
  const totalInvested = observations.reduce((sum, row) => sum + row.invested, 0);
  const roi = totalPnl / totalInvested;
  const meanReturn = observations.reduce((sum, row) => sum + row.returnPct, 0) / sampleSize;
  const variance = observations.reduce((sum, row) => sum + (row.returnPct - meanReturn) ** 2, 0) / sampleSize;
  const returnStdDev = Math.sqrt(variance);

  const winComponent = shrunkWinRate * 100;
  const roiComponent = 50 + 50 * Math.tanh(roi / 0.5);
  const consistencyComponent = 50 + 50 * Math.tanh(meanReturn / (returnStdDev + 0.1));
  const rawScore = 0.45 * winComponent + 0.4 * roiComponent + 0.15 * consistencyComponent;
  const confidence = sampleSize / (sampleSize + 20);
  const score = 50 + confidence * (rawScore - 50);

  return {
    score: round(clamp(score, 0, 100), 2),
    sampleSize,
    winRate: round(winRate),
    roi: round(roi),
    confidence: round(confidence),
  };
}

const inflight = new Map<string, Promise<WalletScore | null>>();

async function fetchWalletScore(wallet: string, excludedConditionId: string): Promise<WalletScore | null> {
  const normalizedWallet = wallet.toLowerCase();
  const cacheKey = `cache:wallet-score:v1:${normalizedWallet}`;
  try {
    const cached = await redis.get(cacheKey);
    if (cached) {
      const value = JSON.parse(cached) as WalletScore | { unavailable: true };
      return 'unavailable' in value ? null : value;
    }
  } catch {
    // Continue without cache when Redis is unavailable.
  }

  const existing = inflight.get(normalizedWallet);
  if (existing) return existing;
  const request = (async () => {
    try {
      const base = config.holders.apiUrl.replace(/\/$/, '');
      const params = new URLSearchParams({
        user: normalizedWallet,
        status: 'CLOSED',
        sort_by: 'TOKENS',
        sort_direction: 'DESC',
        limit: String(CLOSED_POSITION_LIMIT),
      });
      const response = await fetch(`${base}/v2/positions?${params.toString()}`, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(8_000),
      });
      if (!response.ok) throw new Error(`wallet positions returned ${response.status}`);
      const parsed = ClosedPositionsResponseSchema.safeParse(await response.json());
      if (!parsed.success) throw new Error('wallet positions returned an unexpected shape');
      const score = computeWalletScore(parsed.data.data, excludedConditionId);
      await redis.set(
        cacheKey,
        JSON.stringify(score ?? { unavailable: true }),
        'EX',
        score ? CACHE_TTL_SECONDS : ERROR_TTL_SECONDS,
      ).catch(() => {});
      return score;
    } catch (error) {
      logger.debug({ wallet: normalizedWallet, err: (error as Error).message }, 'wallet score unavailable');
      await redis.set(cacheKey, JSON.stringify({ unavailable: true }), 'EX', ERROR_TTL_SECONDS).catch(() => {});
      return null;
    } finally {
      inflight.delete(normalizedWallet);
    }
  })();
  inflight.set(normalizedWallet, request);
  return request;
}

/** Fetch at most 20 scores (top 10 AUM holders on each binary outcome). */
export async function fetchTopHolderScores(
  outcomeHolders: Array<Array<{ wallet: string; aumUsd: number }>>,
  excludedConditionId: string,
): Promise<Map<string, WalletScore>> {
  const wallets = [...new Set(outcomeHolders.flatMap((holders) =>
    [...holders]
      .sort((a, b) => b.aumUsd - a.aumUsd)
      .slice(0, 10)
      .map((holder) => holder.wallet.toLowerCase()),
  ))];
  const scores = new Map<string, WalletScore>();
  for (let i = 0; i < wallets.length; i += SCORE_CONCURRENCY) {
    const slice = wallets.slice(i, i + SCORE_CONCURRENCY);
    const results = await Promise.all(slice.map((wallet) => fetchWalletScore(wallet, excludedConditionId)));
    results.forEach((score, index) => {
      if (score) scores.set(slice[index]!, score);
    });
  }
  return scores;
}
