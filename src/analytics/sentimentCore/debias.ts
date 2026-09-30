/**
 * Platform/category/tenor debiasing, kept numerically aligned with
 * `@sozu/implied-core`.
 *
 *   logit(p_debiased) = beta * logit(p_market)
 *
 * Alpha is deliberately fixed at zero so complementary outcomes remain
 * complementary after correction. Beta is selected from the same published and
 * locally validated lookup table used by Sozu.
 */
import type { SentimentCoreConfig } from './config.js';
import { defaultSentimentCoreConfig } from './config.js';
import { clamp, logit, sigmoid } from './numeric.js';
import type { MarketConstraint } from './types.js';

export type DebiasPlatform = 'polymarket' | 'kalshi';
export type DebiasCategory = 'crypto' | 'politics';
export type TenorBin =
  | '0-1h'
  | '1-3h'
  | '3-6h'
  | '6-12h'
  | '12-24h'
  | '24-48h'
  | '2d-1w'
  | '1w-1mo'
  | '1mo+';
export type BetaSource = 'own_fit' | 'paper';
export type DebiasCaveat =
  | 'timestamp-noise'
  | 'election-artifact'
  | 'simpson'
  | 'invalid-input'
  | 'unknown-category';

interface BetaCell {
  beta: number;
  source: BetaSource;
  validated: boolean;
  caveat?: DebiasCaveat;
}

const HOURS_PER_WEEK = 24 * 7;
const HOURS_PER_MONTH = 24 * 30;
const TENOR_BIN_BOUNDS: ReadonlyArray<readonly [TenorBin, number]> = [
  ['0-1h', 1],
  ['1-3h', 3],
  ['3-6h', 6],
  ['6-12h', 12],
  ['12-24h', 24],
  ['24-48h', 48],
  ['2d-1w', HOURS_PER_WEEK],
  ['1w-1mo', HOURS_PER_MONTH],
  ['1mo+', Number.POSITIVE_INFINITY],
];

export function tenorBinFor(tauHours: number): TenorBin {
  const hours = Math.max(0, tauHours);
  for (const [bin, upperBound] of TENOR_BIN_BOUNDS) {
    if (hours < upperBound) return bin;
  }
  return '1mo+';
}

const ownFit = (beta: number): BetaCell => ({ beta, source: 'own_fit', validated: true });
const paper = (beta: number): BetaCell => ({ beta, source: 'paper', validated: false });
const flagged = (beta: number, caveat: DebiasCaveat): BetaCell => ({
  beta,
  source: 'paper',
  validated: false,
  caveat,
});
const neutralized = (caveat: DebiasCaveat): BetaCell => ({
  beta: 1,
  source: 'paper',
  validated: false,
  caveat,
});

const BETA_TABLE: Record<DebiasPlatform, Record<DebiasCategory, Record<TenorBin, BetaCell>>> = {
  polymarket: {
    crypto: {
      '0-1h': neutralized('timestamp-noise'),
      '1-3h': neutralized('timestamp-noise'),
      '3-6h': ownFit(0.97),
      '6-12h': ownFit(0.99),
      '12-24h': ownFit(1.11),
      '24-48h': ownFit(1.09),
      '2d-1w': ownFit(0.99),
      '1w-1mo': ownFit(1.16),
      '1mo+': paper(1.07),
    },
    politics: {
      '0-1h': neutralized('timestamp-noise'),
      '1-3h': neutralized('timestamp-noise'),
      '3-6h': paper(1.51),
      '6-12h': paper(1.22),
      '12-24h': paper(1.39),
      '24-48h': paper(1.2),
      '2d-1w': flagged(2.08, 'election-artifact'),
      '1w-1mo': paper(1.67),
      '1mo+': paper(1.08),
    },
  },
  kalshi: {
    crypto: {
      '0-1h': paper(0.99),
      '1-3h': paper(1.01),
      '3-6h': paper(1.07),
      '6-12h': paper(1.01),
      '12-24h': paper(1.01),
      '24-48h': paper(1.21),
      '2d-1w': paper(1.12),
      '1w-1mo': paper(1.09),
      '1mo+': paper(1.36),
    },
    politics: {
      '0-1h': paper(1.34),
      '1-3h': flagged(0.93, 'simpson'),
      '3-6h': paper(1.32),
      '6-12h': paper(1.55),
      '12-24h': paper(1.48),
      '24-48h': paper(1.52),
      '2d-1w': paper(1.83),
      '1w-1mo': paper(1.83),
      '1mo+': paper(1.73),
    },
  },
};

const IDENTITY_CELL: BetaCell = { beta: 1, source: 'paper', validated: false };

export interface DebiasRequest {
  platform: DebiasPlatform;
  category: DebiasCategory | (string & {});
  pMarket: number;
  tauHours: number;
  cfg?: SentimentCoreConfig;
}

export interface DebiasResult {
  pDebiased: number;
  beta: number;
  source: BetaSource;
  validated: boolean;
  caveat?: DebiasCaveat;
  tenorBin: TenorBin | null;
}

const warnedKeys = new Set<string>();

function warnOnce(key: string, message: string): void {
  if (warnedKeys.has(key)) return;
  warnedKeys.add(key);
  console.warn(message);
}

export function resetDebiasWarnings(): void {
  warnedKeys.clear();
}

function isKnownCategory(category: string): category is DebiasCategory {
  return category === 'crypto' || category === 'politics';
}

function applyBeta(p: number, beta: number, cfg: SentimentCoreConfig): number {
  // This exact short circuit is load-bearing: beta=1 is a bit-for-bit pass-through
  // and must not silently clamp an otherwise valid venue quote.
  if (beta === 1) return p;
  const eps = cfg.debias.logitEps;
  const rescaled = sigmoid(beta * logit(clamp(p, eps, 1 - eps)));
  return clamp(rescaled, cfg.debias.pCapLow, cfg.debias.pCapHigh);
}

export function debias(params: DebiasRequest): DebiasResult {
  const cfg = params.cfg ?? defaultSentimentCoreConfig;
  const { platform, category, pMarket, tauHours } = params;

  if (!Number.isFinite(pMarket) || !Number.isFinite(tauHours)) {
    warnOnce(
      `invalid-input:${platform}:${category}`,
      `debias: non-finite input for ${platform}/${category}; returning the market price unchanged.`,
    );
    return { ...IDENTITY_CELL, pDebiased: pMarket, caveat: 'invalid-input', tenorBin: null };
  }
  if (!isKnownCategory(category)) {
    warnOnce(
      `unknown-category:${platform}:${category}`,
      `debias: no beta table for category "${category}" on ${platform}; returning the market price unchanged.`,
    );
    return { ...IDENTITY_CELL, pDebiased: pMarket, caveat: 'unknown-category', tenorBin: null };
  }

  const tenorBin = tenorBinFor(tauHours);
  const cell = BETA_TABLE[platform][category][tenorBin];
  return {
    pDebiased: applyBeta(pMarket, cell.beta, cfg),
    beta: cell.beta,
    source: cell.source,
    validated: cell.validated,
    ...(cell.caveat === undefined ? {} : { caveat: cell.caveat }),
    tenorBin,
  };
}

/** Apply Sozu's table-driven model to a constraint set without changing pRaw. */
export function applyDebias(
  constraints: MarketConstraint[],
  platform: DebiasPlatform = 'polymarket',
  category: DebiasCategory | (string & {}) = 'crypto',
  cfg: SentimentCoreConfig = defaultSentimentCoreConfig,
): MarketConstraint[] {
  return constraints.map((constraint) => ({
    ...constraint,
    pDebiased: debias({
      platform,
      category,
      pMarket: constraint.pRaw,
      tauHours: constraint.tauYears * 365.25 * 24,
      cfg,
    }).pDebiased,
  }));
}
