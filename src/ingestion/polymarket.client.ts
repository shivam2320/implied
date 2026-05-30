import { config } from '../config/index.js';
import { logger } from '../lib/logger.js';
import { UpstreamError } from '../lib/errors.js';
import { generateMockRawMarkets } from './mock/mockData.js';

/**
 * Raw market shape from Polymarket's Gamma API (subset we consume). Field names
 * mirror the upstream payload; arrays like `outcomePrices` may arrive as JSON
 * strings, which the normalizer handles.
 */
export interface RawPolymarketMarket {
  id: string;
  conditionId?: string;
  question?: string;
  slug?: string;
  description?: string;
  outcomes?: string | string[];
  outcomePrices?: string | string[];
  volume?: string | number;
  volumeNum?: number;
  liquidity?: string | number;
  liquidityNum?: number;
  endDate?: string;
  endDateIso?: string;
  closed?: boolean;
  active?: boolean;
  bestBid?: number;
  bestAsk?: number;
  category?: string;
}

export interface MarketSource {
  readonly name: string;
  fetchMarkets(limit?: number): Promise<RawPolymarketMarket[]>;
}

/** Live source backed by the Polymarket Gamma REST API. */
class PolymarketGammaSource implements MarketSource {
  readonly name = 'polymarket';

  async fetchMarkets(limit = 500): Promise<RawPolymarketMarket[]> {
    const url = new URL('/markets', config.ingestion.gammaUrl);
    url.searchParams.set('closed', 'false');
    url.searchParams.set('active', 'true');
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('order', 'volume');
    url.searchParams.set('ascending', 'false');

    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        throw new UpstreamError(`Polymarket Gamma responded ${res.status}`, { url: url.toString() });
      }
      const body = (await res.json()) as RawPolymarketMarket[] | { data: RawPolymarketMarket[] };
      const markets = Array.isArray(body) ? body : (body.data ?? []);
      logger.info({ count: markets.length }, 'fetched live polymarket markets');
      return markets;
    } catch (err) {
      if (err instanceof UpstreamError) throw err;
      throw new UpstreamError('Failed to reach Polymarket Gamma API', {
        cause: (err as Error).message,
      });
    }
  }
}

/** Deterministic synthetic source — zero network, ideal for dev/CI/demos. */
class MockSource implements MarketSource {
  readonly name = 'polymarket';
  private tick = 0;

  async fetchMarkets(): Promise<RawPolymarketMarket[]> {
    // Advance an internal clock so each poll yields drifted probabilities,
    // exercising momentum/volatility/divergence math end-to-end.
    this.tick += 1;
    return generateMockRawMarkets(this.tick);
  }
}

let source: MarketSource | null = null;

export function getMarketSource(): MarketSource {
  if (source) return source;
  source = config.ingestion.source === 'real' ? new PolymarketGammaSource() : new MockSource();
  logger.info({ source: config.ingestion.source }, 'market source initialized');
  return source;
}
