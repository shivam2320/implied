import { prisma } from '../../lib/prisma.js';
import { getSentimentCore } from './sentimentCore.service.js';
import { IMPLIED_MODEL_VERSION } from '../../analytics/sentimentCore/config.js';

function ageSeconds(value: Date | null | undefined, nowMs: number): number | null {
  return value ? Math.max(0, Math.round((nowMs - value.getTime()) / 1000)) : null;
}

export async function getProductionHealth(): Promise<unknown> {
  const nowMs = Date.now();
  const assetRows = await prisma.market.findMany({ where: { status: 'OPEN', asset: { not: null } }, distinct: ['asset'], select: { asset: true } });
  const assets = assetRows.map((row) => row.asset!).filter(Boolean);
  const rows = await Promise.all(assets.map(async (asset) => {
    const quoteSince = new Date(nowMs - 86_400_000);
    const [markets, latestTick, latestFit, core, lag, quoteCount, exchangeQuoteCount, latestQuote] = await Promise.all([
      prisma.market.findMany({ where: { asset, status: 'OPEN' }, select: { marketType: true, expiresAt: true, lastIngestedAt: true, bookUpdatedAt: true, bestBid: true, bestAsk: true, depthWithin1cUsd: true, referencePrice: true, barrierState: true, referenceSource: true } }),
      prisma.priceTick.findFirst({ where: { asset }, orderBy: { at: 'desc' }, select: { at: true } }),
      prisma.impliedDistributionSnapshot.findFirst({ where: { asset, modelVersion: IMPLIED_MODEL_VERSION }, orderBy: { observedAt: 'desc' }, select: { observedAt: true } }),
      getSentimentCore(asset),
      prisma.modelFitEval.aggregate({ where: { asset, modelVersion: IMPLIED_MODEL_VERSION, evaluated: true }, _avg: { realizedLagSeconds: true }, _max: { realizedLagSeconds: true } }),
      prisma.clobQuoteObservation.count({ where: { market: { asset }, receivedAt: { gte: quoteSince } } }),
      prisma.clobQuoteObservation.count({ where: { market: { asset }, receivedAt: { gte: quoteSince }, observedAtSource: 'exchange' } }),
      prisma.clobQuoteObservation.findFirst({ where: { market: { asset } }, orderBy: { receivedAt: 'desc' }, select: { receivedAt: true } }),
    ]);
    const latestIngest = markets.reduce<Date | null>((latest, row) => !latest || row.lastIngestedAt > latest ? row.lastIngestedAt : latest, null);
    const rejected = core?.series.filter((series) => series.fit_diagnostics?.qualityGate.status === 'failed') ?? [];
    const passed = core?.series.filter((series) => series.distribution != null) ?? [];
    return {
      asset,
      open_markets: markets.length,
      executable_books: markets.filter((m) => m.bestBid != null && m.bestAsk != null && m.bestBid < m.bestAsk && (m.depthWithin1cUsd ?? 0) > 0).length,
      missing_settlement: markets.filter((m) => !m.expiresAt).length,
      missing_up_down_reference: markets.filter((m) => m.marketType === 'UP_DOWN' && m.referencePrice == null).length,
      unverified_barriers: markets.filter((m) => m.marketType === 'HIT_PRICE' && m.referenceSource === 'binance_1m_high_low' && m.barrierState !== 'hit' && m.barrierState !== 'verified_not_hit').length,
      latest_ingestion_age_seconds: ageSeconds(latestIngest, nowMs),
      latest_spot_age_seconds: ageSeconds(latestTick?.at, nowMs),
      latest_canonical_fit_age_seconds: ageSeconds(latestFit?.observedAt, nowMs),
      current_fit_series: { passed: passed.length, rejected: rejected.length, rejection_reasons: rejected.flatMap((row) => row.fit_diagnostics?.qualityGate.reasons ?? []) },
      realized_match_lag_seconds: { mean: lag._avg.realizedLagSeconds, max: lag._max.realizedLagSeconds },
      shadow_quote_capture: {
        observations_24h: quoteCount,
        exchange_timestamp_share: quoteCount > 0 ? exchangeQuoteCount / quoteCount : null,
        latest_receipt_age_seconds: ageSeconds(latestQuote?.receivedAt, nowMs),
      },
      availability: passed.length ? 'available' : rejected.length ? 'quality_gated' : 'unavailable',
    };
  }));
  return {
    observed_at: new Date(nowMs).toISOString(),
    model_version: IMPLIED_MODEL_VERSION,
    status: rows.some((row) => row.availability === 'unavailable') ? 'degraded' : 'ok',
    assets: rows,
    invariants: {
      exact_settlement_selector: true,
      rejected_fits_power_metrics: false,
      recommendation_output: null,
      replay_entrypoint: 'pnpm replay:fit',
    },
  };
}
