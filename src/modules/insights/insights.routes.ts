import type { FastifyInstance } from 'fastify';
import type { ApiKeyTier } from '@prisma/client';
import { z } from 'zod';
import { AssetParam } from '../../api/shared.schema.js';
import * as service from './insights.service.js';
import { getDebiasHealth, getSentimentCore } from './sentimentCore.service.js';
import { getModelHealth, getLevelHoldRates } from './modelHealth.service.js';
import * as marketState from './marketState.service.js';
import { getFeaturedMetrics } from './featuredMetrics.service.js';
import { getClassificationAudit } from './classificationAudit.service.js';
import { getProductionHealth } from './productionHealth.service.js';

const HorizonQuery = z.object({ horizon: z.string().optional() });
const Bucket = z.enum(['daily', 'weekly', 'monthly', 'longer']);
const BucketQuery = z.object({ bucket: Bucket.optional() });
const ExactSeriesQueryBase = z.object({
  bucket: Bucket.optional(),
  series_id: z.string().optional(),
  expires_at: z.string().datetime({ offset: true }).optional(),
});
const ExactSeriesQuery = ExactSeriesQueryBase.refine((value) => !(value.series_id && value.expires_at), 'Use either series_id or expires_at, not both');
const CrossAssetAlignmentQuery = ExactSeriesQueryBase.extend({
  anchor_asset: z.string().min(1).max(12).regex(/^[A-Za-z0-9]+$/).transform((value) => value.toUpperCase()),
  assets: z.string().default('BTC,ETH,SOL,XRP,DOGE').transform((value) => [...new Set(value.split(',').map((asset) => asset.trim().toUpperCase()).filter(Boolean))])
    .refine((assets) => assets.length > 0 && assets.length <= 20 && assets.every((asset) => /^[A-Z0-9]{1,12}$/.test(asset)), 'Provide 1–20 comma-separated asset symbols'),
}).refine((value) => !(value.series_id && value.expires_at), 'Use either series_id or expires_at, not both');

function exactSelector(query: z.infer<typeof ExactSeriesQuery>): marketState.ExactSeriesSelector {
  return { bucket: query.bucket, seriesId: query.series_id, expiresAt: query.expires_at };
}

/**
 * Prediction-market measurement endpoints.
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

  // Canonical Polymarket-implied distribution surfaces. These are measurements;
  // sentiment and conviction are explicitly nested as interpretations.
  app.get(
    '/assets/:asset/dashboard',
    {
      schema: {
        tags: ['insights'],
        summary: 'Atomic exact-settlement dashboard measurements and metric contract',
        params: AssetParam,
        querystring: ExactSeriesQueryBase.extend({ limit: z.coerce.number().int().min(1).max(500).default(120) })
          .refine((value) => !(value.series_id && value.expires_at), 'Use either series_id or expires_at, not both'),
      },
    },
    async (req) => {
      const { asset } = req.params as { asset: string };
      const query = req.query as z.infer<typeof ExactSeriesQuery> & { limit: number };
      return { data: await marketState.getDashboardBundle(asset, exactSelector(query), query.limit) };
    },
  );

  app.get(
    '/assets/:asset/market-state',
    { schema: { tags: ['insights'], summary: 'Polymarket-implied market state for one exact settlement', params: AssetParam, querystring: ExactSeriesQuery } },
    async (req) => {
      const { asset } = req.params as { asset: string };
      const query = req.query as z.infer<typeof ExactSeriesQuery>;
      return { data: await marketState.getMarketState(asset, exactSelector(query)) };
    },
  );

  app.get(
    '/cross-asset/market-states',
    {
      schema: {
        tags: ['insights'],
        summary: 'Cross-asset market states aligned to one exact settlement, analytics cycle and model version',
        querystring: CrossAssetAlignmentQuery,
      },
    },
    async (req) => {
      const query = req.query as z.infer<typeof CrossAssetAlignmentQuery>;
      return {
        data: await marketState.getCrossAssetMarketStates(
          query.anchor_asset,
          query.assets,
          exactSelector(query),
        ),
      };
    },
  );

  app.get(
    '/assets/:asset/distribution',
    { schema: { tags: ['insights'], summary: 'Latest fitted terminal-price distribution for one exact settlement', params: AssetParam, querystring: ExactSeriesQuery } },
    async (req) => {
      const { asset } = req.params as { asset: string };
      const query = req.query as z.infer<typeof ExactSeriesQuery>;
      return { data: await marketState.getDistribution(asset, exactSelector(query)) };
    },
  );

  app.get(
    '/assets/:asset/tail-surface',
    { schema: { tags: ['insights'], summary: 'Downside probabilities, quantile loss and expected shortfall for one exact settlement', params: AssetParam, querystring: ExactSeriesQuery } },
    async (req) => {
      const { asset } = req.params as { asset: string };
      const query = req.query as z.infer<typeof ExactSeriesQuery>;
      return { data: await marketState.getTailSurface(asset, exactSelector(query)) };
    },
  );

  app.get(
    '/assets/:asset/term-structure',
    { schema: { tags: ['insights'], summary: 'Exact-settlement implied term structure plus one selected series per navigation bucket', params: AssetParam } },
    async (req) => {
      const { asset } = req.params as { asset: string };
      return { data: await marketState.getTermStructure(asset) };
    },
  );

  app.get(
    '/assets/:asset/distribution-series',
    { schema: { tags: ['insights'], summary: 'All latest fitted distributions, one per exact settlement timestamp', params: AssetParam, querystring: BucketQuery } },
    async (req) => {
      const { asset } = req.params as { asset: string };
      const { bucket } = req.query as { bucket?: z.infer<typeof Bucket> };
      return { data: await marketState.getDistributionSeries(asset, bucket) };
    },
  );

  app.get(
    '/assets/:asset/featured-metrics',
    {
      config: { tier: 'PRO' },
      schema: {
        tags: ['insights'],
        summary: 'Featured observed, derived and fitted measurements; never trading recommendations',
        params: AssetParam,
        querystring: ExactSeriesQuery,
      },
    },
    async (req) => {
      const { asset } = req.params as { asset: string };
      const query = req.query as z.infer<typeof ExactSeriesQuery>;
      return { data: await getFeaturedMetrics(asset, exactSelector(query)) };
    },
  );

  app.get(
    '/assets/:asset/distribution-history',
    {
      config: { tier: 'PRO' },
      schema: {
        tags: ['insights'],
        summary: 'History of the currently selected exact-settlement distribution within a navigation bucket',
        params: AssetParam,
        querystring: ExactSeriesQueryBase.extend({ limit: z.coerce.number().int().min(1).max(500).default(120) })
          .refine((value) => !(value.series_id && value.expires_at), 'Use either series_id or expires_at, not both'),
      },
    },
    async (req) => {
      const { asset } = req.params as { asset: string };
      const query = req.query as z.infer<typeof ExactSeriesQuery> & { limit: number };
      return { data: await marketState.getDistributionHistory(asset, exactSelector(query), query.limit) };
    },
  );

  app.get(
    '/assets/:asset/distribution-histories',
    {
      config: { tier: 'PRO' },
      schema: {
        tags: ['insights'],
        summary: 'Historical fitted distributions for every currently-live exact settlement series',
        params: AssetParam,
        querystring: z.object({ limit: z.coerce.number().int().min(1).max(500).default(120) }),
      },
    },
    async (req) => {
      const { asset } = req.params as { asset: string };
      const { limit } = req.query as { limit: number };
      return { data: await marketState.getDistributionHistories(asset, limit) };
    },
  );
  // Canonical distribution-fitted feature surface for one exact settlement.
  app.get(
    '/assets/:asset/sentiment-v2',
    { schema: { tags: ['insights'], summary: 'Exact-settlement distribution features', params: AssetParam, querystring: ExactSeriesQuery } },
    async (req) => {
      const { asset } = req.params as { asset: string };
      const query = req.query as z.infer<typeof ExactSeriesQuery>;
      const seriesId = query.series_id ?? (query.expires_at ? `${asset}:${Date.parse(query.expires_at)}` : undefined);
      return { data: await getSentimentCore(asset, seriesId) };
    },
  );
  // Live model-correctness monitor: PIT + 50/90 interval coverage per bucket, scored
  // against realized outcomes (the live version of the offline calibration backtest).
  assetRoute('/assets/:asset/model-health', 'Statistically gated PIT, coverage, centering and tail calibration from independent exact settlements', getModelHealth);
  // Live support/resistance hold-rate: did declared levels actually hold, per tier?
  assetRoute('/assets/:asset/level-health', 'Exact Poisson-binomial calibration gates for level hold rates vs declared probabilities', getLevelHoldRates);
  app.get('/model/debias-health', { schema: { tags: ['insights'], summary: 'Leakage-safe favorite-longshot calibration and rolling out-of-sample health' } }, async () => ({ data: await getDebiasHealth() }));
  app.get('/model/classification-audit', {
    schema: { tags: ['insights'], summary: 'Market classification, extraction and fit-eligibility audit', querystring: z.object({ asset: z.string().transform((s) => s.toUpperCase()).optional() }) },
  }, async (req) => {
    const { asset } = req.query as { asset?: string };
    return { data: await getClassificationAudit(asset) };
  });
  app.get('/model/production-health', { schema: { tags: ['insights'], summary: 'Freshness, coverage, rejection and realized-price lag monitor' } }, async () => ({ data: await getProductionHealth() }));
  // ── Pro ──
  app.get(
    '/assets/:asset/distribution-shift',
    {
      config: { tier: 'PRO' },
      schema: { tags: ['insights'], summary: 'Timestamped fitted-median changes for one exact settlement', params: AssetParam, querystring: ExactSeriesQuery },
    },
    async (req) => {
      const { asset } = req.params as { asset: string };
      const query = req.query as z.infer<typeof ExactSeriesQuery>;
      return { data: await marketState.getExactDistributionShift(asset, exactSelector(query)) };
    },
  );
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
      return { data: await service.getRepricing({ limit, ...(asset ? { asset } : {}) }) };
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
      return { data: await service.getFlow({ limit, ...(asset ? { asset } : {}) }) };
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
      return { data: await service.getTopSurprises({ limit, ...(asset ? { asset } : {}) }) };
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
