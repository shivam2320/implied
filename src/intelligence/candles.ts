import { z } from 'zod';
import { AppError } from '../lib/errors.js';
export type Candle = {time:number;open:number;high:number;low:number;close:number};
const values=z.array(z.number().finite());
const schema=z.object({ticks:values,open:values,high:values,low:values,close:values,status:z.string()});
export function parseCandles(value:unknown, now:number):Candle[] {
  const p=schema.parse(value);
  if(p.status!=='ok' || [p.open,p.high,p.low,p.close].some(a=>a.length!==p.ticks.length))throw new Error('Invalid candle payload');
  const rows=p.ticks.map((t,i)=>({time:Math.floor(t/1000),open:p.open[i]!,high:p.high[i]!,low:p.low[i]!,close:p.close[i]!}));
  if(rows.some(r=>r.time<=0||r.time>now/1000||Math.min(r.open,r.high,r.low,r.close)<=0||r.high<Math.max(r.open,r.close,r.low)||r.low>Math.min(r.open,r.close,r.high)))throw new Error('Invalid OHLC values');
  return [...new Map(rows.map(r=>[r.time,r])).values()].sort((a,b)=>a.time-b.time);
}
const cache=new Map<string,{fetched_at:string;candles:Candle[]}>();
export async function btcCandles(resolution:'15'|'60'|'240') {
  const cached=cache.get(resolution),now=Date.now();
  if(cached && now-Date.parse(cached.fetched_at)<30000)return {...cached,instrument:'BTC-PERPETUAL',source:'Deribit',resolution};
  try {
    const q=new URLSearchParams({instrument_name:'BTC-PERPETUAL',resolution,start_timestamp:String(now-Number(resolution)*60000*192),end_timestamp:String(now)});
    const response=await fetch(`https://www.deribit.com/api/v2/public/get_tradingview_chart_data?${q}`,{signal:AbortSignal.timeout(10000)});
    if(!response.ok)throw new Error('Upstream unavailable');
    const payload=await response.json() as {result?:unknown};
    const result={fetched_at:new Date(now).toISOString(),candles:parseCandles(payload.result,now)};
    if(!result.candles.length)throw new Error('No candles');
    cache.set(resolution,result);return {...result,instrument:'BTC-PERPETUAL',source:'Deribit',resolution};
  }catch{throw new AppError(503,'CANDLES_UNAVAILABLE','BTC candlesticks could not be loaded from Deribit. Retry the chart. Your position preview is separate.');}
}
