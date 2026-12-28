import { config } from '../config/index.js';
import { logger } from '../lib/logger.js';
import { UpstreamError } from '../lib/errors.js';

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
  clobTokenIds?: string | string[];
  volume?: string | number;
  volumeNum?: number;
  liquidity?: string | number;
  liquidityNum?: number;
  endDate?: string;
  endDateIso?: string;
  startDate?: string;
  startDateIso?: string;
  eventStartTime?: string;
  createdAt?: string;
  creationDate?: string;
  resolutionSource?: string;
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

/** Live source backed by the Polymarket Gamma REST API (crypto markets only). */
class PolymarketGammaSource implements MarketSource {
  readonly name = 'polymarket';
  // Gamma caps a single page at 100 markets, so we paginate by offset.
  private static readonly PAGE = 100;

  // Markets ending within this window are the daily/weekly/monthly price ladders
  // that drive intraday/swing analytics. They're lower-volume than headline
  // long-dated markets, so a pure top-by-volume fetch crowds them out — we pull
  // them explicitly via an end-date-scoped pass.
  private static readonly NEAR_DATED_DAYS = 40;
  // Imminent (hourly) price ladders carry ~zero volume, so volume ranking never
  // reaches them. We grab them by soonest-expiry over a short look-ahead instead.
  private static readonly IMMINENT_HOURS = 4;
  // Per-event-tag fetch cap (top by volume) — enough to seed the narratives.
  private static readonly EVENT_TAG_LIMIT = 80;

  async fetchMarkets(limit = config.ingestion.marketLimit): Promise<RawPolymarketMarket[]> {
    const target = Math.min(limit, config.ingestion.marketLimit);
    const byId = new Map<string, RawPolymarketMarket>();
    const now = new Date();
    if (config.researchOnly) {
      await this.collectTerminalLadders(byId);
      return [...byId.values()];
    }

    // 1) Top markets by volume (high-signal: narratives + active long-dated).
    await this.collect(byId, target, {});

    // 2) Near-dated markets by volume (guarantees today's/this-week's/this-month's
    //    price ladders are ingested even though they're lower volume).
    const nearMax = new Date(now.getTime() + PolymarketGammaSource.NEAR_DATED_DAYS * 86_400_000);
    await this.collectBestEffort(byId, Math.min(target, 200), 'near-dated', {
      end_date_min: now.toISOString(),
      end_date_max: nearMax.toISOString(),
    });

    // 3) Imminent markets by SOONEST expiry — captures the near-zero-volume
    //    hourly "above $X … 9AM ET" ladders that volume ranking misses. Ordered
    //    by endDate (not volume) and bounded to the next few hours; the 5-minute
    //    up/down noise that shares the window is typed UP_DOWN and ignored by the
    //    price engines.
    const soon = new Date(now.getTime() + PolymarketGammaSource.IMMINENT_HOURS * 3_600_000);
    await this.collectBestEffort(byId, 250, 'imminent', {
      end_date_min: now.toISOString(),
      end_date_max: soon.toISOString(),
      order: 'endDate',
      ascending: 'true',
    });

    // Volume-ranked lists and the imminent window are crowded by five-minute
    // up/down contracts. Discover complete BTC terminal ladders explicitly.
    await this.collectTerminalLadders(byId);

    // 4) Event/macro markets (Fed, recession, ETF, …) that feed the narrative
    //    engine + market regime. These live under non-crypto tags, so fetch each
    //    explicitly, top-by-volume. Capped per tag — small next to the price passes.
    for (const tagId of config.ingestion.eventTagIds) {
      await this.collectBestEffort(byId, PolymarketGammaSource.EVENT_TAG_LIMIT, `event-tag:${tagId}`, { tag_id: String(tagId) });
    }

    const all = [...byId.values()];
    logger.info({ count: all.length }, 'fetched live polymarket crypto markets');
    return all;
  }

  /** Paginate one query (with optional extra params) into `into`, de-duped by id. */
  private async collectTerminalLadders(into: Map<string, RawPolymarketMarket>): Promise<void> {
    try {
      for (let page = 1; page <= 3; page++) {
        const url = new URL('/public-search', config.ingestion.gammaUrl);
        for (const [key, value] of Object.entries({ q: 'Bitcoin above', events_status: 'active', limit_per_type: '20', page: String(page) })) url.searchParams.set(key, value);
        const response = await fetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(15_000) });
        if (!response.ok) throw new UpstreamError(`Polymarket terminal discovery responded ${response.status}`);
        const body = await response.json() as { events?: { markets?: RawPolymarketMarket[] }[]; pagination?: { hasMore?: boolean } };
        for (const event of body.events ?? []) for (const market of event.markets ?? []) {
          if (!market.id || market.closed || market.active === false || !/bitcoin|btc/i.test(market.question ?? '')) continue;
          if (!(Date.parse(market.endDate ?? '') > Date.now())) continue;
          into.set(String(market.id), market);
        }
        if (!body.pagination?.hasMore) break;
      }
    } catch (err) {
      logger.warn({ err, retainedMarkets: into.size }, 'terminal ladder discovery failed; retaining collected markets');
    }
  }

  private async collect(
    into: Map<string, RawPolymarketMarket>,
    target: number,
    extra: Record<string, string>,
  ): Promise<void> {
    for (let offset = 0; offset < target; offset += PolymarketGammaSource.PAGE) {
      const page = await this.fetchPage(Math.min(PolymarketGammaSource.PAGE, target - offset), offset, extra);
      for (const m of page) {
        const id = m.id ?? m.conditionId;
        if (id) into.set(String(id), m);
      }
      if (page.length < PolymarketGammaSource.PAGE) break; // last page
    }
  }

  /**
   * Supplemental passes improve coverage but must not discard the successful
   * primary market snapshot when one filtered Gamma page is temporarily down.
   * Rows collected before the failure remain in the de-duplicated result.
   */
  private async collectBestEffort(
    into: Map<string, RawPolymarketMarket>,
    target: number,
    pass: string,
    extra: Record<string, string>,
  ): Promise<void> {
    try {
      await this.collect(into, target, extra);
    } catch (err) {
      logger.warn({ err, pass, retainedMarkets: into.size }, 'supplemental Polymarket pass failed; retaining collected markets');
    }
  }

  private async fetchPage(
    limit: number,
    offset: number,
    extra: Record<string, string> = {},
  ): Promise<RawPolymarketMarket[]> {
    const url = new URL('/markets', config.ingestion.gammaUrl);
    url.searchParams.set('closed', 'false');
    url.searchParams.set('active', 'true');
    url.searchParams.set('tag_id', String(config.ingestion.cryptoTagId));
    url.searchParams.set('limit', String(limit));
    url.searchParams.set('offset', String(offset));
    url.searchParams.set('order', 'volumeNum');
    url.searchParams.set('ascending', 'false');
    for (const [k, v] of Object.entries(extra)) url.searchParams.set(k, v);

    try {
      const res = await fetch(url, {
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) {
        throw new UpstreamError(`Polymarket Gamma responded ${res.status}`, { url: url.toString() });
      }
      const body = (await res.json()) as RawPolymarketMarket[] | { data: RawPolymarketMarket[] };
      return Array.isArray(body) ? body : (body.data ?? []);
    } catch (err) {
      if (err instanceof UpstreamError) throw err;
      throw new UpstreamError('Failed to reach Polymarket Gamma API', {
        cause: (err as Error).message,
      });
    }
  }
}

let source: MarketSource | null = null;

export function getMarketSource(): MarketSource {
  if (source) return source;
  source = new PolymarketGammaSource();
  logger.info({ source: source.name }, 'market source initialized');
  return source;
}
