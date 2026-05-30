import type { RawPolymarketMarket } from '../polymarket.client.js';

/**
 * Deterministic synthetic market catalog. Probabilities drift smoothly with the
 * poll `tick` (sinusoids + seeded noise) so downstream momentum, volatility and
 * divergence engines receive realistic time-series signal without any network.
 */

interface MockSpec {
  id: string;
  question: string;
  slug: string;
  asset: string | null;
  baseProb: number; // center probability
  amp: number; // drift amplitude
  period: number; // ticks per cycle
  phase: number;
  volume: number;
  liquidity: number;
  endDays: number;
  category?: string;
}

// A spread of every supported market type/category.
const CATALOG: MockSpec[] = [
  // ── BTC price ranges (form a distribution) ──
  { id: 'btc-range-90-100', question: 'Will BTC trade between $90k and $100k by end of month?', slug: 'btc-90-100k', asset: 'BTC', baseProb: 0.18, amp: 0.06, period: 14, phase: 0, volume: 820_000, liquidity: 140_000, endDays: 30 },
  { id: 'btc-range-100-110', question: 'Will BTC trade between $100k and $110k by end of month?', slug: 'btc-100-110k', asset: 'BTC', baseProb: 0.34, amp: 0.08, period: 14, phase: 1, volume: 1_950_000, liquidity: 310_000, endDays: 30 },
  { id: 'btc-range-110-120', question: 'Will BTC trade between $110k and $120k by end of month?', slug: 'btc-110-120k', asset: 'BTC', baseProb: 0.30, amp: 0.09, period: 14, phase: 2, volume: 1_440_000, liquidity: 250_000, endDays: 30 },
  { id: 'btc-range-120-130', question: 'Will BTC trade between $120k and $130k by end of month?', slug: 'btc-120-130k', asset: 'BTC', baseProb: 0.13, amp: 0.05, period: 14, phase: 3, volume: 610_000, liquidity: 90_000, endDays: 30 },
  // ── BTC hit price ──
  { id: 'btc-hit-150', question: 'Will BTC hit $150k in 2026?', slug: 'btc-hits-150k', asset: 'BTC', baseProb: 0.27, amp: 0.10, period: 20, phase: 0, volume: 3_200_000, liquidity: 480_000, endDays: 200 },
  { id: 'btc-hit-200', question: 'Will BTC reach $200k by December?', slug: 'btc-reaches-200k', asset: 'BTC', baseProb: 0.11, amp: 0.04, period: 22, phase: 1, volume: 900_000, liquidity: 120_000, endDays: 200 },
  // ── BTC up/down ──
  { id: 'btc-updown-daily', question: 'Bitcoin Up or Down today?', slug: 'btc-up-or-down-daily', asset: 'BTC', baseProb: 0.52, amp: 0.12, period: 6, phase: 0, volume: 2_500_000, liquidity: 600_000, endDays: 1 },
  { id: 'btc-updown-hourly', question: 'Will BTC be up next hour?', slug: 'btc-up-next-hour', asset: 'BTC', baseProb: 0.50, amp: 0.18, period: 3, phase: 1, volume: 700_000, liquidity: 200_000, endDays: 1 },

  // ── ETH ──
  { id: 'eth-range-3-4', question: 'Will ETH trade between $3k and $4k by end of month?', slug: 'eth-3-4k', asset: 'ETH', baseProb: 0.40, amp: 0.07, period: 16, phase: 0, volume: 1_100_000, liquidity: 210_000, endDays: 30 },
  { id: 'eth-range-4-5', question: 'Will ETH trade between $4k and $5k by end of month?', slug: 'eth-4-5k', asset: 'ETH', baseProb: 0.33, amp: 0.10, period: 16, phase: 1.5, volume: 980_000, liquidity: 180_000, endDays: 30 },
  { id: 'eth-hit-8000', question: 'Will ETH reach $8k by December?', slug: 'eth-above-8k-december', asset: 'ETH', baseProb: 0.22, amp: 0.06, period: 18, phase: 0, volume: 1_500_000, liquidity: 240_000, endDays: 200 },
  { id: 'eth-updown-daily', question: 'Ethereum Up or Down today?', slug: 'eth-up-or-down-daily', asset: 'ETH', baseProb: 0.51, amp: 0.13, period: 6, phase: 2, volume: 1_300_000, liquidity: 330_000, endDays: 1 },
  // ETH ETF event — rises sharply to create divergence vs lagging spot
  { id: 'eth-etf-staking', question: 'Will the SEC approve ETH ETF staking in 2026?', slug: 'eth-etf-staking-approval', asset: 'ETH', baseProb: 0.46, amp: 0.22, period: 30, phase: 0, volume: 4_100_000, liquidity: 700_000, endDays: 150, category: 'ETF' },

  // ── SOL ──
  { id: 'sol-hit-500', question: 'Will SOL reach $500 in 2026?', slug: 'sol-reaches-500', asset: 'SOL', baseProb: 0.19, amp: 0.08, period: 18, phase: 0, volume: 880_000, liquidity: 130_000, endDays: 200 },
  { id: 'sol-range-200-300', question: 'Will SOL trade between $200 and $300 by end of month?', slug: 'sol-200-300', asset: 'SOL', baseProb: 0.38, amp: 0.09, period: 15, phase: 1, volume: 620_000, liquidity: 95_000, endDays: 30 },
  { id: 'sol-etf', question: 'Will a spot SOL ETF be approved in 2026?', slug: 'sol-spot-etf-2026', asset: 'SOL', baseProb: 0.55, amp: 0.16, period: 26, phase: 0, volume: 2_300_000, liquidity: 360_000, endDays: 180, category: 'ETF' },

  // ── Macro / regulation / politics ──
  { id: 'fed-cut-q3', question: 'Will the Fed cut interest rates in Q3 2026?', slug: 'fed-rate-cut-q3-2026', asset: null, baseProb: 0.62, amp: 0.14, period: 24, phase: 0, volume: 5_400_000, liquidity: 900_000, endDays: 120, category: 'MACRO' },
  { id: 'recession-2026', question: 'Will the US enter a recession in 2026?', slug: 'us-recession-2026', asset: null, baseProb: 0.31, amp: 0.10, period: 28, phase: 1, volume: 3_700_000, liquidity: 540_000, endDays: 220, category: 'MACRO' },
  { id: 'sec-crypto-suit', question: 'Will the SEC file a major crypto lawsuit before July?', slug: 'sec-major-crypto-lawsuit', asset: null, baseProb: 0.28, amp: 0.09, period: 20, phase: 0, volume: 1_200_000, liquidity: 160_000, endDays: 60, category: 'REGULATION' },
  { id: 'crypto-bill', question: 'Will Congress pass a crypto market structure bill in 2026?', slug: 'crypto-market-structure-bill', asset: null, baseProb: 0.44, amp: 0.12, period: 30, phase: 2, volume: 2_900_000, liquidity: 420_000, endDays: 240, category: 'REGULATION' },
];

/** Cheap deterministic PRNG so a (tick, index) pair always yields the same noise. */
function seededNoise(tick: number, index: number): number {
  const x = Math.sin(tick * 12.9898 + index * 78.233) * 43758.5453;
  return (x - Math.floor(x)) - 0.5; // ~[-0.5, 0.5]
}

function clampProb(p: number): number {
  return Math.min(0.99, Math.max(0.01, p));
}

export function generateMockRawMarkets(tick: number): RawPolymarketMarket[] {
  const now = Date.now();
  return CATALOG.map((spec, i) => {
    const drift = spec.amp * Math.sin((2 * Math.PI * (tick + spec.phase)) / spec.period);
    const noise = 0.015 * seededNoise(tick, i);
    const yes = clampProb(spec.baseProb + drift + noise);
    // Volume creeps up over time with mild per-market noise.
    const volume = Math.round(spec.volume * (1 + 0.02 * tick + 0.05 * seededNoise(tick, i + 100)));
    const liquidity = Math.round(spec.liquidity * (1 + 0.04 * seededNoise(tick, i + 200)));
    const spread = 0.004 + 0.01 * (1 - yes) * yes; // wider near 0.5
    return {
      id: spec.id,
      conditionId: spec.id,
      question: spec.question,
      slug: spec.slug,
      outcomes: ['Yes', 'No'],
      outcomePrices: [yes.toFixed(4), (1 - yes).toFixed(4)],
      volumeNum: volume,
      liquidityNum: liquidity,
      endDateIso: new Date(now + spec.endDays * 86_400_000).toISOString(),
      closed: false,
      active: true,
      bestBid: clampProb(yes - spread),
      bestAsk: clampProb(yes + spread),
      ...(spec.category ? { category: spec.category } : {}),
    } satisfies RawPolymarketMarket;
  });
}

/**
 * Reference spot prices for the divergence engine. These deliberately LAG the
 * prediction-market drift (slower period, smaller amplitude) so the engine can
 * detect "prediction markets bullish while spot lags" divergences.
 */
const SPOT_BASE: Record<string, { base: number; amp: number; period: number }> = {
  BTC: { base: 104_000, amp: 0.04, period: 40 },
  ETH: { base: 3_600, amp: 0.05, period: 44 },
  SOL: { base: 235, amp: 0.07, period: 38 },
};

export function generateMockSpotPrices(tick: number): Array<{ asset: string; price: number }> {
  return Object.entries(SPOT_BASE).map(([asset, s], i) => {
    const drift = s.amp * Math.sin((2 * Math.PI * tick) / s.period);
    const noise = 0.005 * seededNoise(tick, i + 500);
    return { asset, price: Math.round(s.base * (1 + drift + noise)) };
  });
}
