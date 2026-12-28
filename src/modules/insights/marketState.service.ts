import type { ImpliedDistributionSnapshot } from '@prisma/client';
import { terminalEligibility } from '../../analytics/sentimentCore/terminalEligibility.js';
import { predictionIdentity } from '../../intelligence/predictionIdentity.js';
import { prisma } from '../../lib/prisma.js';
import { NotFoundError } from '../../lib/errors.js';
import { cached } from '../../lib/cache.js';
import { IMPLIED_MODEL_VERSION } from '../../analytics/sentimentCore/config.js';
import { mixtureCdf, mixtureLowerTailMean, mixtureQuantile, mixtureSurvival } from '../../analytics/sentimentCore/distribution.js';
import type { ExpiryBucket, MixtureParams } from '../../analytics/sentimentCore/types.js';
import { getSentimentCore } from './sentimentCore.service.js';
import { toMarketDto } from '../markets/markets.service.js';
import { DASHBOARD_CONTRACT_VERSION, DASHBOARD_METRICS } from './metricRegistry.js';
import { selectExactSeries, selectPrimarySeries, type ExactSeriesSelector } from './exactSeries.js';
import { aggregateSettlementHolderSnapshots } from '../holders/holders.service.js';
import { computeExactShiftWindow, EXACT_SHIFT_WINDOWS_HOURS } from './exactSeriesMetrics.js';
import { MAX_LIVE_MEASUREMENT_AGE_MS, hasFreshDistributionSpot } from './freshness.js';

const TTL_SECONDS = 5;

export type { ExactSeriesSelector } from './exactSeries.js';

const selectRow = selectExactSeries;

function paramsOf(row: ImpliedDistributionSnapshot): MixtureParams {
  return row.params as unknown as MixtureParams;
}

export function distributionDto(row: ImpliedDistributionSnapshot) {
  const params = paramsOf(row);
  const diagnostics = row.fitDiagnostics as Record<string, any> | null;
  const inputProvenance = diagnostics?.inputProvenance ?? null;
  const spotProvenance = diagnostics?.spotProvenance ?? null;
  const probabilityAboveSpot = mixtureSurvival(row.spot, params);
  const annualizedDispersion = row.tauYears > 0 ? row.sigmaMix / Math.sqrt(row.tauYears) : null;
  return {
    asset: row.asset,
    bucket: row.bucket,
    observed_at: row.observedAt.toISOString(),
    expires_at: row.expiresAt?.toISOString() ?? null,
    spot: row.spot,
    tau_years: row.tauYears,
    model_version: row.modelVersion,
    distribution: {
      family: diagnostics?.modelFamily ?? 'legacy-unrecorded',
      params,
      median: row.median,
      quantiles: { p05: row.p05, p25: row.p25, p75: row.p75, p95: row.p95 },
      expected_ranges: {
        p50: { low: row.p25, high: row.p75 },
        p90: { low: row.p05, high: row.p95 },
      },
      probability_above_spot: probabilityAboveSpot,
      sigma_mix: row.sigmaMix,
      annualized_dispersion: annualizedDispersion,
      sigma_ref_sqrt_tau: row.sigmaRefSqrtTau,
      dispersion_gap: row.dispersionGap,
      drift: row.drift,
      skew_5pct: row.skew5,
    },
    interpretation: {
      sentiment_score: row.sentimentScore,
      sentiment_label: row.sentimentLabel,
      conviction: row.conviction,
    },
    quality: {
      fit_rmse: row.fitRmse,
      coverage: row.coverage,
      market_count: row.nMarkets,
      fit_diagnostics: row.fitDiagnostics,
      estimator_uncertainty: diagnostics?.estimatorUncertainty ?? null,
      dislocations: row.dislocations,
    },
    provenance: {
      source: 'polymarket',
      measurement: 'exact-settlement prediction-market terminal-price distribution',
      constraint_semantics: {
        terminal: 'direct terminal CDF constraint',
        touch: 'Sozu reflection-principle approximation: twice the matched terminal tail probability',
      },
      series_id: row.expiresAt ? `${row.asset}:${row.expiresAt.getTime()}` : null,
      settlement_scope: row.expiresAt ? 'exact' : 'legacy-unknown',
      fit_observed_at: row.observedAt.toISOString(),
      spot_reference: spotProvenance ?? { source: 'legacy-unrecorded', observed_at: null, price: row.spot },
      fit_inputs: inputProvenance ?? {
        source: 'legacy-unrecorded', observed_at: null, constraint_count: row.nMarkets, constraints: [],
        availability: 'unavailable_for_pre_provenance_snapshot',
      },
      interpretation_is_model_derived: true,
    },
  };
}

const dto = distributionDto;

async function latestRows(asset: string, includeNonterminal = false): Promise<ImpliedDistributionSnapshot[]> {
  // Never let a legacy mixed-expiry surface become canonical merely because it
  // was written later (or is the only historical fit for a thin asset).
  const nowMs = Date.now();
  const scope = { asset, modelVersion: IMPLIED_MODEL_VERSION, expiresAt: { gt: new Date(nowMs) },
    observedAt: { gte: new Date(nowMs - MAX_LIVE_MEASUREMENT_AGE_MS), lte: new Date(nowMs) } };
  const latest = await prisma.impliedDistributionSnapshot.findFirst({ where: scope, orderBy: { observedAt: 'desc' }, select: { observedAt: true } });
  if (!latest) return [];
  const rows = await prisma.impliedDistributionSnapshot.findMany({
    where: { ...scope, observedAt: latest.observedAt },
    orderBy: [{ expiresAt: 'asc' }, { bucket: 'asc' }],
  });
  return rows.filter((row) => hasFreshDistributionSpot(row, nowMs) && (includeNonterminal || terminalEligibility(row.fitDiagnostics).usable));
}

const primaryRows = selectPrimarySeries;

export function marketStateDto(state: ReturnType<typeof dto>) {
  return {
    asset: state.asset,
    bucket: state.bucket,
    observed_at: state.observed_at,
    expires_at: state.expires_at,
    spot: state.spot,
    crowd_implied_median: state.distribution.median,
    probability_above_spot: state.distribution.probability_above_spot,
    expected_range_50: state.distribution.expected_ranges.p50,
    expected_range_90: state.distribution.expected_ranges.p90,
    annualized_dispersion: state.distribution.annualized_dispersion,
    dispersion_gap: state.distribution.dispersion_gap,
    drift: state.distribution.drift,
    skew_5pct: state.distribution.skew_5pct,
    sentiment: state.interpretation,
    quality: state.quality,
    model_version: state.model_version,
    series_id: state.provenance.series_id,
    settlement_scope: state.provenance.settlement_scope,
    provenance: state.provenance,
    note: 'Distribution measurements come from Polymarket probabilities; sentiment is a model interpretation.',
  };
}

export const CROSS_ASSET_ALIGNMENT_CONTRACT_VERSION = 'cross-asset-exact-alignment@1';

/**
 * Build a comparison read model only from rows sharing the anchor's exact
 * settlement, analytics-cycle timestamp and model version. Missing assets stay
 * missing: nearby maturities and earlier cycles are never substituted.
 */
export function crossAssetAlignmentDto(
  anchor: ImpliedDistributionSnapshot,
  requestedAssets: string[],
  candidates: ImpliedDistributionSnapshot[],
) {
  const assets = [...new Set(requestedAssets.map((asset) => asset.toUpperCase()))];
  const matches = new Map(candidates
    .filter((row) => row.expiresAt?.getTime() === anchor.expiresAt?.getTime()
      && row.observedAt.getTime() === anchor.observedAt.getTime()
      && row.modelVersion === anchor.modelVersion)
    .map((row) => [row.asset, row]));
  const rows = assets.map((asset) => {
    const row = matches.get(asset);
    return row ? {
      asset,
      status: 'available' as const,
      reason_code: null,
      market_state: marketStateDto(dto(row)),
    } : {
      asset,
      status: 'unavailable' as const,
      reason_code: 'no_fit_at_exact_settlement_and_cycle',
      market_state: null,
    };
  });
  const available = rows.filter((row) => row.status === 'available').length;
  return {
    contract_version: CROSS_ASSET_ALIGNMENT_CONTRACT_VERSION,
    scope: {
      kind: 'cross_asset_exact_settlement',
      anchor_asset: anchor.asset,
      anchor_series_id: `${anchor.asset}:${anchor.expiresAt!.getTime()}`,
      expires_at: anchor.expiresAt!.toISOString(),
      observed_at: anchor.observedAt.toISOString(),
      model_version: anchor.modelVersion,
    },
    alignment: {
      maturity: 'exact_settlement_timestamp',
      observation: 'exact_analytics_cycle_timestamp',
      model: 'exact_model_version',
      substitution: 'none',
    },
    coverage: { available, requested: rows.length, complete: available === rows.length },
    rows,
    recommendation: null,
  };
}

function tailSurfaceDto(row: ImpliedDistributionSnapshot) {
  const params = paramsOf(row);
  const thresholds = tailLadder(row.tauYears).map((dropPct) => {
    const price = row.spot * (1 - dropPct / 100);
    return { drop_pct: dropPct, price, probability_finish_below: mixtureCdf(price, params) };
  });
  const q05 = mixtureQuantile(0.05, params, row.spot);
  const q10 = mixtureQuantile(0.1, params, row.spot);
  const es05 = mixtureLowerTailMean(q05, params);
  const es10 = mixtureLowerTailMean(q10, params);
  const down10 = mixtureCdf(row.spot * 0.9, params);
  const up10 = mixtureSurvival(row.spot * 1.1, params);
  const ret = (price: number | null) => price == null ? null : ((price / row.spot) - 1) * 100;
  return {
    asset: row.asset, bucket: row.bucket, observed_at: row.observedAt.toISOString(),
    expires_at: row.expiresAt?.toISOString() ?? null, spot: row.spot, thresholds,
    quantile_loss: { p05_price: q05, p05_return_pct: ret(q05), p10_price: q10, p10_return_pct: ret(q10) },
    expected_shortfall: { p05_mean_price: es05, p05_return_pct: ret(es05), p10_mean_price: es10, p10_return_pct: ret(es10) },
    tail_balance_10pct: { probability_down: down10, probability_up: up10, downside_to_upside_ratio: up10 > 0 ? down10 / up10 : null },
    quality: { fit_rmse: row.fitRmse, market_count: row.nMarkets, fit_diagnostics: row.fitDiagnostics },
    estimator_uncertainty: (row.fitDiagnostics as Record<string, unknown> | null)?.estimatorUncertainty ?? null,
    model_version: row.modelVersion,
    series_id: row.expiresAt ? `${row.asset}:${row.expiresAt.getTime()}` : null,
    provenance: {
      source: 'canonical fitted CDF', settlement_scope: 'exact',
      fit_observed_at: row.observedAt.toISOString(),
      fit_inputs: (row.fitDiagnostics as Record<string, any> | null)?.inputProvenance ?? null,
      recommendation: null,
    },
  };
}

function termStructureDto(asset: string, allRows: ImpliedDistributionSnapshot[]) {
  const compact = (row: ImpliedDistributionSnapshot) => {
    const value = dto(row);
    return {
      series_id: value.provenance.series_id, bucket: value.bucket, observed_at: value.observed_at,
      expires_at: value.expires_at, tau_years: value.tau_years, median: value.distribution.median,
      expected_range_50: value.distribution.expected_ranges.p50, expected_range_90: value.distribution.expected_ranges.p90,
      probability_above_spot: value.distribution.probability_above_spot,
      annualized_dispersion: value.distribution.annualized_dispersion, dispersion_gap: value.distribution.dispersion_gap,
      drift: value.distribution.drift, skew_5pct: value.distribution.skew_5pct,
      fit_rmse: value.quality.fit_rmse, coverage: value.quality.coverage,
      market_count: value.quality.market_count, fit_diagnostics: value.quality.fit_diagnostics,
    };
  };
  return {
    asset,
    selection_rule: 'earliest exact settlement with a valid five-constraint fit in each navigation bucket',
    buckets: primaryRows(allRows).map(compact),
    series: allRows.map(compact),
  };
}

async function exactDistributionShiftDto(row: ImpliedDistributionSnapshot) {
  const baselines = await Promise.all(EXACT_SHIFT_WINDOWS_HOURS.map((hours) => prisma.impliedDistributionSnapshot.findFirst({
    where: {
      asset: row.asset, expiresAt: row.expiresAt, modelVersion: row.modelVersion,
      observedAt: { lte: new Date(row.observedAt.getTime() - hours * 3_600_000) },
    },
    orderBy: { observedAt: 'desc' },
  })));
  const results = EXACT_SHIFT_WINDOWS_HOURS.map((hours, index) => computeExactShiftWindow(row, baselines[index] && terminalEligibility(baselines[index]!.fitDiagnostics).usable ? baselines[index]! : null, hours));
  const windows = Object.fromEntries(results.map((result) => [result.window, result]));
  return {
    asset: row.asset,
    series_id: `${row.asset}:${row.expiresAt!.getTime()}`,
    expires_at: row.expiresAt!.toISOString(),
    observed_at: row.observedAt.toISOString(),
    model_version: row.modelVersion,
    metric: 'fitted_terminal_median_change',
    windows,
    provenance: {
      source: 'ImpliedDistributionSnapshot', settlement_scope: 'exact',
      baseline_rule: 'nearest observation at-or-before target; maximum lag is max(5 minutes, 10% of lookback)',
      recommendation: null,
    },
  };
}

function featuredMetricsDto(
  distribution: ReturnType<typeof dto>,
  tail: ReturnType<typeof tailSurfaceDto>,
  core: Awaited<ReturnType<typeof getSentimentCore>>,
  shift: Awaited<ReturnType<typeof exactDistributionShiftDto>>,
  holderSnapshot: ReturnType<typeof aggregateSettlementHolderSnapshots>,
) {
  const state = marketStateDto(distribution);
  const diagnostics = state.quality?.fit_diagnostics as Record<string, any> | null;
  const items: Array<Record<string, unknown>> = [
    { id: 'spot', label: 'Spot reference', provenance: 'observed', value: state.spot, unit: 'usd', window: null, status: 'available', context: {}, methodology: 'Spot reference stored with this exact fitted snapshot.' },
    { id: 'crowd_implied_median', label: 'Fitted terminal-price median', provenance: 'fitted', value: state.crowd_implied_median, unit: 'usd', window: state.expires_at, status: 'available', context: { range_50: state.expected_range_50, range_90: state.expected_range_90 }, methodology: 'P50 of the selected exact-settlement fitted terminal distribution.' },
    { id: 'probability_above_spot', label: 'Probability of finishing above fit-time spot', provenance: 'fitted', value: state.probability_above_spot, unit: 'probability', window: state.expires_at, status: 'available', context: {}, methodology: 'Selected fitted terminal survival function evaluated at its stored spot reference.' },
    { id: 'annualized_dispersion', label: 'Annualized implied dispersion', provenance: 'fitted', value: state.annualized_dispersion, unit: 'probability', window: state.expires_at, status: state.annualized_dispersion == null ? 'unavailable' : 'available', context: {}, methodology: 'Selected mixture log-return width annualized by square-root time.' },
    { id: 'tail_skew_5pct', label: '5% tail skew', provenance: 'fitted', value: state.skew_5pct, unit: 'probability_points', window: state.expires_at, status: 'available', context: {}, methodology: 'P(finish above spot +5%) minus P(finish below spot -5%) in the selected distribution.' },
    { id: 'downside_upside_tail_ratio_10pct', label: '10% downside-to-upside tail ratio', provenance: 'fitted', value: tail.tail_balance_10pct.downside_to_upside_ratio, unit: 'ratio', window: state.expires_at, status: tail.tail_balance_10pct.downside_to_upside_ratio == null ? 'unavailable' : 'available', context: tail.tail_balance_10pct, methodology: 'Selected-distribution P(finish below spot -10%) divided by P(finish above spot +10%).' },
    { id: 'fit_rmse', label: 'Fit probability RMSE', provenance: 'derived', value: state.quality?.fit_rmse ?? null, unit: 'probability', window: state.expires_at, status: 'available', context: { market_count: state.quality?.market_count }, methodology: 'Root-mean-square fitted-minus-market probability residual for selected constraints.' },
    { id: 'effective_markets', label: 'Effective fitted markets', provenance: 'derived', value: diagnostics?.effectiveMarkets ?? null, unit: 'count', window: state.expires_at, status: diagnostics?.effectiveMarkets == null ? 'unavailable' : 'available', context: { raw_market_count: state.quality?.market_count }, methodology: 'Weight-adjusted effective constraint count for the selected fit.' },
    { id: 'weight_hhi', label: 'Fit-weight concentration', provenance: 'derived', value: diagnostics?.weightHhi ?? null, unit: 'index', window: state.expires_at, status: diagnostics?.weightHhi == null ? 'unavailable' : 'available', context: {}, methodology: 'Herfindahl concentration of selected-fit constraint weights.' },
  ];

  for (const window of Object.values(shift.windows)) {
    items.push({
      id: `median_change_${window.window}`, label: `Fitted median change · ${window.window}`,
      provenance: 'derived', value: window.change_pct, unit: 'percent', window: window.window,
      status: window.status, context: { baseline_at: window.baseline_at, baseline_lag_seconds: window.baseline_lag_seconds, median_now: window.median_now, median_then: window.median_then },
      methodology: 'Percentage change in the selected exact-settlement fitted median using the explicitly timestamped baseline.',
    });
  }

  const residual = core?.headline?.dislocations?.slice().sort((a, b) => Math.abs(b.residual) - Math.abs(a.residual))[0];
  items.push({
    id: 'largest_model_market_residual', label: 'Largest fitted-versus-market residual', provenance: 'fitted',
    value: residual?.residual ?? null, unit: 'probability_points', window: state.expires_at,
    status: residual ? 'available' : 'unavailable',
    context: residual ? { market_id: residual.marketId, model_probability: residual.modelP, market_probability: residual.marketP, weight: residual.weight } : {},
    methodology: 'Largest absolute fitted-minus-market probability residual among selected-series constraints.',
  });

  const holderFresh = holderSnapshot?.freshness?.status === 'fresh';
  const outcomes = holderFresh ? (holderSnapshot?.outcomes ?? []) : [];
  const yes = outcomes.find((outcome) => ['yes', 'above'].includes(String(outcome.label).toLowerCase()));
  const no = outcomes.find((outcome) => ['no', 'below'].includes(String(outcome.label).toLowerCase()));
  const large = (outcome: any) => outcome?.composition?.large_wallets?.aum_usd ?? ((outcome?.composition?.whales?.aum_usd ?? 0) + (outcome?.composition?.dolphins?.aum_usd ?? 0));
  const small = (outcome: any) => outcome?.composition?.small_wallets?.aum_usd ?? outcome?.composition?.shrimps?.aum_usd ?? 0;
  const largeTotal = large(yes) + large(no);
  const smallTotal = small(yes) + small(no);
  const holderGap = largeTotal > 0 && smallTotal > 0 ? large(yes) / largeTotal - small(yes) / smallTotal : null;
  items.push({
    id: 'holder_cohort_difference', label: 'Large-minus-small above allocation', provenance: 'observed',
    value: holderGap, unit: 'probability_points', window: state.expires_at,
    status: holderGap == null ? (holderSnapshot ? 'unavailable_stale_or_incomplete' : 'unavailable') : 'available',
    context: {
      holder_market_id: holderSnapshot?.market.id ?? null,
      captured_at: holderSnapshot?.captured_at ?? null,
      synced_at: holderSnapshot?.synced_at ?? null,
      freshness: holderSnapshot?.freshness ?? null,
    },
    methodology: 'Large-wallet above-side AUM share minus small-wallet above-side AUM share across fitted terminal threshold markets at the selected settlement.',
  });

  return {
    asset: state.asset, series_id: state.series_id, expires_at: state.expires_at,
    observed_at: state.observed_at, model_version: state.model_version,
    selection_rule: 'canonical exact-settlement measurements; unavailable values remain explicit',
    recommendation: null, items,
  };
}

export function getDistribution(asset: string, selector: ExactSeriesSelector = {}) {
  const key = selector.seriesId ?? selector.expiresAt ?? selector.bucket ?? 'headline';
  return cached(`cache:implied-distribution:${asset}:${key}`, TTL_SECONDS, async () => {
    const rows = await latestRows(asset);
    const row = selectRow(asset, rows, selector);
    if (!row) throw new NotFoundError('Implied distribution', `${asset}:${key}`);
    return dto(row);
  });
}

export function getMarketState(asset: string, selector: ExactSeriesSelector = {}) {
  const key = selector.seriesId ?? selector.expiresAt ?? selector.bucket ?? 'headline';
  return cached(`cache:market-state:${asset}:${key}`, TTL_SECONDS, async () => {
    const state = await getDistribution(asset, selector);
    return marketStateDto(state);
  });
}

export async function getCrossAssetMarketStates(
  anchorAsset: string,
  requestedAssets: string[],
  selector: ExactSeriesSelector = {},
) {
  const anchorRows = await latestRows(anchorAsset);
  const anchor = selectRow(anchorAsset, anchorRows, selector);
  const key = selector.seriesId ?? selector.expiresAt ?? selector.bucket ?? 'headline';
  if (!anchor) throw new NotFoundError('Cross-asset anchor distribution', `${anchorAsset}:${key}`);
  const assets = [...new Set(requestedAssets.map((asset) => asset.toUpperCase()))];
  const candidates = await prisma.impliedDistributionSnapshot.findMany({
    where: {
      asset: { in: assets },
      expiresAt: anchor.expiresAt,
      observedAt: anchor.observedAt,
      modelVersion: anchor.modelVersion,
    },
    orderBy: { asset: 'asc' },
  });
  return crossAssetAlignmentDto(anchor, assets, candidates);
}

function tailLadder(tauYears: number): number[] {
  const days = tauYears * 365.25;
  // A 5–20% ladder is too coarse for contracts settling within the daily
  // bucket. Keep 10% as the common tail-balance anchor, but add useful near-spot
  // readings where most of a short-dated distribution's mass actually sits.
  if (days <= 2) return [1, 2.5, 5, 10];
  if (days <= 7) return [5, 10, 15, 20];
  if (days <= 30) return [10, 20, 30, 40];
  if (days <= 90) return [15, 30, 45, 60];
  return [20, 40, 60, 80];
}

/** Exact-settlement downside measurements from the canonical fitted CDF. */
export function getTailSurface(asset: string, selector: ExactSeriesSelector = {}) {
  const key = selector.seriesId ?? selector.expiresAt ?? selector.bucket ?? 'headline';
  return cached(`cache:tail-surface:${asset}:${key}`, TTL_SECONDS, async () => {
    const row = selectRow(asset, await latestRows(asset), selector);
    if (!row) throw new NotFoundError('Implied tail surface', `${asset}:${key}`);
    return tailSurfaceDto(row);
  });
}

export function getTermStructure(asset: string) {
  return cached(`cache:implied-term-structure:${asset}`, TTL_SECONDS, async () => {
    const allRows = await latestRows(asset);
    const rows = primaryRows(allRows);
    if (!rows.length) throw new NotFoundError('Implied distribution', asset);
    void rows;
    return termStructureDto(asset, allRows);
  });
}

/**
 * Atomic read model for the dashboard's canonical panels. An explicit selector
 * is fail-closed: a missing series is a 404 and is never replaced by a headline
 * or legacy all-expiry surface.
 */
export async function getDashboardBundle(asset: string, selector: ExactSeriesSelector = {}, historyLimit = 120) {
  const allRows = await latestRows(asset, true);
  const row = selectRow(asset, allRows, selector);
  const explicit = Boolean(selector.seriesId || selector.expiresAt || selector.bucket);
  const seriesOptions = allRows.map((item) => {
    const value = dto(item);
    return {
      series_id: value.provenance.series_id,
      bucket: value.bucket,
      expires_at: value.expires_at,
      observed_at: value.observed_at,
      market_count: value.quality.market_count,
      fit_rmse: value.quality.fit_rmse,
    };
  });

  if (!row) {
    if (explicit) throw new NotFoundError('Implied distribution series', selector.seriesId ?? selector.expiresAt ?? `${asset}:${selector.bucket}`);
    return {
      contract_version: DASHBOARD_CONTRACT_VERSION,
      metric_registry: DASHBOARD_METRICS,
      scope: { kind: 'exact_settlement', asset, series_id: null, expires_at: null },
      as_of: null,
      availability: { status: 'unavailable', reason_code: 'no_canonical_fit', message: 'No fresh, unexpired distribution with a recent spot reference is available. Check ingestion and the analytics worker.' },
      series_options: seriesOptions,
      distribution: null, market_state: null, tail_surface: null, sentiment_core: null,
      distribution_shift: null, featured_metrics: null,
      distribution_history: { asset, bucket: selector.bucket ?? null, series_id: null, expires_at: null, points: [] },
      term_structure: { asset, selection_rule: 'no canonical exact-settlement fits available', buckets: [], series: [] },
      raw_markets: [],
      raw_chain_provenance: {
        scope: 'exact_settlement', fit_observed_at: null, current_quotes_are_fit_inputs: false,
        fit_input_provenance: null,
      },
    };
  }

  const seriesId = `${asset}:${row.expiresAt!.getTime()}`;
  const [historyRows, core, markets, distributionShift] = await Promise.all([
    prisma.impliedDistributionSnapshot.findMany({
      where: { asset, bucket: row.bucket, expiresAt: row.expiresAt, modelVersion: row.modelVersion },
      orderBy: { observedAt: 'desc' }, take: historyLimit,
    }),
    getSentimentCore(asset, seriesId),
    prisma.market.findMany({ where: { asset, status: 'OPEN', expiresAt: row.expiresAt }, orderBy: [{ marketType: 'asc' }, { liquidityUsd: 'desc' }] }),
    exactDistributionShiftDto(row),
  ]);
  const coreMatches = core?.headline?.series_id === seriesId && core.ts === row.observedAt.toISOString();
  const distribution = dto(row);
  const eligibility = terminalEligibility(row.fitDiagnostics);
  const fitInputProvenance = distribution.provenance.fit_inputs;
  const fitConstraints = Array.isArray(fitInputProvenance?.constraints) ? fitInputProvenance.constraints : [];
  const fitConstraintByMarket = new Map(fitConstraints.map((constraint: any) => [constraint.market_id, constraint]));
  // Holder positioning follows the same exact-settlement threshold ladder as
  // the canonical fit instead of selecting one representative strike.
  const fittedMarkets = markets.filter((market) => fitConstraintByMarket.has(market.id));
  const holderSnapshot = aggregateSettlementHolderSnapshots(fittedMarkets);
  const tailSurface = tailSurfaceDto(row);
  const selectedCore = coreMatches ? core : null;
  const featuredMetrics = featuredMetricsDto(distribution, tailSurface, selectedCore, distributionShift, holderSnapshot);
  return {
    contract_version: DASHBOARD_CONTRACT_VERSION,
    metric_registry: DASHBOARD_METRICS,
    scope: { kind: 'exact_settlement', asset, series_id: seriesId, expires_at: row.expiresAt!.toISOString(), model_version: row.modelVersion },
    checked_at: new Date().toISOString(),
    research_identity: predictionIdentity(row.fitDiagnostics, row.expiresAt),
    as_of: row.observedAt.toISOString(),
    availability: {
      status: eligibility.usable ? 'available' : 'unavailable',
      reason_code: eligibility.reason,
      message: eligibility.usable ? 'Selected exact-settlement bundle' : 'Terminal probabilities are withheld: the fit contains touch/dip or unverified inputs, or fails quality checks. Raw market observations remain available.',
      components: {
        fitted_distribution: { status: eligibility.usable ? 'available' : 'unavailable', reason_code: eligibility.reason, observed_at: row.observedAt.toISOString() },
        fitted_levels: eligibility.usable && coreMatches ? { status: 'available', observed_at: core!.ts } : { status: 'unavailable', reason_code: 'snapshot_identity_mismatch' },
        raw_markets: { status: markets.length ? 'available' : 'unavailable', reason_code: markets.length ? null : 'no_open_markets_at_settlement' },
        holder_snapshot: holderSnapshot ? {
          status: holderSnapshot.freshness.status === 'fresh' ? 'available' : holderSnapshot.freshness.status,
          observed_at: holderSnapshot.captured_at,
          synced_at: holderSnapshot.synced_at,
          reason_code: holderSnapshot.freshness.reason_code,
        } : { status: 'unavailable', reason_code: 'no_synced_holder_data_at_settlement' },
      },
    },
    series_options: seriesOptions,
    distribution: eligibility.usable ? distribution : null,
    market_state: eligibility.usable ? marketStateDto(distribution) : null,
    tail_surface: eligibility.usable ? tailSurface : null,
    sentiment_core: eligibility.usable ? selectedCore : null,
    distribution_shift: eligibility.usable ? distributionShift : null,
    featured_metrics: eligibility.usable ? featuredMetrics : null,
    distribution_history: {
      asset, bucket: row.bucket, series_id: seriesId, expires_at: row.expiresAt!.toISOString(), model_version: row.modelVersion,
      points: historyRows.filter((r) => terminalEligibility(r.fitDiagnostics).usable).reverse().map(dto),
    },
    term_structure: termStructureDto(asset, allRows.filter((r) => terminalEligibility(r.fitDiagnostics).usable)),
    raw_markets: markets.map((market) => ({
      ...toMarketDto(market),
      selected_fit_input: fitConstraintByMarket.get(market.id) ?? null,
    })),
    raw_chain_provenance: {
      scope: 'exact_settlement',
      series_id: seriesId,
      expires_at: row.expiresAt!.toISOString(),
      fit_observed_at: row.observedAt.toISOString(),
      current_quotes_are_fit_inputs: false,
      current_quote_rule: 'Raw-chain executable quotes are the latest persisted market books and carry their own observed_at timestamps.',
      fit_input_rule: 'selected_fit_input is the immutable quote, transformation and weight persisted with the fitted snapshot.',
      fit_input_provenance: fitInputProvenance,
      unmatched_fit_input_market_ids: fitConstraints
        .filter((constraint: any) => !markets.some((market) => market.id === constraint.market_id))
        .map((constraint: any) => constraint.market_id),
    },
    holder_snapshot: holderSnapshot,
  };
}

export async function getExactDistributionShift(asset: string, selector: ExactSeriesSelector = {}) {
  const row = selectRow(asset, await latestRows(asset), selector);
  const key = selector.seriesId ?? selector.expiresAt ?? selector.bucket ?? 'headline';
  if (!row) throw new NotFoundError('Implied distribution series', `${asset}:${key}`);
  return exactDistributionShiftDto(row);
}

export async function getExactFeaturedMetrics(asset: string, selector: ExactSeriesSelector = {}) {
  const bundle = await getDashboardBundle(asset, selector, 1);
  if (!bundle.featured_metrics) throw new NotFoundError('Implied distribution series', selector.seriesId ?? selector.expiresAt ?? asset);
  return bundle.featured_metrics;
}

export function getDistributionSeries(asset: string, bucket?: ExpiryBucket) {
  return cached(`cache:implied-series:${asset}:${bucket ?? 'all'}`, TTL_SECONDS, async () => {
    const rows = (await latestRows(asset)).filter((row) => !bucket || row.bucket === bucket);
    if (!rows.length) throw new NotFoundError('Implied distribution series', `${asset}:${bucket ?? 'all'}`);
    return {
      asset,
      observed_at: rows[0]!.observedAt.toISOString(),
      selection_rule: 'one fit per exact settlement timestamp; no constraints are shared across expiries',
      series: rows.map(dto),
    };
  });
}

export async function getDistributionHistory(asset: string, selector: ExactSeriesSelector, limit: number) {
  const latest = selectRow(asset, await latestRows(asset), selector);
  const bucket = selector.bucket ?? latest?.bucket ?? 'daily';
  if (!latest) return { asset, bucket, series_id: selector.seriesId ?? null, expires_at: null, points: [] };
  const rows = await prisma.impliedDistributionSnapshot.findMany({
    where: { asset, bucket, expiresAt: latest.expiresAt, modelVersion: latest.modelVersion },
    orderBy: { observedAt: 'desc' },
    take: limit,
  });
  return { asset, bucket, series_id: latest.expiresAt ? `${asset}:${latest.expiresAt.getTime()}` : null, expires_at: latest.expiresAt?.toISOString() ?? null, model_version: latest.modelVersion, points: rows.filter((r) => terminalEligibility(r.fitDiagnostics).usable).reverse().map(dto) };
}

/**
 * Histories for every currently-live exact settlement. A series is deliberately
 * pinned to the model version that produced its latest point, preventing a
 * chart from joining observations whose fitting semantics differ.
 */
export async function getDistributionHistories(asset: string, limit: number) {
  const latest = await latestRows(asset);
  if (!latest.length) return { asset, observed_at: null, series: [] };

  const series = await Promise.all(latest.map(async (selected) => {
    const rows = await prisma.impliedDistributionSnapshot.findMany({
      where: {
        asset,
        expiresAt: selected.expiresAt,
        modelVersion: selected.modelVersion,
      },
      orderBy: { observedAt: 'desc' },
      take: limit,
    });
    return {
      series_id: selected.expiresAt ? `${asset}:${selected.expiresAt.getTime()}` : null,
      bucket: selected.bucket,
      expires_at: selected.expiresAt?.toISOString() ?? null,
      model_version: selected.modelVersion,
      points: rows.filter((r) => terminalEligibility(r.fitDiagnostics).usable).reverse().map(dto),
    };
  }));

  return {
    asset,
    observed_at: latest[0]!.observedAt.toISOString(),
    selection_rule: 'one history per currently-live exact settlement and model version',
    series,
  };
}
