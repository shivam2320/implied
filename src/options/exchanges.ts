import { paradexChains } from './paradex.js';
import { deriveChains } from './derive.js';
import { z } from 'zod';
import type { OptionChain, OptionsSource } from './types.js';
import { AdapterDiagnostics, type AdapterOmission } from './adapterDiagnostics.js';

type Fetcher = typeof fetch;
const number = z.union([z.number(), z.string().min(1)]).transform(Number).refine(Number.isFinite);
const instrumentSchema = z.object({
  instrument_name: z.string(), expiration_timestamp: number, strike: number,
  option_type: z.enum(['call', 'put']), is_active: z.boolean(),
  base_currency: z.string(), quote_currency: z.string(), settlement_currency: z.string(), price_index: z.string(),
});
const summarySchema = z.object({
  instrument_name: z.string(), bid_price: number, ask_price: number,
  underlying_price: number, creation_timestamp: number,
});
const productSchema = z.object({
  id: number, symbol: z.string(), settlement_time: z.string(), strike_price: number,
  contract_type: z.enum(['call_options', 'put_options']), notional_type: z.literal('vanilla'),
  is_quanto: z.literal(false), contract_value: number,
  underlying_asset: z.object({ symbol: z.string() }), quoting_asset: z.object({ symbol: z.literal('USD') }),
  spot_index: z.object({ symbol: z.string() }),
});
const tickerSchema = z.object({
  product_id: number, spot_price: number, timestamp: number,
  quotes: z.object({ best_bid: number, best_ask: number }),
});
type Instrument = z.infer<typeof instrumentSchema>;
type Product = z.infer<typeof productSchema>;
const YEAR_MS = 365.25 * 86_400_000;

async function request(url: string, fetcher: Fetcher): Promise<{ result: unknown; receivedAt: number; meta?: { after?: string | null } }> {
  const response = await fetcher(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`Options feed HTTP ${response.status} from ${new URL(url).hostname}`);
  const body = await response.json() as { result?: unknown; error?: unknown; success?: boolean; meta?: { after?: string | null } };
  const receivedAt = Date.now();
  if (body.error || body.success === false || body.result == null) throw new Error('Options feed returned an invalid result');
  return { result: body.result, receivedAt, meta: body.meta };
}

function records<T>(data: unknown, schema: z.ZodType<T, unknown>): T[] {
  if (!Array.isArray(data)) throw new Error('Options feed result is not an array');
  return data.flatMap((row) => { const p = schema.safeParse(row); return p.success ? [p.data] : []; });
}

/** Delta REST timestamps are microseconds; tolerate documented seconds and ms. */
export function timestampMs(timestamp: number): number {
  return timestamp >= 1e14 ? timestamp / 1000 : timestamp < 1e11 ? timestamp * 1000 : timestamp;
}

export class OptionsExchangeClient {
  private instruments = new Map<string, { fetchedAt: number; rows: Instrument[] }>();
  private products: { fetchedAt: number; rows: Product[] } | null = null;

  constructor(private readonly settings: { deriveUrl?: string; deribitUrl: string; deltaUrl: string; deltaVenue: 'india' | 'global'; annualRate: number }, private readonly fetcher: Fetcher = fetch) {}

  async paradex(asset: string, omissions: AdapterOmission[] = []): Promise<OptionChain[]> { return paradexChains(asset, this.fetcher, omissions); }

  async derive(asset: string, omissions: AdapterOmission[] = []): Promise<OptionChain[]> {
    return deriveChains(asset, this.settings.deriveUrl ?? 'https://api.derive.xyz/v3', this.fetcher, omissions);
  }

  async deribit(asset: string, omissions: AdapterOmission[] = []): Promise<OptionChain[]> {
    const url = this.settings.deribitUrl;
    const indexName = `${asset.toLowerCase()}_usd`;
    let metadata = this.instruments.get(asset);
    if (!metadata || Date.now() - metadata.fetchedAt > 3_600_000) {
      const data = await request(`${url}/public/get_instruments?currency=${asset}&kind=option&expired=false`, this.fetcher);
      metadata = { fetchedAt: Date.now(), rows: records(data.result, instrumentSchema) };
      if (!metadata.rows.length) throw new Error(`No supported Deribit ${asset} instruments`);
      this.instruments.set(asset, metadata);
    }
    const [bookResult, indexResult] = await Promise.allSettled([
      request(`${url}/public/get_book_summary_by_currency?currency=${asset}&kind=option`, this.fetcher),
      request(`${url}/public/get_index_price?index_name=${indexName}`, this.fetcher),
    ]);
    if (bookResult.status === 'rejected') throw bookResult.reason;
    if (indexResult.status === 'rejected') throw indexResult.reason;
    const spot = z.object({ index_price: number }).parse(indexResult.value.result).index_price;
    const observedAt = Date.now();
    const instruments = new Map(metadata.rows.filter((i) => i.is_active && i.base_currency === asset && i.quote_currency === asset && i.settlement_currency === asset).map((i) => [i.instrument_name, i]));
    const chains = new Map<number, OptionChain>();
    const diagnostics = new AdapterDiagnostics(omissions);
    for (const i of instruments.values()) if (i.price_index === indexName) {
      diagnostics.add(i.expiration_timestamp, `deribit:${i.price_index}:delivery`);
    }
    for (const q of records(bookResult.value.result, summarySchema)) {
      const i = instruments.get(q.instrument_name);
      if (!i || i.expiration_timestamp <= observedAt || i.price_index !== indexName) continue;
      const chain: OptionChain = chains.get(i.expiration_timestamp) ?? {
        source: 'deribit', asset, expiresAt: i.expiration_timestamp, observedAt, spot,
        spotReference: { source: 'deribit', reference: indexName, field: 'index_price', instrument: null,
          observed_at: null, received_at: new Date(indexResult.value.receivedAt).toISOString(), timestamp_basis: 'receipt_only' },
        forward: q.underlying_price, discountFactor: 1,
        settlementReference: `deribit:${i.price_index}:delivery`, quotes: [],
      };
      // Inverse premiums are in BTC/ETH. Multiply by contemporaneous index spot,
      // NOT the expiry's forward, to obtain USD per unit of underlying.
      chain.quotes.push({ instrument: q.instrument_name, strike: i.strike, type: i.option_type,
        bid: q.bid_price * spot, ask: q.ask_price * spot, observedAt: q.creation_timestamp });
      chains.set(i.expiration_timestamp, chain);
    }
    diagnostics.finish([...chains.values()]);
    return [...chains.values()];
  }

  private async deltaProducts(): Promise<Product[]> {
    if (this.products && Date.now() - this.products.fetchedAt < 600_000) return this.products.rows;
    const rows: Product[] = [];
    let after: string | null | undefined;
    for (let page = 0; page < 30; page++) {
      const params = new URLSearchParams({ contract_types: 'call_options,put_options', states: 'live', page_size: '1000' });
      if (after) params.set('after', after);
      const data = await request(`${this.settings.deltaUrl}/v2/products?${params}`, this.fetcher);
      rows.push(...records(data.result, productSchema));
      const next = data.meta?.after;
      if (!next) { this.products = { fetchedAt: Date.now(), rows }; return rows; }
      if (next === after) throw new Error('Delta product pagination did not advance');
      after = next;
    }
    throw new Error('Delta product pagination exceeded limit');
  }

  async delta(asset: string, omissions: AdapterOmission[] = []): Promise<OptionChain[]> {
    const products = new Map((await this.deltaProducts()).filter((p) => p.underlying_asset.symbol === asset && p.contract_value > 0).map((p) => [p.id, p]));
    const data = await request(`${this.settings.deltaUrl}/v2/tickers?contract_types=call_options,put_options&underlying_asset_symbols=${asset}`, this.fetcher);
    const observedAt = Date.now();
    const chains = new Map<string, OptionChain>();
    const diagnostics = new AdapterDiagnostics(omissions);
    for (const p of products.values()) {
      diagnostics.add(Date.parse(p.settlement_time), `delta-${this.settings.deltaVenue}:${p.spot_index.symbol}:settlement`);
    }
    for (const q of records(data.result, tickerSchema)) {
      const p = products.get(q.product_id);
      if (!p) continue;
      const expiry = Date.parse(p.settlement_time);
      if (!Number.isFinite(expiry) || expiry <= observedAt) continue;
      const quoteAt = timestampMs(q.timestamp);
      if (!Number.isFinite(new Date(quoteAt).getTime())) continue;
      const reference = `delta-${this.settings.deltaVenue}:${p.spot_index.symbol}:settlement`;
      const key = `${expiry}:${reference}`;
      const chain: OptionChain = chains.get(key) ?? {
        source: `delta-${this.settings.deltaVenue}` as OptionsSource, asset, expiresAt: expiry, observedAt,
        spot: q.spot_price, forward: null,
        spotReference: { source: `delta-${this.settings.deltaVenue}`, reference: p.spot_index.symbol,
          field: 'spot_price', instrument: p.symbol, observed_at: new Date(quoteAt).toISOString(),
          received_at: new Date(data.receivedAt).toISOString(), timestamp_basis: 'provider_snapshot' },
        discountFactor: Math.exp(-this.settings.annualRate * (expiry - observedAt) / YEAR_MS),
        settlementReference: reference, quotes: [],
      };
      // Delta quotes premiums per unit, not per contract. contract_value scales
      // position notional and must NOT be applied to these prices.
      chain.quotes.push({ instrument: p.symbol, strike: p.strike_price,
        type: p.contract_type === 'call_options' ? 'call' : 'put',
        bid: q.quotes.best_bid, ask: q.quotes.best_ask, observedAt: quoteAt });
      chains.set(key, chain);
    }
    diagnostics.finish([...chains.values()]);
    return [...chains.values()];
  }
}
