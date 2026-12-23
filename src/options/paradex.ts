import { z } from 'zod';
import { MAX_QUOTE_AGE_MS } from './distribution.js';
import type { OptionChain } from './types.js';
import { AdapterDiagnostics, type AdapterOmission } from './adapterDiagnostics.js';
const decimal = z.union([z.number(), z.string().trim().min(1)]).transform(Number).refine(Number.isFinite);
const market = z.object({ symbol:z.string(),asset_kind:z.literal('OPTION'),base_currency:z.literal('BTC'),quote_currency:z.literal('USD'),settlement_currency:z.literal('USDC'),expiry_at:decimal,open_at:decimal,strike_price:decimal,option_type:z.enum(['CALL','PUT']),trading_mode:z.literal('STANDARD') });
const summary = z.object({symbol:z.string(),created_at:decimal,underlying_price:decimal,bid:decimal,ask:decimal,bid_size:decimal,ask_size:decimal,risk_free_rate:decimal});
/** Dated options only. USDC premium per BTC; settlement: oracle 30-minute TWAP.
 * https://docs.paradex.trade/trading/dated-options/overview
 * Forward inferred from put-call parity, never from perpetual funding or mark IV.
 */
export async function paradexChains(asset:string,fetcher:typeof fetch=fetch,omissions:AdapterOmission[]=[]):Promise<OptionChain[]> {
 if(asset!=='BTC')return [];
  const read=async(path:string)=>{const r=await fetcher(`https://api.prod.paradex.trade/v1/${path}`,{signal:AbortSignal.timeout(10000)});if(!r.ok)throw new Error(`Paradex feed HTTP ${r.status}`);const body=await r.json();return {rows:z.object({results:z.array(z.unknown())}).parse(body).results,receivedAt:Date.now()};};
  const [marketResponse,summaryResponse]=await Promise.all([read('markets?asset_kind=OPTION&base_asset=BTC'),read('markets/summary?market=ALL&asset_kind=OPTION&base_asset=BTC')]);
  const markets=marketResponse.rows,summaries=summaryResponse.rows;
 const diagnostics=new AdapterDiagnostics(omissions);
 const now=Date.now(), quotes=new Map(summaries.flatMap(q=>{const p=summary.safeParse(q);return p.success?[[p.data.symbol,p.data] as const]:[];})),chains=new Map<number,OptionChain>();
 for(const raw of markets){const p=market.safeParse(raw);if(!p.success)continue;const m=p.data,q=quotes.get(m.symbol);
  if(m.open_at>now||m.strike_price<=0||!Number.isFinite(new Date(m.expiry_at).getTime()))continue;
  diagnostics.add(m.expiry_at,'paradex:BTC-USD:oracle-twap-30m:USDC',m.expiry_at-now<=1800000?'settlement_window':'no_usable_quotes');
  if(!q||m.open_at>now||m.expiry_at-now<=1800000||m.strike_price<=0||q.created_at>now||now-q.created_at>MAX_QUOTE_AGE_MS||q.underlying_price<=0||q.bid<=0||q.ask<q.bid||q.bid_size<=0||q.ask_size<=0)continue;
  const discount=Math.exp(-q.risk_free_rate*(m.expiry_at-now)/(365*86400000));if(!Number.isFinite(discount)||discount<=0)continue;
  let chain=chains.get(m.expiry_at);
   if(!chain){chain={source:'paradex',asset,expiresAt:m.expiry_at,observedAt:now,spot:q.underlying_price,
    spotReference:{source:'paradex',reference:'BTC-USD',field:'underlying_price',instrument:m.symbol,observed_at:new Date(q.created_at).toISOString(),received_at:new Date(summaryResponse.receivedAt).toISOString(),timestamp_basis:'provider_snapshot'},
    forward:null,discountFactor:discount,settlementReference:'paradex:BTC-USD:oracle-twap-30m:USDC',quotes:[]};chains.set(m.expiry_at,chain);}
  if(Math.abs(chain.discountFactor-discount)>1e-8)continue;
  chain.quotes.push({instrument:m.symbol,strike:m.strike_price,type:m.option_type==='CALL'?'call':'put',bid:q.bid,ask:q.ask,observedAt:q.created_at});
 }
 diagnostics.finish([...chains.values()]);
 return [...chains.values()];
}
