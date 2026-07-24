import type { FastifyInstance } from 'fastify';
import type { ApiKeyTier } from '@prisma/client';
import { z } from 'zod';
import { AssetParam } from '../../api/shared.schema.js';
import * as service from './insights.service.js';
import { getSentimentCore } from './sentimentCore.service.js';
import { getModelHealth, getLevelHoldRates } from './modelHealth.service.js';

const HorizonQuery = z.object({ horizon: z.string().optional() });

/**
 * Trading-intelligence endpoints.
 *
 * Per-asset (horizon-aware):
 *   GET /v1/assets/:asset/tail-risk
 *   GET /v1/assets/:asset/distribution-shift
 *   GET /v1/assets/:asset/conviction
 *   GET /v1/assets/:asset/cliffs
 * Global:
 *   GET /v1/repricing
 *   GET /v1/regime
 */
export async function insightsRoutes(app: FastifyInstance): Promise<void> {
  const assetRoute = (
    path: string,
    summary: string,
    handler: (asset: string, horizon?: string) => Promise<unknown>,
    tier?: ApiKeyTier,
  ) =>
    app.get(
      path,
      {
        schema: { tags: ['insights'], summary, params: AssetParam, querystring: HorizonQuery },
        ...(tier ? { config: { tier } } : {}),
      },
      async (req) => {
        const { asset } = req.params as { asset: string };
        const { horizon } = req.query as { horizon?: string };
        return { data: await handler(asset, horizon) };
      },
    );

  // ── Core (any authenticated key) ──
  assetRoute('/assets/:asset/tail-risk', 'Downside crash probabilities + tail-risk score', service.getTailRisk);
  assetRoute('/assets/:asset/conviction', 'Market consensus strength (0–100)', service.getConviction);
  assetRoute('/assets/:asset/positioning', 'Crowd positioning: bullish / bearish / neutral % of volume', service.getPositioning);
  assetRoute('/assets/:asset/sentiment', 'Sentiment score + per-timeframe lean (daily/weekly/monthly/longer)', service.getSentiment);
  // Experimental: distribution-fitted sentiment core (runs on degraded live data,
  // alongside the classic engine — not yet the source of truth).
  assetRoute('/assets/:asset/sentiment-v2', 'Distribution-fitted sentiment (experimental) — per-bucket fit, drift/skew, spot-residual momentum', getSentimentCore);
  // Live model-correctness monitor: PIT + 50/90 interval coverage per bucket, scored
  // against realized outcomes (the live version of the offline calibration backtest).
  assetRoute('/assets/:asset/model-health', 'Live PIT + interval-coverage of the fitted distribution vs realized outcomes', getModelHealth);
  // Live support/resistance hold-rate: did declared levels actually hold, per tier?
  assetRoute('/assets/:asset/level-health', 'Live S/R hold-rate per tier vs the declared certainty', getLevelHoldRates);
  // ── Pro ──
  assetRoute('/assets/:asset/distribution-shift', 'How the implied expected price is shifting over time', service.getDistributionShift, 'PRO');
  assetRoute('/assets/:asset/cliffs', 'Support/resistance cliffs in the strike probability curve', service.getCliffs, 'PRO');
  assetRoute('/assets/:asset/skew', 'Probability skew: upside vs downside tail', service.getSkew, 'PRO');
  assetRoute('/assets/:asset/levels', 'Market-implied support & resistance levels', service.getLevels, 'PRO');
  // ── Institutional ──
  assetRoute('/assets/:asset/smart-money', 'Smart money (deep markets) vs retail sentiment + gap', service.getSmartMoney, 'INSTITUTIONAL');

  // ── Global ──
  app.get(
    '/repricing',
    {
      config: { tier: 'PRO' },
      schema: {
        tags: ['insights'],
        summary: 'Markets with the largest conviction-weighted probability moves',
        querystring: z.object({
          asset: z
            .string()
            .transform((s) => s.toUpperCase())
            .optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
    },
    async (req) => {
      const { asset, limit } = req.query as { asset?: string; limit: number };
      return service.getRepricing({ limit, ...(asset ? { asset } : {}) });
    },
  );

  app.get(
    '/flow',
    {
      config: { tier: 'PRO' },
      schema: {
        tags: ['insights'],
        summary: 'Information flow: markets ranked by belief flow (Δbelief × capital) + per-asset net/gross flow',
        querystring: z.object({
          asset: z
            .string()
            .transform((s) => s.toUpperCase())
            .optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
    },
    async (req) => {
      const { asset, limit } = req.query as { asset?: string; limit: number };
      return service.getFlow({ limit, ...(asset ? { asset } : {}) });
    },
  );

  app.get(
    '/divergences',
    {
      config: { tier: 'PRO' },
      schema: {
        tags: ['insights'],
        summary: 'Trade candidates from spot / smart-money / narrative divergence, ranked by confidence',
        querystring: z.object({
          asset: z
            .string()
            .transform((s) => s.toUpperCase())
            .optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
    },
    async (req) => {
      const { asset, limit } = req.query as { asset?: string; limit: number };
      return service.getDivergences({ limit, ...(asset ? { asset } : {}) });
    },
  );

  app.get(
    '/top-surprises',
    {
      config: { tier: 'INSTITUTIONAL' },
      schema: {
        tags: ['insights'],
        summary: 'Markets where the most new information entered (raw 24h probability change)',
        querystring: z.object({
          asset: z
            .string()
            .transform((s) => s.toUpperCase())
            .optional(),
          limit: z.coerce.number().int().min(1).max(200).default(50),
        }),
      },
    },
    async (req) => {
      const { asset, limit } = req.query as { asset?: string; limit: number };
      return service.getTopSurprises({ limit, ...(asset ? { asset } : {}) });
    },
  );

  app.get(
    '/regime',
    { config: { tier: 'INSTITUTIONAL' }, schema: { tags: ['insights'], summary: 'Cross-market risk-on / risk-off regime' } },
    async () => ({ data: await service.getRegime() }),
  );

  app.get(
    '/narratives/heatmap',
    {
      config: { tier: 'PRO' },
      schema: { tags: ['insights'], summary: 'Narrative → asset exposure heatmap (which assets each narrative drives)' },
    },
    async () => ({ data: await service.getNarrativeHeatmap() }),
  );

  app.get(
    '/narratives/:key/correlation',
    {
      config: { tier: 'INSTITUTIONAL' },
      schema: {
        tags: ['insights'],
        summary: 'Narrative → asset exposure graph (correlated assets + impact strength)',
        params: z.object({ key: z.string().min(1) }),
      },
    },
    async (req) => {
      const { key } = req.params as { key: string };
      return { data: await service.getNarrativeCorrelation(key) };
    },
  );

  app.get(
    '/contagion',
    {
      config: { tier: 'INSTITUTIONAL' },
      schema: {
        tags: ['insights'],
        summary: 'Cross-asset contagion: betas of each asset vs a base from spot co-movement',
        querystring: z.object({
          base: z
            .string()
            .transform((s) => s.toUpperCase())
            .default('BTC'),
        }),
      },
    },
    async (req) => {
      const { base } = req.query as { base: string };
      return { data: await service.getContagion(base) };
    },
  );
}
