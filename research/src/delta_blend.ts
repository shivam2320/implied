/**
 * research/ — RESEARCH COPY of marketDelta with a sticky-moneyness / sticky-strike blend.
 *
 * PRODUCTION marketDelta IS NOT MODIFIED. This is a test.
 *
 * WHAT THE BLEND IS
 * -----------------
 * Production's bump-and-reprice shifts BOTH mixture components by ln(1±bump): the whole
 * distribution rides with spot. That is sticky-moneyness -- the distribution of S_T/S_0
 * is invariant, so a 1% spot move slides the entire curve 1%.
 *
 * Sticky-strike is the opposite limit: the distribution stays anchored to absolute price
 * levels, so the quote at a fixed strike K does not move at all. Note what that means --
 * the fully sticky-strike delta is ZERO. So the literal one-parameter blend
 *     delta_blend(w) = w*delta_moneyness + (1-w)*0
 * is just a SCALAR rescaling of today's delta. It is implemented here (`deltaSlide`)
 * because it is the faithful reading of the hypothesis, but be clear about what testing
 * it can and cannot show: it can only ever succeed if the measured ratio is CONSTANT
 * across buckets. If the ratio varies, no single w exists and the blend is a relabelling
 * of the error, not an explanation of it.
 *
 * THE RICHER VERSION
 * ------------------
 * A blend that can change the SHAPE of delta across strikes -- and therefore could fix a
 * pattern that a scalar cannot -- lets the two components slide by DIFFERENT amounts:
 *     mu_calm -> mu_calm + wCalm*ln(1+-bump)      (the calm bell rides with spot)
 *     mu_wide -> mu_wide + wWide*ln(1+-bump)      (the big-move bell stays anchored)
 * (wCalm, wWide) = (1,1) is exactly production. (0,0) is fully sticky-strike. (1,0) says
 * the calm scenario is proportional ("BTC moves 1%") while the crash/melt-up scenario is
 * about absolute levels ("BTC hits $80k"), which is how those scenarios are actually
 * quoted and talked about.
 *
 * "Calm" vs "wide" is identified by sigma, not by index: the solver does not guarantee
 * component 1 is the narrow one.
 */
import { modelQuote } from '../../src/analytics/sentimentCore/distribution.js';
import { clamp, logit } from '../../src/analytics/sentimentCore/numeric.js';
import { defaultSentimentCoreConfig as CFG } from '../../src/analytics/sentimentCore/config.js';
import type { SentimentCoreConfig } from '../../src/analytics/sentimentCore/config.js';
import type { MarketConstraint, MixtureParams } from '../../src/analytics/sentimentCore/types.js';

/** Which component is the calm (narrow) one. */
export function calmIsFirst(p: MixtureParams): boolean {
  return p.sigma1 <= p.sigma2;
}

/**
 * Shift the calm component's mu by wCalm*d and the wide component's by wWide*d.
 * (1,1) reproduces production's `shift`; (0,0) leaves the distribution anchored.
 */
export function shiftBlend(p: MixtureParams, d: number, wCalm: number, wWide: number): MixtureParams {
  const calm1 = calmIsFirst(p);
  const d1 = calm1 ? wCalm * d : wWide * d;
  const d2 = calm1 ? wWide * d : wCalm * d;
  return { ...p, mu1: p.mu1 + d1, mu2: p.mu2 + d2 };
}

/**
 * Generalised bump-and-reprice. Units: probability per $ (matches production
 * `marketDelta`). (1,1) === production marketDelta.
 */
export function marketDeltaBlend(
  c: MarketConstraint,
  params: MixtureParams,
  spot: number,
  wCalm: number,
  wWide: number,
  cfg: SentimentCoreConfig = CFG,
): number {
  const bump = cfg.momentum.spotBump;
  const up = Math.log(1 + bump);
  const down = Math.log(1 - bump);
  const qUp = modelQuote(c, shiftBlend(params, up, wCalm, wWide));
  const qDown = modelQuote(c, shiftBlend(params, down, wCalm, wWide));
  return (qUp - qDown) / (2 * bump * spot);
}

/** Same, in logit space. Units: logit per $ (matches production `marketDeltaLogit`). */
export function marketDeltaLogitBlend(
  c: MarketConstraint,
  params: MixtureParams,
  spot: number,
  wCalm: number,
  wWide: number,
  cfg: SentimentCoreConfig = CFG,
): number {
  const bump = cfg.momentum.spotBump;
  const eps = cfg.debias.logitEps;
  const up = Math.log(1 + bump);
  const down = Math.log(1 - bump);
  const lUp = logit(clamp(modelQuote(c, shiftBlend(params, up, wCalm, wWide)), eps, 1 - eps));
  const lDown = logit(clamp(modelQuote(c, shiftBlend(params, down, wCalm, wWide)), eps, 1 - eps));
  return (lUp - lDown) / (2 * bump * spot);
}

/**
 * The literal one-parameter slide blend: the whole distribution moves a fraction w of
 * the way. Equals marketDeltaBlend(w, w).
 */
export function deltaSlide(
  c: MarketConstraint,
  params: MixtureParams,
  spot: number,
  w: number,
  cfg: SentimentCoreConfig = CFG,
): number {
  return marketDeltaBlend(c, params, spot, w, w, cfg);
}
