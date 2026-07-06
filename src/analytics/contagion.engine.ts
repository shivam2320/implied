import { linregSlope, pearson } from './math.js';

/**
 * Cross-Asset Contagion Engine
 * ────────────────────────────
 * Measures how each asset moves relative to a base asset (default BTC), so a
 * macro shock priced in one place can be propagated to its likely victims:
 *
 *   beta(asset)        = cov(retAsset, retBase) / var(retBase)   (OLS slope)
 *   correlation(asset) = Pearson(retAsset, retBase)
 *
 * Beta > 1 ⇒ amplifies the base's moves; < 1 ⇒ dampens; negative ⇒ inverse.
 * Pure & deterministic: a function of the aligned return series only (the service
 * layer handles sourcing + time-alignment of `PriceTick`s).
 */

export interface ContagionLink {
  asset: string;
  beta: number;
  correlation: number;
  sampleSize: number;
}

export interface ContagionResult {
  base: string;
  links: ContagionLink[];
  sampleSize: number; // aligned return observations
}

/**
 * @param base    the reference asset
 * @param returns asset → index-aligned return series (all same length, same time buckets)
 */
export function computeContagion(base: string, returns: Record<string, number[]>): ContagionResult {
  const baseReturns = returns[base] ?? [];
  const n = baseReturns.length;

  const links: ContagionLink[] = [];
  for (const [asset, series] of Object.entries(returns)) {
    if (asset === base) continue;
    const len = Math.min(n, series.length);
    if (len < 3) {
      links.push({ asset, beta: 0, correlation: 0, sampleSize: len });
      continue;
    }
    const b = baseReturns.slice(0, len);
    const a = series.slice(0, len);
    // beta = slope of asset returns regressed on base returns.
    const beta = linregSlope(b, a);
    links.push({
      asset,
      beta: round3(beta),
      correlation: round3(pearson(b, a)),
      sampleSize: len,
    });
  }

  links.sort((x, y) => Math.abs(y.beta) - Math.abs(x.beta));
  return { base, links, sampleSize: n };
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
