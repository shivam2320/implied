/**
 * Pipeline orchestrator — wires Modules 1→5 for one asset at one instant.
 *
 * Strict no-look-ahead (cross-cutting req #6): every reader is queried with the
 * explicit `nowMs`, the momentum bar compares against the *previous* persisted
 * mids/spot, and all state advances only forward. A backtest harness can therefore
 * replay historical books through this identical function.
 */
import { logger } from '../../lib/logger.js';
import type { SentimentCoreConfig } from './config.js';
import { defaultSentimentCoreConfig, IMPLIED_MODEL_VERSION } from './config.js';
import type { ExpiryBucket, MarketConstraint } from './types.js';
import type { RawMarket, SpotReader, VolReader, RealizedVolReader } from './sources.js';
import { buildConstraints } from './marketInputs.js';
import { applyDebias } from './debias.js';
import { fitBucket, isFitUsable } from './distribution.js';
import { marketDelta, marketExactSpotMove, marketExactSpotTimeMove, barAggregate, updateMomentum, momentumOutput, type MarketBarEntry } from './momentum.js';
import { assembleBucketOutput, computeScore, pickHeadline, type SentimentCoreOutput } from './score.js';
import { computeBucketVolatility, initVolBucketState, type VolatilityOutput } from './volatility.js';
import { computeBucketLevels, type LevelsOutput } from './levels.js';
import { bootstrapFitUncertainty } from './uncertainty.js';
import { getAssetState, type AssetState, type SentimentCoreState } from './persistence.js';

const ALL_BUCKETS: ExpiryBucket[] = ['daily', 'weekly', 'monthly', 'longer'];
const DAY_MS = 86_400_000;
const exactSeriesKey = (bucket: ExpiryBucket, expiryMs: number) => `${IMPLIED_MODEL_VERSION}:${bucket}:${expiryMs}`;

export interface RunAssetInput {
  asset: string;
  rawMarkets: RawMarket[];
  nowMs: number;
  spotReader: SpotReader;
  volReader: VolReader;
  realizedVolReader?: RealizedVolReader;
  state: SentimentCoreState;
  cfg?: SentimentCoreConfig;
}

export interface RunAssetResult {
  outputs: SentimentCoreOutput[]; // one per bucket (never omitted)
  seriesOutputs: SentimentCoreOutput[]; // every fitted exact-settlement series
  headline: SentimentCoreOutput | null;
  volatility: VolatilityOutput[]; // one per bucket (never omitted)
  levels: LevelsOutput[]; // support/resistance, one per bucket (stateless)
  seriesLevels: LevelsOutput[]; // one per exact settlement; canonical selector source
  spot: number | null; // spot used for this cycle (x-axis anchor for the distribution curve)
  state: SentimentCoreState; // advanced (persist this)
}

/** Resolve σ_ref: options IV → realized vol → configured fallback. */
function resolveSigmaRef(
  input: RunAssetInput,
  tauYears: number,
  cfg: SentimentCoreConfig,
): number {
  const iv = input.volReader.atmIv(input.asset, tauYears, input.nowMs);
  if (iv != null && iv > 0) return iv;
  const rv = input.realizedVolReader?.realizedVol(input.asset, input.nowMs);
  if (rv != null && rv > 0) return rv;
  return cfg.fit.fallbackAnnualVol;
}

export function runAsset(input: RunAssetInput): RunAssetResult {
  const cfg = input.cfg ?? defaultSentimentCoreConfig;
  const { asset, nowMs } = input;
  const prior = getAssetState(input.state, asset);
  const spot = input.spotReader.spotAt(asset, nowMs);

  // Without spot we cannot classify strikes; return empty buckets, state untouched.
  if (spot == null || spot <= 0) {
    return { outputs: emptyOutputs(asset, nowMs), seriesOutputs: [], headline: null, volatility: [], levels: [], seriesLevels: [], spot: null, state: input.state };
  }

  // Module 1 → 3: constraints, debiased.
  const constraints = buildConstraints({ asset, spot, rawMarkets: input.rawMarkets, nowMs, cfg })
    .filter(constraint => ['ABOVE', 'RANGE', 'UP_DOWN'].includes(constraint.kind));
  // Canonical terminal curves cannot use touch/dip quotes, even when their
  // expiry matches. Keep those raw observations outside this terminal fitter.
  // This service consumes Polymarket crypto markets, so bind the same
  // platform/category table used by Sozu's calibrated debias model.
  const debiased = applyDebias(constraints, 'polymarket', 'crypto', cfg);

  const byBucket = new Map<ExpiryBucket, MarketConstraint[]>();
  for (const b of ALL_BUCKETS) byBucket.set(b, []);
  for (const c of debiased) byBucket.get(c.expiryBucket)!.push(c);

  // Exact settlement is the statistical object. Broad buckets are retained only
  // for navigation and headline selection; constraints from different expiries
  // are never passed to the same terminal-distribution fit.
  const series = new Map<string, { key: string; bucket: ExpiryBucket; expiryMs: number; cons: MarketConstraint[] }>();
  for (const c of debiased) {
    const expiryMs = c.expiryMs ?? Math.round(nowMs + c.tauHours * 3_600_000);
    const key = exactSeriesKey(c.expiryBucket, expiryMs);
    const group = series.get(key) ?? { key, bucket: c.expiryBucket, expiryMs, cons: [] };
    group.cons.push(c);
    series.set(key, group);
  }

  // Module 2: fit each exact series. Warm starts are series-specific so a newly
  // selected expiry never inherits parameters from a different terminal event.
  const fitsBySeries = new Map<string, ReturnType<typeof fitBucket>>();
  const usableFitsBySeries = new Map<string, ReturnType<typeof fitBucket>>();
  const warmParams: AssetState['warmParams'] = { ...prior.warmParams };
  const warmParamsBySeries: AssetState['warmParamsBySeries'] = { ...prior.warmParamsBySeries };
  for (const group of series.values()) {
    const { key, bucket: b, cons, expiryMs } = group;
    const tau = cons.reduce((a, c) => a + c.tauYears, 0) / cons.length;
    const sigmaRef = resolveSigmaRef(input, tau, cfg);
    const fit = fitBucket({ spot, constraints: cons, sigmaRef, warmStart: prior.warmParamsBySeries[key] ?? null, cfg });
    fitsBySeries.set(key, fit);
    const usableFit = isFitUsable(fit) ? fit : null;
    if (usableFit) usableFit.estimatorUncertainty = bootstrapFitUncertainty({ spot, constraints: cons, sigmaRef, fit: usableFit, cfg });
    usableFitsBySeries.set(key, usableFit);
    if (usableFit) {
      warmParamsBySeries[key] = usableFit.params;
      logger.info(
        { asset, bucket: b, expiresAt: new Date(expiryMs).toISOString(), nMarkets: usableFit.nMarkets, fitRmse: usableFit.fitRmse, iterations: usableFit.iterations, wallMs: usableFit.solveMs },
        'sentiment-core exact-series refit',
      );
    } else if (fit) {
      logger.warn(
        { asset, bucket: b, expiresAt: new Date(expiryMs).toISOString(), nMarkets: fit.nMarkets, fitRmse: fit.fitRmse, diagnostics: fit.diagnostics },
        'sentiment-core exact-series fit rejected by identification/quality gate',
      );
    }
  }

  // The bucket summary is the earliest exact settlement with a valid fit. This
  // deterministic rule keeps headline horizons intuitive while the series API
  // exposes every valid fit without collapsing them.
  const primaryByBucket = new Map<ExpiryBucket, { key: string; bucket: ExpiryBucket; expiryMs: number; cons: MarketConstraint[] }>();
  for (const b of ALL_BUCKETS) {
    const candidates = [...series.values()]
      .filter((g) => g.bucket === b && usableFitsBySeries.get(g.key) != null)
      .sort((a, z) => a.expiryMs - z.expiryMs || z.cons.reduce((n, c) => n + c.weight, 0) - a.cons.reduce((n, c) => n + c.weight, 0));
    if (candidates[0]) {
      primaryByBucket.set(b, candidates[0]);
      warmParams[b] = usableFitsBySeries.get(candidates[0].key)!.params;
    }
  }

  // Module 4: one momentum bar vs the previous persisted mids/spot.
  const dS = prior.prevSpot == null ? 0 : spot - prior.prevSpot;
  const elapsedHours = prior.momentum.lastBarMs == null
    ? 0
    : Math.max(0, (nowMs - prior.momentum.lastBarMs) / 3_600_000);
  const entries: MarketBarEntry[] = [];
  const newPrevMids: Record<string, number> = {};
  for (const c of debiased) {
    newPrevMids[c.marketId] = c.pDebiased;
    const expiryMs = c.expiryMs ?? Math.round(nowMs + c.tauHours * 3_600_000);
    const fit = usableFitsBySeries.get(exactSeriesKey(c.expiryBucket, expiryMs));
    const previousFit = prior.warmParamsBySeries[exactSeriesKey(c.expiryBucket, expiryMs)];
    const prevMid = prior.prevMids[c.marketId];
    if (!fit || prevMid == null) continue; // no baseline → no bar contribution
    const useExact = cfg.momentum.residualMethod === 'exact_previous_fit' &&
      previousFit != null && prior.prevSpot != null && prior.prevSpot > 0;
    const useTimeCounterfactual = useExact &&
      cfg.momentum.timeCounterfactual === 'frozen_diffusion' && elapsedHours > 0;
    entries.push({
      weight: c.weight,
      tauHours: c.tauHours,
      bullishSign: c.bullishSign,
      deltaI: marketDelta(c, fit.params, spot, cfg),
      ...(useExact ? {
        mechanicalMove: useTimeCounterfactual
          ? marketExactSpotTimeMove(
            c, previousFit, prior.prevSpot!, spot,
            c.tauHours + elapsedHours, c.tauHours,
          )
          : marketExactSpotMove(c, previousFit, prior.prevSpot!, spot, cfg),
      } : {}),
      dP: c.pDebiased - prevMid,
      dS,
    });
  }
  const agg = barAggregate(entries, cfg);
  const momentum = updateMomentum(prior.momentum, nowMs, agg, cfg);
  const mo = momentumOutput(momentum, cfg);

  // Module 5: assemble outputs; advance pre-tanh history for buckets with a fit.
  const preTanhHistory: AssetState['preTanhHistory'] = { ...prior.preTanhHistory };
  const preTanhHistoryBySeries: AssetState['preTanhHistoryBySeries'] = { ...prior.preTanhHistoryBySeries };
  const seriesOutputs: SentimentCoreOutput[] = [...series.values()].sort((a, b) => a.expiryMs - b.expiryMs).map((group) => {
    const candidate = fitsBySeries.get(group.key) ?? null;
    const fit = usableFitsBySeries.get(group.key) ?? null;
    const history = prior.preTanhHistoryBySeries[group.key] ?? [];
    const out = assembleBucketOutput({
      asset,
      bucket: group.bucket,
      fit,
      fitCandidate: candidate,
      momentumZ: mo.momentumZ,
      repricingTotal: mo.repricingTotal,
      acceleration: mo.acceleration,
      constraints: group.cons,
      bucketMarketCount: byBucket.get(group.bucket)!.length,
      history,
      nowMs,
      cfg,
    });
    if (fit) {
      const { linear } = computeScore(fit.bias, mo.momentumZ, cfg);
      const cutoff = nowMs - cfg.score.changeHistoryDays * DAY_MS;
      preTanhHistoryBySeries[group.key] = [...history, { t: nowMs, linear }].filter((p) => p.t >= cutoff);
    }
    return out;
  });

  const outputs: SentimentCoreOutput[] = ALL_BUCKETS.map((b) => {
    const primary = primaryByBucket.get(b);
    if (!primary) return emptyOutputs(asset, nowMs).find((x) => x.bucket === b)!;
    const out = seriesOutputs.find((x) => x.series_id === `${asset}:${primary.expiryMs}`)!;
    preTanhHistory[b] = preTanhHistoryBySeries[primary.key] ?? [];
    return out;
  });

  // Volatility (v2): per-bucket, reading the same fits + debiased mids + delta
  // machinery. Advances its own per-bucket state (prev logits, EWMAs, histories).
  const volState: AssetState['volatility'] = { ...prior.volatility };
  const volatilityBySeries: AssetState['volatilityBySeries'] = { ...prior.volatilityBySeries };
  const volatility: VolatilityOutput[] = ALL_BUCKETS.map((b) => {
    const primary = primaryByBucket.get(b);
    const cons = primary?.cons ?? [];
    const st = primary ? (prior.volatilityBySeries[primary.key] ?? initVolBucketState()) : initVolBucketState();
    const { output, state: nextVol } = computeBucketVolatility({
      bucket: b,
      fit: primary ? (usableFitsBySeries.get(primary.key) ?? null) : null,
      cons,
      spot,
      dS,
      depthUsd: cons.reduce((a, c) => a + c.depthUsd, 0),
      volume24hUsd: cons.reduce((a, c) => a + c.oiUsd, 0), // OI proxies 24h volume on degraded inputs
      state: st,
      nowMs,
      cfg,
    });
    volState[b] = nextVol;
    if (primary) volatilityBySeries[primary.key] = nextVol;
    return output;
  });

  // Support & resistance (v2): per-bucket, stateless — reads the same debiased
  // constraints + fit, groups by expiry internally.
  const seriesLevels: LevelsOutput[] = [...series.values()].map((group) => ({
    ...computeBucketLevels({ bucket: group.cons[0]!.expiryBucket, cons: group.cons, fit: usableFitsBySeries.get(group.key) ?? null, spot, nowMs, cfg }),
    series_id: `${asset}:${group.expiryMs}`,
  }));
  const levels: LevelsOutput[] = ALL_BUCKETS.map((b) => {
    const primary = primaryByBucket.get(b);
    return primary
      ? seriesLevels.find((level) => level.series_id === `${asset}:${primary.expiryMs}`)!
      : computeBucketLevels({ bucket: b, cons: [], fit: null, spot, nowMs, cfg });
  });

  // Settled series cannot be fitted again. Do not carry their histories forever
  // in the Redis warm-state document.
  for (const entries of [warmParamsBySeries, preTanhHistoryBySeries, volatilityBySeries]) {
    for (const key of Object.keys(entries)) {
      const expiry = Number(key.slice(key.lastIndexOf(':') + 1));
      if (!key.startsWith(`${IMPLIED_MODEL_VERSION}:`) || !Number.isFinite(expiry) || expiry <= nowMs) delete entries[key];
    }
  }
  const nextAssetState: AssetState = {
    warmParams,
    preTanhHistory,
    momentum,
    volatility: volState,
    warmParamsBySeries,
    preTanhHistoryBySeries,
    volatilityBySeries,
    prevMids: newPrevMids,
    prevSpot: spot,
  };
  const state: SentimentCoreState = {
    ...input.state,
    assets: { ...(input.state.assets ?? {}), [asset]: nextAssetState },
  };

  return { outputs, seriesOutputs, headline: pickHeadline(outputs), volatility, levels, seriesLevels, spot, state };
}

function emptyOutputs(asset: string, nowMs: number): SentimentCoreOutput[] {
  return ALL_BUCKETS.map((bucket) => ({
    asset,
    bucket,
    series_id: null,
    expires_at: null,
    bucket_market_count: 0,
    score: null,
    label: null,
    bias: null,
    drift: null,
    skew5: null,
    momentum_z: 0,
    repricing_total: 0,
    acceleration: 0,
    conviction: 0,
    fit_rmse: null,
    n_markets: 0,
    fit_diagnostics: null,
    estimator_uncertainty: null,
    coverage: null,
    dispersion_gap: null,
    dislocations: [],
    input_provenance: { source: 'polymarket_clob', observed_at: new Date(nowMs).toISOString(), constraint_count: 0, constraints: [] },
    changes: { '1h': null, '4h': null, '24h': null, trend_strength: 0 },
    distribution: null,
    ts: new Date(nowMs).toISOString(),
  }));
}
