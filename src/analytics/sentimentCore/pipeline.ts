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
import { defaultSentimentCoreConfig } from './config.js';
import type { ExpiryBucket, MarketConstraint } from './types.js';
import type { RawMarket, SpotReader, VolReader, RealizedVolReader } from './sources.js';
import { buildConstraints } from './marketInputs.js';
import { applyDebias, calibrateDebias, coldDebiasParams, type YieldSample, type ResolvedSample } from './debias.js';
import { fitBucket } from './distribution.js';
import { marketDelta, barAggregate, updateMomentum, momentumOutput, type MarketBarEntry } from './momentum.js';
import { assembleBucketOutput, computeScore, pickHeadline, type SentimentCoreOutput } from './score.js';
import { computeBucketVolatility, initVolBucketState, type VolatilityOutput } from './volatility.js';
import { computeBucketLevels, type LevelsOutput } from './levels.js';
import { getAssetState, type AssetState, type SentimentCoreState } from './persistence.js';

const ALL_BUCKETS: ExpiryBucket[] = ['daily', 'weekly', 'monthly', 'longer'];
const DAY_MS = 86_400_000;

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
  headline: SentimentCoreOutput | null;
  volatility: VolatilityOutput[]; // one per bucket (never omitted)
  levels: LevelsOutput[]; // support/resistance, one per bucket (stateless)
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
    return { outputs: emptyOutputs(asset, nowMs), headline: null, volatility: [], levels: [], spot: null, state: input.state };
  }

  // Module 1 → 3: constraints, debiased.
  const constraints = buildConstraints({ asset, spot, rawMarkets: input.rawMarkets, nowMs, cfg });
  const debiased = applyDebias(constraints, input.state.debias ?? coldDebiasParams(cfg), cfg);

  const byBucket = new Map<ExpiryBucket, MarketConstraint[]>();
  for (const b of ALL_BUCKETS) byBucket.set(b, []);
  for (const c of debiased) byBucket.get(c.expiryBucket)!.push(c);

  // Module 2: fit each bucket (warm-started), collecting logs.
  const fits = new Map<ExpiryBucket, ReturnType<typeof fitBucket>>();
  const warmParams: AssetState['warmParams'] = { ...prior.warmParams };
  for (const b of ALL_BUCKETS) {
    const cons = byBucket.get(b)!;
    if (cons.length < 2) {
      fits.set(b, null);
      continue;
    }
    const tau = cons.reduce((a, c) => a + c.tauYears, 0) / cons.length;
    const sigmaRef = resolveSigmaRef(input, tau, cfg);
    const fit = fitBucket({ spot, constraints: cons, sigmaRef, warmStart: prior.warmParams[b] ?? null, cfg });
    fits.set(b, fit);
    if (fit) {
      warmParams[b] = fit.params;
      logger.info(
        { asset, bucket: b, nMarkets: fit.nMarkets, fitRmse: fit.fitRmse, iterations: fit.iterations, wallMs: fit.solveMs },
        'sentiment-core refit',
      );
    }
  }

  // Module 4: one momentum bar vs the previous persisted mids/spot.
  const dS = prior.prevSpot == null ? 0 : spot - prior.prevSpot;
  const entries: MarketBarEntry[] = [];
  const newPrevMids: Record<string, number> = {};
  for (const c of debiased) {
    newPrevMids[c.marketId] = c.pDebiased;
    const fit = fits.get(c.expiryBucket);
    const prevMid = prior.prevMids[c.marketId];
    if (!fit || prevMid == null) continue; // no baseline → no bar contribution
    entries.push({
      weight: c.weight,
      tauHours: c.tauHours,
      bullishSign: c.bullishSign,
      deltaI: marketDelta(c, fit.params, spot, cfg),
      dP: c.pDebiased - prevMid,
      dS,
    });
  }
  const agg = barAggregate(entries, cfg);
  const momentum = updateMomentum(prior.momentum, nowMs, agg, cfg);
  const mo = momentumOutput(momentum, cfg);

  // Module 5: assemble outputs; advance pre-tanh history for buckets with a fit.
  const preTanhHistory: AssetState['preTanhHistory'] = { ...prior.preTanhHistory };
  const outputs: SentimentCoreOutput[] = ALL_BUCKETS.map((b) => {
    const fit = fits.get(b) ?? null;
    const cons = byBucket.get(b)!;
    const history = prior.preTanhHistory[b] ?? [];
    const out = assembleBucketOutput({
      asset,
      bucket: b,
      fit,
      momentumZ: mo.momentumZ,
      repricingTotal: mo.repricingTotal,
      acceleration: mo.acceleration,
      constraints: cons,
      history,
      nowMs,
      cfg,
    });
    if (fit) {
      const { linear } = computeScore(fit.bias, mo.momentumZ, cfg);
      const cutoff = nowMs - cfg.score.changeHistoryDays * DAY_MS;
      preTanhHistory[b] = [...history, { t: nowMs, linear }].filter((p) => p.t >= cutoff);
    }
    return out;
  });

  // Volatility (v2): per-bucket, reading the same fits + debiased mids + delta
  // machinery. Advances its own per-bucket state (prev logits, EWMAs, histories).
  const volState: AssetState['volatility'] = { ...prior.volatility };
  const volatility: VolatilityOutput[] = ALL_BUCKETS.map((b) => {
    const cons = byBucket.get(b)!;
    const st = prior.volatility[b] ?? initVolBucketState();
    const { output, state: nextVol } = computeBucketVolatility({
      bucket: b,
      fit: fits.get(b) ?? null,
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
    return output;
  });

  // Support & resistance (v2): per-bucket, stateless — reads the same debiased
  // constraints + fit, groups by expiry internally.
  const levels: LevelsOutput[] = ALL_BUCKETS.map((b) =>
    computeBucketLevels({ bucket: b, cons: byBucket.get(b)!, fit: fits.get(b) ?? null, spot, nowMs, cfg }),
  );

  const nextAssetState: AssetState = {
    warmParams,
    preTanhHistory,
    momentum,
    volatility: volState,
    prevMids: newPrevMids,
    prevSpot: spot,
  };
  const state: SentimentCoreState = {
    ...input.state,
    assets: { ...input.state.assets, [asset]: nextAssetState },
  };

  return { outputs, headline: pickHeadline(outputs), volatility, levels, spot, state };
}

function emptyOutputs(asset: string, nowMs: number): SentimentCoreOutput[] {
  return ALL_BUCKETS.map((bucket) => ({
    asset,
    bucket,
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
    coverage: null,
    deribit_divergence: null,
    dislocations: [],
    changes: { '1h': null, '4h': null, '24h': null, trend_strength: 0 },
    distribution: null,
    ts: new Date(nowMs).toISOString(),
  }));
}

// ─── Debias-model refresh (daily / monthly offline job) ──────────────────────────

/**
 * Recalibrate the single log-odds expansion from the near-certainty universe
 * (β1 / capital cost, daily) and resolved history (α, β0 / favorite-longshot,
 * monthly). Each part independently falls back to cold-start on thin data.
 */
export function updateDebias(
  state: SentimentCoreState,
  nearCertainty: YieldSample[],
  resolved: ResolvedSample[],
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): SentimentCoreState {
  return { ...state, debias: calibrateDebias(nearCertainty, resolved, cfg) };
}
