'use client';
import ParadexTrade from './ParadexTrade';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import DistributionCurve from './DistributionCurve';
import { componentsOf, summaryOf } from '@/lib/distributionHistory';
import { api } from '@/lib/api';
import { errorMessage, sourceNames, utc } from '@/lib/intelligence';
import { mixtureCdf } from '@/lib/scenario';
import { buildPosition, payoff, type Intent, type Position } from '@/lib/trade';
import { downloadFile } from '@/lib/pilot';
import type { tradeWorkspace } from '../../src/intelligence/trade';
import type { OptionQuote } from '../../src/options/types';
import type { DistributionRecord } from '@/lib/intelligence';
import TradingViewPriceChart from './TradingViewPriceChart';
import DeriveTrade from './DeriveTrade';
import s from './TradeWorkspace.module.css';

type Data = Awaited<ReturnType<typeof tradeWorkspace>>;
const usd = (n: number, digits=0) => n.toLocaleString('en-US',{style:'currency',currency:'USD',maximumFractionDigits:digits});
const date = (v: string) => new Date(v).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'UTC'});
const labels: Record<Intent,string> = {above:'Above',below:'Below',inside:'Inside range',outside:'Outside range'};
function cdf(r: DistributionRecord, p: number) {
  if(r.distribution.family==='mixture_lognormal') return mixtureCdf(p,r.distribution.params);
  return r.distribution.components.reduce((sum,c)=>sum+c.weight*mixtureCdf(p,{mu1:c.mu,mu2:c.mu,sigma1:c.sigma,sigma2:c.sigma,lambda:1}),0);
}
function useWidth() {
  const ref=useRef<HTMLDivElement>(null), [width,setWidth]=useState(1000);
  useEffect(()=>{const el=ref.current;if(!el)return;const ro=new ResizeObserver(([e])=>setWidth(Math.max(300,e!.contentRect.width)));ro.observe(el);return()=>ro.disconnect();},[]);
  return {ref,width};
}
function ProbabilityPicker({record,low,high,intent,onChange,onRange}:{record:DistributionRecord;low:number;high:number;intent:Intent;onChange:(which:'low'|'high',value:number)=>void;onRange:(low:number,high:number)=>void}) {
  const density=useMemo(()=>({components:componentsOf(record),median:summaryOf(record).median,spot:record.spot,strikeCount:new Set((record.inputs as OptionQuote[]).map(q=>q.strike)).size}),[record]);
  const ranged=intent==='inside'||intent==='outside';
  const q=(p:number)=>{const c=density.components;let a=Math.exp(Math.min(...c.map(v=>v.mu-8*v.sigma))),b=Math.exp(Math.max(...c.map(v=>v.mu+8*v.sigma)));for(let i=0;i<80;i++){const m=(a+b)/2;if(cdf(record,m)<p)a=m;else b=m;}return Math.round((a+b)/2);};
  return <div className={s.sharedCurve}>
    <DistributionCurve v2={null} density={density} densityLabel="Options-implied distribution · finish at expiry" editorial showDiagnostics={false} tradeControl={{kind:intent==='inside'?'between':intent,low,high,onPrice:(handle,price)=>onChange(handle==='upper'?'high':'low',Math.round(price))}}/>
    <div className={s.curvePresets}><span>{ranged?'Set range':'Set target'}</span>{ranged?[50,80,90].map(n=><button key={n} onClick={()=>onRange(q((1-n/100)/2),q((1+n/100)/2))}>Central {n}%</button>):<>{[-5,0,5].map(n=><button key={n} onClick={()=>onChange('low',Math.round(record.spot*(1+n/100)))}>{n===0?'Spot':`${n>0?'+':''}${n}%`}</button>)}<button onClick={()=>onChange('low',Math.round(density.median))}>Median</button></>}</div>
    <div className={s.targetSliders}>{(ranged?['low','high']:['low']).map(handle=><label key={handle}>{ranged?(handle==='low'?'Lower target':'Upper target'):'Target'} · {usd(handle==='low'?low:high)}<input aria-label={`${handle} target slider`} type="range" min={Math.min(q(.01),low)} max={Math.max(q(.99),ranged?high:low)} step="1" value={handle==='low'?low:high} onChange={e=>onChange(handle as 'low'|'high',Number(e.target.value))}/></label>)}</div>
    {ranged&&<p className={s.rangeOdds}>Below {(cdf(record,low)*100).toFixed(1)}% · Inside {((cdf(record,high)-cdf(record,low))*100).toFixed(1)}% · Above {((1-cdf(record,high))*100).toFixed(1)}%</p>}
  </div>;
}
function PayoffChart({position,spot}:{position:Position;spot:number}) {
  const [probe,setProbe]=useState<number|null>(null);
  const {ref,width}=useWidth(),clip=useId().replace(/:/g,'');const min=Math.min(...position.legs.map(l=>l.strike),spot)*.94,max=Math.max(...position.legs.map(l=>l.strike),spot)*1.06;
  const values=[min,...position.legs.map(l=>l.strike),...position.breakevens,max].sort((a,b)=>a-b);
  const left=64,right=width-16,top=25,bottom=190,lo=-position.maxLoss*1.2,hi=Math.max(position.maxProfit,position.maxLoss*.2)*1.2;
  const x=(n:number)=>left+(n-min)/(max-min)*(right-left),y=(n:number)=>bottom-(n-lo)/(hi-lo)*(bottom-top);
  const coordinates=values.map(n=>`${x(n)},${y(payoff(position,n))}`).join(' ');
  const ticks=[0];for(const v of [-position.maxLoss,position.maxProfit])if(ticks.every(t=>Math.abs(y(t)-y(v))>=18))ticks.push(v);
  const price=Math.round(Math.max(min,Math.min(max,probe??spot))),pnl=payoff(position,price);
  const explore=(e:PointerEvent<SVGSVGElement>)=>{const matrix=e.currentTarget.getScreenCTM();if(!matrix)return;const px=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse()).x;setProbe(Math.round(Math.max(min,Math.min(max,min+(px-left)/(right-left)*(max-min)))));};
  return <div ref={ref} className={s.payoffChart}><div className={s.inspectReadout}><span>BTC at expiry <strong>{usd(price)}</strong></span><span className={pnl>=0?s.buy:s.loss}>P&amp;L <strong>{pnl>=0?'+':'−'}{usd(Math.abs(pnl),2)}</strong></span></div><svg tabIndex={0} onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'){e.preventDefault();setProbe(Math.max(min,Math.min(max,price+(e.key==='ArrowRight'?1:-1)*(max-min)/100)));}}} onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);explore(e);}} onPointerMove={explore} viewBox={`0 0 ${width} 230`} role="img" aria-label={`Estimated expiration payoff. Maximum loss ${usd(position.maxLoss,2)}; best result ${usd(position.maxProfit,2)}.`}>
    {ticks.map((v,i)=><g key={i}><line x1={left} x2={right} y1={y(v)} y2={y(v)} className={s.grid}/><text x={left-8} y={y(v)+4} textAnchor="end">{usd(v)}</text></g>)}
    <defs><clipPath id={`${clip}-gain`}><rect x="0" y="0" width={width} height={y(0)}/></clipPath><clipPath id={`${clip}-loss`}><rect x="0" y={y(0)} width={width} height={230-y(0)}/></clipPath></defs>
    {(['gain','loss'] as const).map(zone=><g key={zone} clipPath={`url(#${clip}-${zone})`}><polygon points={`${x(min)},${y(0)} ${coordinates} ${x(max)},${y(0)}`} fill={zone==='gain'?'#47d2ac18':'#f29c9218'}/><polyline points={coordinates} fill="none" stroke={zone==='gain'?'#62d7af':'#f29c92'} strokeWidth="2"/></g>)}
    <line x1={x(price)} x2={x(price)} y1={top} y2={bottom} stroke="#8a9994" strokeDasharray="3 4"/>
    <circle cx={x(price)} cy={y(pnl)} r="5" fill={pnl>=0?'#62d7af':'#f29c92'} stroke="#080d0b" strokeWidth="2"/>
    {position.breakevens.map(v=><circle key={v} cx={x(v)} cy={y(0)} r="4" fill="#ff734b"><title>Break-even {usd(v,2)}</title></circle>)}
    {[min,(min+max)/2,max].map(v=><text key={v} x={x(v)} y="217" textAnchor={v===min?'start':v===max?'end':'middle'}>{usd(v)}</text>)}
  </svg><p className={s.subtle}>Hover or drag to explore price and profit/loss. Use arrow keys when the chart is focused.</p></div>;
}
export default function TradeWorkspace({refreshTick=0}:{refreshTick?:number}) {
  const [source,setSource]=useState('derive'),[expiry,setExpiry]=useState(''),[revision,setRevision]=useState(0),[data,setData]=useState<Data>(),[error,setError]=useState(''),[choices,setChoices]=useState<Data['expiries']>([]),[busy,setBusy]=useState(false);
  const [intent,setIntent]=useState<Intent>('above'),[low,setLow]=useState(0),[high,setHigh]=useState(0),[budget,setBudget]=useState('100'),[fees,setFees]=useState('0'),[clock,setClock]=useState(Date.now()),[active,setActive]=useState<'low'|'high'>('low'),[scenario,setScenario]=useState<number>();
  const identity=useRef(''),intentRef=useRef<Intent>('above');
  useEffect(()=>{const timer=setInterval(()=>setClock(Date.now()),15000);const poll=setInterval(()=>{if(document.visibilityState==='visible')setRevision(n=>n+1);},60000);return()=>{clearInterval(timer);clearInterval(poll);};},[]);
  useEffect(()=>{const c=new AbortController();setBusy(true);setError('');api<Data>(`/intelligence/BTC/trade?${new URLSearchParams({source,...(expiry?{expires_at:expiry}:{})})}`,{signal:c.signal}).then(d=>{if(c.signal.aborted)return;setData(d);setChoices(d.expiries);setClock(Date.now());if(d.record && identity.current!==`${source}:${d.record.expires_at}`){identity.current=`${source}:${d.record.expires_at}`;setLow(Math.round(d.record.spot*(intentRef.current==='above'?1.03:.97)));setHigh(Math.round(d.record.spot*1.03));setScenario(undefined);}}).catch(e=>{if(!c.signal.aborted)setError(errorMessage(e));}).finally(()=>{if(!c.signal.aborted)setBusy(false);});return()=>c.abort();},[source,expiry,revision,refreshTick]);
  const r=data?.record,ranged=intent==='inside'||intent==='outside';
  const inputs=(r?.inputs??[]) as OptionQuote[];
  const expired=!!r&&Date.parse(r.expires_at!)<=clock;
  const old=!!r&&clock-Date.parse(r.observed_at)>180000;
  const valid=!!r&&r.quality.usable&&!expired&&!r.quality.flags.some(f=>['future_quote','availability_time_unknown'].includes(f));
  // A preview is a frozen estimate at the quote observation. Its payoff does not disappear when the clock advances.
  const built=useMemo(()=>valid?buildPosition(inputs,intent,low,high,Number(budget),Number(fees),Date.parse(r!.observed_at)):{position:null,error:expired?'This expiry has passed. Choose a later date.':'Options prices are unavailable for this expiry. Choose another date or refresh quotes.'},[r,intent,low,high,budget,fees,valid,expired]);
  const p=built.position;
  const targetPrice=ranged?(intent==='outside'&&p?Math.min(...p.legs.map(l=>l.strike)):(low+high)/2):low, closing=Math.round(scenario??targetPrice);
  const atTarget=p?payoff(p,closing):null;
  const changeTarget=(which:'low'|'high',value:number)=>{if(!Number.isFinite(value)||value<0)return;setScenario(undefined);if(value===0){if(which==='low')setLow(0);else setHigh(0);return;}if(which==='high')setHigh(Math.max(low+1,value));else setLow(ranged?Math.min(high-1,value):value);};
  const changeIntent=(next:Intent)=>{setIntent(next);intentRef.current=next;setScenario(undefined);setActive('low');if(r){setLow(Math.round(r.spot*(next==='above'?1.03:.97)));setHigh(Math.round(r.spot*1.03));}};
  const chance=valid&&r?Math.max(0,Math.min(1,intent==='above'?1-cdf(r,low):intent==='below'?cdf(r,low):intent==='inside'?cdf(r,high)-cdf(r,low):1-cdf(r,high)+cdf(r,low))):null;
  const exportDraft=()=>{if(!p||!r)return;downloadFile('implied-position-preview.json',JSON.stringify({mode:'recorded_quote_simulation',source,expiry:r.expires_at,snapshot_id:r.id,observed_at:r.observed_at,stale:old,intent,targets:{low,high},position:p,scenario:{closing_price:closing,pnl:atTarget},assumptions:['Buy at recorded ask; sell at recorded bid. Frozen estimate, not an executable quote.','Continuous BTC-equivalent sizing; venue increments, depth, collateral and liquidation are not modeled.','USD cash-flow P&L: entry premiums valued at entry index; settlement valued in USD at expiry. Not BTC-account P&L; collateral FX excluded. User-entered fees only.']},null,2),'application/json');};
  return <section className={s.workspace}>
    <header className={s.header}><div><h1>Trade BTC</h1><p>Pick your view. Set your risk. See what happens.</p></div><span className={s.previewTag}>Preview · trading requires wallet approval</span></header>
    <div className={s.tradeLayout}>
      <div className={s.chartPair}>
        <TradingViewPriceChart snapshot={!busy&&!error?r??undefined:undefined} asOf={data?.as_of} expiry={expiry||r?.expires_at} low={low||r?.spot||0} high={high} ranged={ranged} active={active} onTarget={changeTarget}/>
        <section className={s.probabilityPanel} aria-labelledby="probability-title">
          <div className={s.chartHeading}><strong id="probability-title">BTC probability curve</strong><span>At expiry</span></div>
          <div className={s.curveControls}>
        <label>When?<select aria-label="Expiry" value={expiry||r?.expires_at||''} disabled={!choices.length} onChange={e=>{setExpiry(e.target.value);setData(undefined);}}>{!choices.length&&<option value="">{busy?'Loading dates…':'No dates available'}</option>}{choices.map(e=><option key={e.expires_at} value={e.expires_at}>{date(e.expires_at)} UTC</option>)}</select></label>
        <fieldset className={s.viewChoice}><legend>I think BTC will finish…</legend><div className={s.intents}>{(Object.keys(labels) as Intent[]).map(v=><button key={v} aria-pressed={intent===v} onClick={()=>changeIntent(v)}>{labels[v]}</button>)}</div></fieldset>
          </div>
          {r?<><ProbabilityPicker record={r} low={low} high={high} intent={intent} onChange={changeTarget} onRange={(a,b)=>{setLow(a);setHigh(b);setScenario(undefined);}}/><div className={s.chanceSummary}><span>Market-implied chance of your view</span><strong>{chance==null?'—':`${(chance*100).toFixed(0)}%`}</strong></div><p className={s.curveHint}>Click or drag the orange target. This is not your chance of profit.</p></>:<p className={s.curveHint}>{busy?'Loading the probability curve…':'No curve available. Choose another expiry or refresh.'}</p>}
        </section>
      </div>
      <div className={s.marketColumn}>
        <section className={s.payoffPanel} aria-labelledby="payoff-title"><div className={s.sectionHeading}><h2 id="payoff-title">What could I make or lose?</h2><span>At expiry, after your fee estimate</span></div>
          {p&&r?<>
            <div className={s.scenarioResult}><label>If BTC settles at<input aria-label="Test closing price" type="number" min="1" step="100" value={Math.round(closing)} onChange={e=>{const n=Number(e.target.value);if(n>0&&Number.isFinite(n))setScenario(n);}}/></label><div><span>{atTarget!>=0?'Your profit':'Your loss'}</span><strong className={atTarget!>=0?s.buy:s.loss}>{atTarget!>=0?'+':'−'}{usd(Math.abs(atTarget!),2)}</strong></div></div>
            <PayoffChart position={p} spot={closing}/>
            <div className={s.breakEven}><span>{p.breakevens.length?'Break-even price'+(p.breakevens.length>1?'s':''):'Profit zone'}</span><strong>{p.breakevens.length?p.breakevens.map(v=>usd(v,2)).join(' and '):'No profitable closing price'}</strong></div>
            <p className={s.subtle}>USD cash-flow profit/loss, not total payout or exchange-account P&L. {p.fees===0?'Fees are excluded; add an estimate in settings.':`Includes ${usd(p.fees,2)} estimated fees.`}</p>
          </>:<div className={s.previewProblem} role="status"><strong>{busy&&!r?'Loading your position…':'Your preview needs an adjustment'}</strong><p>{busy&&!r?'Fetching option prices for your expiry.':built.error}</p><button onClick={()=>setRevision(n=>n+1)}>Refresh option prices</button></div>}
        </section>
      </div>
      <aside className={s.ticket} aria-labelledby="ticket-title">
        <div className={s.sectionHeading}><h2 id="ticket-title">Build your trade</h2><button className={s.textButton} onClick={()=>setRevision(n=>n+1)} disabled={busy}>{busy?'Updating…':'Refresh'}</button></div>
        <div className={s.targets}><label>{ranged?'Lower price':'Target price'} · USD<input aria-label={ranged?'Lower target':'Target price'} type="number" min="1" step="100" value={Math.round(low)||''} onFocus={()=>setActive('low')} onChange={e=>changeTarget('low',Number(e.target.value))}/></label>{ranged&&<label>Upper price · USD<input aria-label="Upper target" type="number" min={Math.round(low)+1} step="100" value={Math.round(high)||''} onFocus={()=>setActive('high')} onChange={e=>changeTarget('high',Number(e.target.value))}/></label>}</div>
        {p&&<div className={s.targetOutcome}><span>{intent==='outside'?'At an outside price':ranged?'At the middle of your range':'At your target'} {usd(targetPrice)}</span><strong className={payoff(p,targetPrice)>=0?s.buy:s.loss}>{payoff(p,targetPrice)>=0?'+':'−'}{usd(Math.abs(payoff(p,targetPrice)),2)}</strong><small>Estimated profit/loss at expiry{p.fees===0?' · excludes fees':''}</small></div>}
        {ranged&&<div className={s.handleChoice}><span>Chart edits</span><button aria-pressed={active==='low'} onClick={()=>setActive('low')}>Lower price</button><button aria-pressed={active==='high'} onClick={()=>setActive('high')}>Upper price</button></div>}
        <label className={s.riskInput}>Preview loss budget · USD<input aria-label="Risk budget" type="number" min="1" step="10" value={budget} onChange={e=>setBudget(e.target.value)}/></label><div className={s.budgetPresets}>{[50,100,250,500].map(n=><button key={n} aria-pressed={Number(budget)===n} onClick={()=>setBudget(String(n))}>{usd(n)}</button>)}</div>
        {p?<><div className={s.outcomes}><div><span>Estimated max loss</span><strong className={s.loss}>{usd(p.maxLoss,2)}</strong></div><div><span>{p.maxProfit>0?'Estimated max profit':'Best possible result'}</span><strong className={p.maxProfit>0?s.buy:s.loss}>{usd(p.maxProfit,2)}</strong></div></div>
          {p.maxProfit<=0&&<p className={s.warning} role="status">At these option prices and fees, no closing price produces a profit. Your payoff is still shown. Try another target, expiry or fee estimate.</p>}
          <button className={s.export} onClick={exportDraft}>Save trade draft</button><p className={s.noOrder}>Downloads a preview. No money moves.</p>{old&&<p className={s.warning}>Using older option quotes from {date(r!.observed_at)} UTC. Refresh for a newer estimate.</p>}
          <details className={s.positionDetails}><summary>How this trade is built <span>{p.legs.length} options</span></summary><h3>{p.name}</h3><p className={s.subtle}>Uses {usd(p.lower)} / {usd(p.upper)} quoted strikes. Hypothetical size: ≈{p.quantity.toFixed(8)} BTC-equivalent per leg.</p><div className={s.legs}>{p.legs.map(l=><div key={l.instrument}><span className={l.side===1?s.buy:s.sell}>{l.side===1?'Buy':'Sell'}</span><strong>{usd(l.strike)} {l.type}</strong><span>{usd(l.premium*p.quantity,2)}</span></div>)}</div><div className={s.cost}><span>{p.entry>=0?'Premium paid':'Premium received'}</span><strong>{usd(Math.abs(p.entry*p.quantity),2)}</strong></div></details>
        </>:<p className={s.warning} role="status">{busy&&!r?'Loading option prices…':built.error}</p>}
        {p&&r&&source==='derive'&&<DeriveTrade position={p} expiry={r.expires_at!} budget={budget} tradeKey={`${source}:${r.expires_at}:${intent}:${low}:${high}:${budget}:${fees}`}/>}
        {p&&r&&source==='paradex'&&<ParadexTrade position={p} expiry={r.expires_at!} budget={budget} tradeKey={`${source}:${r.expires_at}:${intent}:${low}:${high}:${budget}:${fees}`}/>}
        {!['derive','paradex'].includes(source)&&<p className={s.subtle}>Live trading is available for Derive and Paradex. Choose a venue under price source.</p>}
        <details className={s.settings}><summary>Fees &amp; price source</summary><label>Total estimated fees · USD<input aria-label="Fee estimate" type="number" min="0" step="1" value={fees} onChange={e=>setFees(e.target.value)}/></label><label>Options venue<select aria-label="Options venue" value={source} onChange={e=>{setSource(e.target.value);setExpiry('');setChoices([]);setData(undefined);}}>{['deribit','derive','delta-india','delta-global','paradex'].map(v=><option key={v} value={v}>{sourceNames[v as keyof typeof sourceNames]}</option>)}</select></label><p>The price chart always shows Deribit BTC perpetual candles. The chosen venue supplies the options estimate. Deribit premiums are converted from BTC at the recorded index price; BTC settlement is valued in USD at expiry. This differs from BTC-account P&L and excludes collateral currency exposure.</p></details>
      </aside>
    </div>
    {error&&<p className={s.warning} role="alert">{error}{r?' Your previous quote estimate is still shown.':''}</p>}
    {r&&<footer className={s.audit}><span>{old?'Older quote estimate':'Quote estimate'} · {sourceNames[source as keyof typeof sourceNames]} · {utc(r.observed_at)} · updates every minute</span><details><summary>Understand this preview</summary><p>Payoffs use buys at recorded asks and sells at recorded bids. They remain visible as frozen estimates if quotes age; they are not executable prices. Options probabilities describe the quoted market’s fitted risk-neutral distribution, not a forecast. Targets snap to available strikes in the position. A below-target view may have a target above the current price.</p><p>USD-equivalent expiration profit/loss with continuous BTC-equivalent sizing. Venue order increments, order-book depth, collateral, funding and liquidation are not modeled. Maximum loss is terminal strategy loss, not account liquidation risk. Fees are excluded unless you enter an estimate.</p><p>Snapshot {r.id}. Settlement {r.settlement_reference}. Flags: {r.quality.flags.join(', ')}.</p></details></footer>}
  </section>;
}
