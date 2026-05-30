import type { SignalType } from '@prisma/client';
import type { AssetMarketSet } from './types.js';
import type { SentimentResult, VolatilityResult } from '../types/domain.js';
import { clamp } from './math.js';

/**
 * Divergence Engine
 * ─────────────────
 * Detects mismatches between what prediction markets imply and how spot price /
 * realized volatility is actually behaving. These are the highest-value signals:
 * they surface where the crowd's forward expectation has decoupled from price.
 *
 * Produces candidate findings; persistence + de-dup is handled by the signal
 * generator so this stays a pure function.
 */

export interface DivergenceFinding {
  type: SignalType;
  asset: string;
  confidence: number; // 0..1
  strength: number; // 0..1
  reason: string;
  evidence: Record<string, number | string>;
}

/** Trailing spot return and realized volatility over the available window. */
function spotStats(set: AssetMarketSet): { ret: number | null; realizedVol: number } {
  const s = set.spotSeries;
  if (s.length < 3) return { ret: null, realizedVol: 0 };
  const first = s[0]!.price;
  const last = s[s.length - 1]!.price;
  const ret = first > 0 ? (last - first) / first : null;

  const logRets: number[] = [];
  for (let i = 1; i < s.length; i++) {
    const prev = s[i - 1]!.price;
    const cur = s[i]!.price;
    if (prev > 0 && cur > 0) logRets.push(Math.log(cur / prev));
  }
  const mean = logRets.reduce((a, b) => a + b, 0) / (logRets.length || 1);
  const variance =
    logRets.reduce((acc, r) => acc + (r - mean) ** 2, 0) / (logRets.length || 1);
  return { ret, realizedVol: Math.sqrt(variance) };
}

export function detectDivergences(
  set: AssetMarketSet,
  sentiment: SentimentResult,
  volatility: VolatilityResult,
): DivergenceFinding[] {
  const findings: DivergenceFinding[] = [];
  const { ret, realizedVol } = spotStats(set);

  // ── Directional divergence: prediction markets lead, spot lags ──────────
  if (ret != null && sentiment.conviction > 0.2) {
    const predictionBullish = sentiment.score > 0.15 && sentiment.momentum > 0;
    const predictionBearish = sentiment.score < -0.15 && sentiment.momentum < 0;
    const spotMovePct = ret * 100;

    if (predictionBullish && spotMovePct < 0.5) {
      // Markets pricing upside while spot is flat/down → bullish divergence.
      const gap = clamp((sentiment.score - clamp(ret * 10, -1, 1)) / 2, 0, 1);
      findings.push({
        type: 'BULLISH_DIVERGENCE',
        asset: set.asset,
        confidence: round3(clamp(0.5 * sentiment.conviction + 0.5 * gap, 0, 1)),
        strength: round3(gap),
        reason: `Prediction markets are bullish on ${set.asset} (sentiment ${sentiment.score.toFixed(2)}, rising) while spot lags (${spotMovePct.toFixed(2)}% over window)`,
        evidence: {
          sentimentScore: sentiment.score,
          momentum: sentiment.momentum,
          spotReturnPct: round3(spotMovePct),
          conviction: sentiment.conviction,
        },
      });
    }

    if (predictionBearish && spotMovePct > -0.5) {
      const gap = clamp((Math.abs(sentiment.score) - clamp(-ret * 10, -1, 1)) / 2, 0, 1);
      findings.push({
        type: 'BEARISH_DIVERGENCE',
        asset: set.asset,
        confidence: round3(clamp(0.5 * sentiment.conviction + 0.5 * gap, 0, 1)),
        strength: round3(gap),
        reason: `Prediction markets are bearish on ${set.asset} (sentiment ${sentiment.score.toFixed(2)}, falling) while spot holds up (${spotMovePct.toFixed(2)}% over window)`,
        evidence: {
          sentimentScore: sentiment.score,
          momentum: sentiment.momentum,
          spotReturnPct: round3(spotMovePct),
          conviction: sentiment.conviction,
        },
      });
    }
  }

  // ── Volatility mismatch: implied dispersion vs realized spot vol ─────────
  // Map realized log-return vol to a comparable 0..1 scale (heuristic).
  const realizedScore = clamp(realizedVol / 0.04, 0, 1);
  const impliedScore = volatility.volatilityScore;
  const volGap = impliedScore - realizedScore;
  if (Math.abs(volGap) >= 0.35) {
    findings.push({
      type: volGap > 0 ? 'VOLATILITY_EXPANSION' : 'VOLATILITY_COMPRESSION',
      asset: set.asset,
      confidence: round3(clamp(Math.abs(volGap), 0, 1)),
      strength: round3(clamp(Math.abs(volGap), 0, 1)),
      reason:
        volGap > 0
          ? `Prediction markets imply ${volatility.regime} volatility for ${set.asset} while realized spot volatility is muted — volatility appears underpriced`
          : `Realized ${set.asset} spot volatility exceeds the muted expectations priced by prediction markets — volatility appears overpriced`,
      evidence: {
        impliedVolScore: impliedScore,
        realizedVolScore: round3(realizedScore),
        regime: volatility.regime,
      },
    });
  }

  return findings;
}

function round3(x: number): number {
  return Math.round(x * 1000) / 1000;
}
