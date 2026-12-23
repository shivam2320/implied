import { normalCdf, normalSurvivalStable } from '../analytics/sentimentCore/numeric.js';
import type { DensityComponent, OptionChain, OptionsDistribution, OptionQuote } from './types.js';
import { assessSpotReference } from './referencePrice.js';

export const OPTIONS_MODEL_VERSION = 'bl-positive-basis-v1';
const YEAR_MS = 365.25 * 86_400_000;
export const MAX_QUOTE_AGE_MS = 180_000;
const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)]!;

export function optionsCdf(price: number, components: DensityComponent[]): number {
  if (price <= 0) return 0;
  return sum(components.map((c) => c.weight * normalCdf((Math.log(price) - c.mu) / c.sigma)));
}

/** Direct survival evaluation avoids cancellation for small upper-tail probabilities. */
export function optionsSurvival(price: number, components: DensityComponent[]): number {
  if (price <= 0) return 1;
  return sum(components.map((c) => c.weight * normalSurvivalStable((Math.log(price) - c.mu) / c.sigma)));
}

export function optionsPdf(price: number, components: DensityComponent[]): number {
  if (price <= 0) return 0;
  return sum(components.map((c) => c.weight * Math.exp(-0.5 * ((Math.log(price) - c.mu) / c.sigma) ** 2) / (price * c.sigma * Math.sqrt(2 * Math.PI))));
}

/** C(K)=D E[(S-K)+]. Analytically, C''(K)/D is exactly optionsPdf(K). */
export function optionsCallPrice(strike: number, components: DensityComponent[], discount = 1): number {
  return discount * sum(components.map((c) => {
    const mean = Math.exp(c.mu + c.sigma ** 2 / 2);
    if (strike <= 0) return c.weight * (mean - strike);
    const d2 = (c.mu - Math.log(strike)) / c.sigma;
    return c.weight * (mean * normalCdf(d2 + c.sigma) - strike * normalCdf(d2));
  }));
}

function quantile(p: number, cs: DensityComponent[]): number {
  let lo = 0;
  let hi = Math.exp(Math.max(...cs.map((c) => c.mu + 10 * c.sigma)));
  for (let i = 0; i < 70; i++) {
    const mid = (lo + hi) / 2;
    if (optionsCdf(mid, cs) < p) lo = mid; else hi = mid;
  }
  return (lo + hi) / 2;
}

/** Euclidean projection onto nonnegative weights with unit total mass. */
function simplex(xs: number[]): number[] {
  const sorted = [...xs].sort((a, b) => b - a);
  let acc = 0, threshold = 0;
  for (let i = 0; i < sorted.length; i++) {
    acc += sorted[i]!;
    const t = (acc - 1) / (i + 1);
    if (sorted[i]! > t) threshold = t;
  }
  return xs.map((x) => Math.max(0, x - threshold));
}

function quoteRejection(q: OptionQuote, chain: OptionChain): string | null {
  if (![q.strike, q.bid, q.ask, q.observedAt].every(Number.isFinite) || q.strike <= 0) return 'invalid_quote';
  if (q.bid <= 0 || q.ask <= 0) return 'one_sided_quote';
  if (q.ask < q.bid) return 'crossed_quote';
  if (q.observedAt > chain.observedAt) return 'future_quote';
  if (chain.observedAt - q.observedAt > MAX_QUOTE_AGE_MS) return 'stale_quote';
  if ((q.ask - q.bid) / ((q.ask + q.bid) / 2) > 0.6) return 'wide_spread';
  return null;
}

function parityForward(quotes: OptionQuote[], spot: number, discount: number): number | null {
  const pairs = new Map<number, Partial<Record<'call' | 'put', number>>>();
  for (const q of quotes) {
    if (Math.abs(Math.log(q.strike / spot)) > 0.2) continue;
    const pair = pairs.get(q.strike) ?? {};
    pair[q.type] = (q.bid + q.ask) / 2;
    pairs.set(q.strike, pair);
  }
  const forwards = [...pairs].flatMap(([k, p]) => p.call != null && p.put != null ? [k + (p.call - p.put) / discount] : []);
  return forwards.length >= 3 ? median(forwards) : null;
}

/**
 * Smooth, positive density basis fitted to option premiums, rather than taking
 * unstable differences of raw prices. Nonnegative mixture weights make the call
 * curve decreasing and convex. BL differentiation is analytic; total mass is 1.
 * A final exponential tilt enforces E_Q[S_T]=F; quality gates use final prices.
 */
export function fitOptionsDistribution(chain: OptionChain): OptionsDistribution | null {
  return evaluateOptionsDistribution(chain).fit;
}

export interface OptionsFitDiagnostics {
  input_quotes: number;
  usable_quotes: number;
  otm_quotes: number;
  distinct_strikes: number;
  quote_rejections: Record<string, number>;
  oldest_quote_at: string | null;
  spot_reference_flags?: string[];
  rmse_usd?: number;
  spread_normalized_rmse?: number;
}
export interface OptionsFitResult {
  fit: OptionsDistribution | null;
  reason: 'invalid_chain' | 'no_usable_quotes' | 'invalid_forward' | 'insufficient_strike_coverage' | 'poor_fit' |
    'invalid_spot_reference' | 'future_spot_reference' | 'stale_spot_reference' | null;
  diagnostics: OptionsFitDiagnostics;
}

/** Same fitter, with explicit rejection evidence instead of an unexplained null. */
export function evaluateOptionsDistribution(chain: OptionChain): OptionsFitResult {
  const diagnostics: OptionsFitDiagnostics = { input_quotes: chain.quotes.length, usable_quotes: 0,
    otm_quotes: 0, distinct_strikes: 0, quote_rejections: {}, oldest_quote_at: null };
  const reject = (reason: OptionsFitResult['reason']): OptionsFitResult => ({ fit: null, reason, diagnostics });
  const { spot, discountFactor: discount } = chain;
  const tau = (chain.expiresAt - chain.observedAt) / YEAR_MS;
  if (!(spot > 0 && Number.isFinite(spot) && discount > 0 && discount <= 1.5 && tau > 0 && tau <= 3) ||
      !Number.isFinite(new Date(chain.observedAt).getTime()) || !Number.isFinite(new Date(chain.expiresAt).getTime())) return reject('invalid_chain');
  const spotReference = assessSpotReference(chain.spotReference, chain.source, chain.asset, chain.observedAt, chain.observedAt, MAX_QUOTE_AGE_MS);
  diagnostics.spot_reference_flags = spotReference.flags;
  if (!spotReference.usable) return reject(spotReference.flags.includes('invalid_spot_reference') ? 'invalid_spot_reference' :
    spotReference.flags.includes('future_spot_reference') ? 'future_spot_reference' : 'stale_spot_reference');
  const clean = chain.quotes.filter((q) => {
    const reason = quoteRejection(q, chain);
    if (reason) diagnostics.quote_rejections[reason] = (diagnostics.quote_rejections[reason] ?? 0) + 1;
    return reason === null;
  });
  diagnostics.usable_quotes = clean.length;
  if (!clean.length) return reject('no_usable_quotes');
  diagnostics.oldest_quote_at = new Date(Math.min(...clean.map((q) => q.observedAt))).toISOString();
  const forward = chain.forward ?? parityForward(clean, spot, discount);
  if (!forward || !Number.isFinite(forward) || Math.abs(Math.log(forward / spot)) > 0.5) return reject('invalid_forward');
  // Fit OTM options: deep intrinsic value otherwise overwhelms the tail signal.
  const quotes = clean.filter((q) => q.type === 'call' ? q.strike >= forward : q.strike <= forward);
  const strikes = [...new Set(quotes.map((q) => q.strike))].sort((a, b) => a - b);
  diagnostics.otm_quotes = quotes.length;
  diagnostics.distinct_strikes = strikes.length;
  if (strikes.length < 7 || quotes.filter((q) => q.strike < forward).length < 2 || quotes.filter((q) => q.strike > forward).length < 2) return reject('insufficient_strike_coverage');
  const minK = strikes[0]!, maxK = strikes[strikes.length - 1]!;
  const span = Math.max(0.12, Math.log(maxK / minK));
  const low = Math.min(Math.log(minK / forward), -0.05) - span * 0.5;
  const high = Math.max(Math.log(maxK / forward), 0.05) + span * 0.5;
  const n = 41, bandwidth = Math.max(0.008, (high - low) / (n - 1));
  // Basis means are in units of F; this keeps the solver scale invariant.
  const means = Array.from({ length: n }, (_, j) => Math.exp(low + j * (high - low) / (n - 1)));
  const basis = means.map((mean) => ({ mu: Math.log(mean) - bandwidth ** 2 / 2, sigma: bandwidth, weight: 1 }));
  const rows = quotes.map((q) => basis.map((c, j) => {
    const call = optionsCallPrice(q.strike / forward, [c]);
    return q.type === 'call' ? call : call - means[j]! + q.strike / forward;
  }));
  const target = quotes.map((q) => (q.bid + q.ask) / (2 * discount * forward));
  // Inverse spread weights, capped so a single narrow quote cannot own the fit.
  const rawWeights = quotes.map((q) => 1 / Math.max((q.ask - q.bid) / (discount * forward), 0.0005) ** 2);
  const cap = median(rawWeights) * 10;
  const total = sum(rawWeights.map((w) => Math.min(w, cap)));
  const weights = rawWeights.map((w) => Math.min(w, cap) / total);
  const hessian = means.map((m, j) => means.map((v, k) =>
    sum(rows.map((row, i) => weights[i]! * row[j]! * row[k]!)) + (m - 1) * (v - 1) + (j === k ? 1e-7 : 0)));
  const rhs = means.map((_, j) => sum(rows.map((row, i) => weights[i]! * row[j]! * target[i]!)));
  const step = 1 / Math.max(...hessian.map((row) => sum(row.map(Math.abs))));
  let w = simplex(means.map((m) => Math.exp(-0.5 * (Math.log(m) / Math.max(0.05, span / 3)) ** 2)));
  let y = [...w], t = 1;
  for (let iter = 0; iter < 2500; iter++) {
    const next = simplex(y.map((v, j) => v - step * (sum(hessian[j]!.map((h, k) => h * y[k]!)) - rhs[j]!)));
    const nextT = (1 + Math.sqrt(1 + 4 * t * t)) / 2;
    y = next.map((v, j) => v + (t - 1) / nextT * (v - w[j]!));
    w = next; t = nextT;
  }
  // Keep tiny support weights so the martingale projection remains feasible.
  w = w.map((v) => Math.max(v, 1e-12));
  const tilt = (lambda: number) => {
    const logs = w.map((v, j) => Math.log(v) + lambda * (means[j]! - 1));
    const max = Math.max(...logs);
    const exp = logs.map((v) => Math.exp(v - max)), z = sum(exp);
    return exp.map((v) => v / z);
  };
  let a = -1000, b = 1000;
  for (let i = 0; i < 70; i++) {
    const mid = (a + b) / 2;
    if (sum(tilt(mid).map((v, j) => v * means[j]!)) < 1) a = mid; else b = mid;
  }
  w = tilt((a + b) / 2);
  const components = basis.map((c, j) => ({ ...c, mu: c.mu + Math.log(forward), weight: w[j]! }));
  const errors = rows.map((row, i) => discount * forward * (sum(row.map((v, j) => v * w[j]!)) - target[i]!));
  const rmse = Math.sqrt(sum(errors.map((e) => e * e)) / errors.length);
  const spreadRmse = Math.sqrt(sum(errors.map((e, i) => (e / Math.max((quotes[i]!.ask - quotes[i]!.bid) / 2, forward * 0.0005)) ** 2)) / errors.length);
  if (Number.isFinite(rmse)) diagnostics.rmse_usd = rmse;
  if (Number.isFinite(spreadRmse)) diagnostics.spread_normalized_rmse = spreadRmse;
  if (!Number.isFinite(rmse) || !Number.isFinite(spreadRmse) || rmse / forward > 0.005 || spreadRmse > 3) return reject('poor_fit');
  const fit: OptionsDistribution = {
    source: chain.source, asset: chain.asset,
    series_id: `${OPTIONS_MODEL_VERSION}:${chain.source}:${chain.asset}:${chain.expiresAt}:${chain.settlementReference}`,
    observed_at: new Date(chain.observedAt).toISOString(), expires_at: new Date(chain.expiresAt).toISOString(),
    settlement_reference: chain.settlementReference, measure: 'risk_neutral', method: 'breeden_litzenberger',
    model_version: OPTIONS_MODEL_VERSION, spot, forward, discount_factor: discount,
    spot_reference: spotReference.reference,
    distribution: optionsDistributionSummary(components, spot),
    quality: {
      quote_count: quotes.length, strike_count: strikes.length, rejected_quotes: chain.quotes.length - clean.length,
      oldest_quote_at: new Date(Math.min(...quotes.map((q) => q.observedAt))).toISOString(),
      rmse_usd: rmse, spread_normalized_rmse: spreadRmse, strike_min: minK, strike_max: maxK,
      extrapolated_probability: optionsCdf(minK, components) + 1 - optionsCdf(maxK, components),
      forward_source: chain.forward == null ? 'put_call_parity' : 'exchange',
    },
    // Preserve ITM counterparts too: Delta's parity-derived forward must be auditable.
    inputs: clean,
    assumptions: ['USD risk-neutral terminal distribution; not a real-world forecast.',
      'Nonnegative smooth lognormal basis; density equals discounted call-price curvature.',
      'Tails outside quoted strikes depend on the fitted basis.',
      `Discount factor ${discount}; ${['derive','paradex'].includes(chain.source) ? 'exchange discount factor' : discount === 1 ? 'zero discount-rate convention' : 'configured annual USD rate'}.`,
      ...(chain.source === 'paradex' ? ['Settlement is the Paradex BTC-USD oracle 30-minute TWAP, paid in USDC; USD/USDC parity assumed.'] : []),
      ...(chain.source === 'derive' ? ['Settlement is the Derive BTC-USD 30-minute TWAP, paid in USDC; USD/USDC parity assumed.'] : []),
      'Exchange settlement indices and averaging windows may differ from prediction-market resolution.'],
  };
  return { fit, reason: null, diagnostics };
}

/** Render from validated parameters, never from unvalidated stored plotting points. */
export function optionsDistributionSummary(components: DensityComponent[], spot: number): OptionsDistribution['distribution'] {
  const plotLow = quantile(0.001, components), plotHigh = quantile(0.999, components);
  return {
    family: 'positive_lognormal_basis', components, median: quantile(0.5, components),
    p05: quantile(0.05, components), p95: quantile(0.95, components),
    p25: quantile(0.25, components), p75: quantile(0.75, components),
    probability_above_spot: optionsSurvival(spot, components),
    points: Array.from({ length: 241 }, (_, i) => {
      const price = plotLow + (plotHigh - plotLow) * i / 240;
      return { price, density: optionsPdf(price, components), cumulative: optionsCdf(price, components) };
    }),
  };
}
