import { z } from 'zod';
import { MAX_QUOTE_AGE_MS } from './distribution.js';
import type { OptionChain } from './types.js';
import { AdapterDiagnostics, type AdapterOmission } from './adapterDiagnostics.js';

const decimal = z.union([z.number(), z.string().trim().min(1)]).transform(Number).refine(Number.isFinite);
const instrument = z.object({
  instrument_name: z.string(), instrument_type: z.literal('option'), is_active: z.boolean(),
  base_currency: z.literal('BTC'), quote_currency: z.literal('USDC'), risk_universe_id: z.literal(1),
  option_details: z.object({ index: z.literal('BTC-USD'), expiry: decimal, strike: decimal,
    option_type: z.enum(['C', 'P']) }),
});
const ticker = z.object({ t: decimal, I: decimal, a: decimal, b: decimal, A: decimal, B: decimal,
  option_pricing: z.object({ f: decimal, df: decimal }) });

/** Derive v3: USD premium per BTC, cash settlement in USDC, BTC-USD 30m TWAP.
 * https://docs.derive.xyz/settlement.md
 * https://docs.derive.xyz/api-reference/channels/tickerslim.md
 */
export async function deriveChains(asset: string, url: string, fetcher: typeof fetch, omissions: AdapterOmission[] = []): Promise<OptionChain[]> {
  if (asset !== 'BTC') return [];
  const post = async (method: string, params: object): Promise<unknown> => {
    const response = await fetcher(`${url}/public/${method}`, { method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(params), signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error(`Derive feed HTTP ${response.status}`);
    const body = await response.json() as { result?: unknown; error?: unknown };
    if (body.error || body.result == null) throw new Error('Derive feed returned an invalid result');
    return body.result;
  };
  const instruments: z.infer<typeof instrument>[] = [];
  for (let page = 1; page <= 30; page++) {
    const result = z.object({ instruments: z.array(z.unknown()),
      pagination: z.object({ num_pages: z.number().int().min(0).max(30) }) }).parse(await post('get_all_instruments', {
      currency: asset, instrument_type: 'option', expired: false, page, page_size: 1000,
    }));
    for (const row of result.instruments) {
      const parsed = instrument.safeParse(row);
      if (parsed.success && parsed.data.is_active && Number.isFinite(new Date(parsed.data.option_details.expiry * 1000).getTime()) &&
          parsed.data.option_details.expiry * 1000 > Date.now()) instruments.push(parsed.data);
    }
    if (page >= result.pagination.num_pages) break;
  }
  const expiries = [...new Set(instruments.map((i) => i.option_details.expiry))];
  const chains: OptionChain[] = [];
  const diagnostics = new AdapterDiagnostics(omissions);
  const settlement = 'derive:BTC-USD:twap-30m:USDC:universe-1';
  let succeeded = 0;
  let failure: unknown;
  // Bound concurrency; an unavailable expiry must not erase healthy expiries.
  for (let start = 0; start < expiries.length; start += 4) {
    const results = await Promise.allSettled(expiries.slice(start, start + 4).map(async (expiry) => {
      const expiresAt = expiry * 1000;
      // Avoid treating a partially realized settlement TWAP as an ordinary forward.
      if (expiresAt - Date.now() <= 30 * 60_000) {
        for (const i of instruments.filter((row) => row.option_details.expiry === expiry)) diagnostics.add(i.option_details.expiry * 1000, settlement, 'settlement_window');
        return null;
      }
      const date = new Date(expiresAt).toISOString().slice(0, 10).replaceAll('-', '');
      const response = await post('get_tickers', {
        currency: asset, instrument_type: 'option', expiry_date: Number(date),
      });
      const receivedAt = Date.now();
      const result = z.object({ tickers: z.record(z.string(), z.unknown()) }).parse(response);
      const observedAt = Date.now();
      for (const i of instruments.filter((row) => row.option_details.expiry === expiry)) diagnostics.add(i.option_details.expiry * 1000, settlement);
      let chain: OptionChain | null = null;
      for (const i of instruments.filter((row) => row.option_details.expiry === expiry)) {
        const parsed = ticker.safeParse(result.tickers[i.instrument_name]);
        if (!parsed.success) continue;
        const q = parsed.data;
        if (q.t > observedAt || observedAt - q.t > MAX_QUOTE_AGE_MS) continue;
        if (q.I <= 0 || q.option_pricing.f <= 0 || q.option_pricing.df <= 0 || q.A <= 0 || q.B <= 0 || q.b <= 0 || q.a < q.b) continue;
        chain ??= { source: 'derive', asset, expiresAt, observedAt, spot: q.I,
          spotReference: { source: 'derive', reference: i.option_details.index, field: 'I', instrument: i.instrument_name,
            observed_at: new Date(q.t).toISOString(), received_at: new Date(receivedAt).toISOString(), timestamp_basis: 'provider_snapshot' },
          forward: q.option_pricing.f, discountFactor: q.option_pricing.df,
          settlementReference: 'derive:BTC-USD:twap-30m:USDC:universe-1', quotes: [] };
        chain.quotes.push({ instrument: i.instrument_name, strike: i.option_details.strike,
          type: i.option_details.option_type === 'C' ? 'call' : 'put', bid: q.b, ask: q.a, observedAt: q.t });
      }
      return chain;
    }));
    for (const [index, result] of results.entries()) {
      if (result.status === 'fulfilled') { succeeded++; if (result.value) chains.push(result.value); }
      else {
        failure = result.reason;
        const expiry = expiries[start + index]!;
        for (const i of instruments.filter((row) => row.option_details.expiry === expiry)) diagnostics.add(i.option_details.expiry * 1000, settlement, 'expiry_feed_unavailable');
      }
    }
  }
  diagnostics.finish(chains);
  if (expiries.length && !succeeded) throw failure;
  return chains;
}
