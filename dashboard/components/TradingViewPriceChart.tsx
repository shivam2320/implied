'use client';
import {useEffect,useRef,useState} from 'react';
import {createChart,ColorType,LineStyle,PriceScaleMode,type IPriceLine,type ISeriesApi,type IChartApi,type UTCTimestamp} from 'lightweight-charts';
import {useChartDensity,type DensitySnapshot} from './ChartDensity';
import {api} from '@/lib/api';
import type {btcCandles} from '../../src/intelligence/candles';
import s from './TradeWorkspace.module.css';
type Data=Awaited<ReturnType<typeof btcCandles>>;
export default function TradingViewPriceChart({low,high,ranged,active,onTarget,expiry,snapshot,asOf}:{snapshot?:DensitySnapshot;asOf?:string;expiry?:string|null;low:number;high:number;ranged:boolean;active:'low'|'high';onTarget:(which:'low'|'high',price:number)=>void}) {
  const host=useRef<HTMLDivElement>(null),chart=useRef<IChartApi|undefined>(undefined),series=useRef<ISeriesApi<'Candlestick'>|undefined>(undefined);
  const fitted=useRef('');
  const [densitySeries,setDensitySeries]=useState<ISeriesApi<'Candlestick'>>(),[log,setLog]=useState(false);
  const target=useRef({low,high,ranged,active,onTarget});target.current={low,high,ranged,active,onTarget};
  const [resolution,setResolution]=useState('15'),[data,setData]=useState<Data>(),[error,setError]=useState(''),[retry,setRetry]=useState(0),[move,setMove]=useState(false);
  const density=useChartDensity(data&&!error?densitySeries:undefined,snapshot,asOf,low,high,ranged);
  useEffect(()=>{const c=new AbortController();setError('');api<Data>(`/intelligence/BTC/candles?resolution=${resolution}`,{signal:c.signal}).then(d=>{if(!c.signal.aborted)setData(d);}).catch(e=>{if(!c.signal.aborted)setError(e instanceof Error?e.message:'The price chart could not load. Retry the chart.');});return()=>c.abort();},[resolution,retry]);
  useEffect(()=>{const timer=setInterval(()=>{if(document.visibilityState==='visible')setRetry(n=>n+1);},60000);return()=>clearInterval(timer);},[]);
  // Remove price lines before the chart's destruction effect disposes its canvas.
  useEffect(()=>{const cs=densitySeries;if(!cs)return;const lines:IPriceLine[]=[];if(Number.isFinite(low)&&low>0)lines.push(cs.createPriceLine({price:low,color:'#a8d8ff',lineWidth:1,lineStyle:LineStyle.Dashed,axisLabelVisible:true,title:ranged?'Lower target':'Your target'}));if(ranged&&Number.isFinite(high)&&high>0)lines.push(cs.createPriceLine({price:high,color:'#a8d8ff',lineWidth:1,lineStyle:LineStyle.Dashed,axisLabelVisible:true,title:'Upper target'}));return()=>lines.forEach(l=>cs.removePriceLine(l));},[low,high,ranged,densitySeries]);
  useEffect(()=>{if(!host.current)return;const el=host.current;
    const c=createChart(el,{autoSize:true,layout:{background:{type:ColorType.Solid,color:'#181818'},textColor:'#9da3ac',fontFamily:'Geist Mono, monospace',fontSize:11},grid:{vertLines:{color:'#252525'},horzLines:{color:'#2c2c2c'}},rightPriceScale:{borderColor:'#3b3b3b',scaleMargins:{top:.12,bottom:.1}},timeScale:{borderColor:'#3b3b3b',timeVisible:true,secondsVisible:false},crosshair:{mode:0},handleScroll:true,handleScale:true});
    const cs=c.addCandlestickSeries({upColor:'#47d2ac',downColor:'#e67e76',borderVisible:false,wickUpColor:'#47d2ac',wickDownColor:'#e67e76',priceFormat:{type:'price',precision:0,minMove:1}});chart.current=c;series.current=cs;
    setDensitySeries(cs);
    c.subscribeClick(param=>{if(!param.point)return;const p=cs.coordinateToPrice(param.point.y);if(p&&p>0)target.current.onTarget(target.current.active,Math.round(p));});
    return()=>{c.remove();chart.current=undefined;series.current=undefined;};
  },[]);
  useEffect(()=>{chart.current?.priceScale('right').applyOptions({mode:log?PriceScaleMode.Logarithmic:PriceScaleMode.Normal});},[log]);
  useEffect(()=>{if(!data||!series.current)return;series.current.setData(data.candles.map(c=>({...c,time:c.time as UTCTimestamp})));if(fitted.current!==data.resolution){chart.current?.timeScale().fitContent();fitted.current=data.resolution;}},[data]);
  const adjust=(e:React.PointerEvent<HTMLDivElement>)=>{const box=host.current?.getBoundingClientRect();if(!box)return;const price=series.current?.coordinateToPrice(e.clientY-box.top);if(price&&price>0)onTarget(active,Math.round(price));};
  return <section className={s.chartPanel} aria-label="TradingView BTC candlestick chart">
    <div className={s.chartHeading}><div><strong>BTC / USD</strong><span>Deribit perpetual</span></div><div className={s.intervals}>{[['15','15m'],['60','1h'],['240','4h']].map(([v,label])=><button key={v} aria-pressed={resolution===v} onClick={()=>{if(resolution!==v){setData(undefined);setResolution(v!);}}}>{label}</button>)}</div></div>
    <div className={s.chartExpiry}><span>Selected expiry</span>{expiry?<time dateTime={expiry}>{new Date(expiry).toLocaleString('en-GB',{day:'numeric',month:'short',year:'numeric',hour:'2-digit',minute:'2-digit',timeZone:'UTC'})} UTC</time>:<span>Select an expiry</span>}</div>
    <div className={s.candleWrap}><div ref={host} className={s.candles}/>{move&&<div className={s.dragOverlay} role="presentation" onPointerDown={e=>{e.currentTarget.setPointerCapture(e.pointerId);adjust(e);}} onPointerMove={e=>{if(e.currentTarget.hasPointerCapture(e.pointerId))adjust(e);}}/>}{!data&&<div className={s.chartStatus} role={error?'alert':'status'}>{error||'Loading candlesticks…'}{error&&<button onClick={()=>setRetry(n=>n+1)}>Retry chart</button>}</div>}</div>
    <div className={s.chartTools}><button aria-pressed={move} onClick={()=>setMove(v=>!v)}>{move?'Done moving target':'Drag target'}</button><label className={s.axisToggle}><input type="checkbox" checked={log} onChange={e=>setLog(e.target.checked)}/> Log price axis</label><span>Click a price to set {ranged?`${active==='low'?'lower':'upper'} target`:'your target'}. Scroll to zoom.</span></div>
    {snapshot&&<div className={s.densityEvidence}>{density}</div>}
    {error&&data&&<p className={s.warning}>Chart update failed. Showing candles fetched at {new Date(data.fetched_at).toLocaleTimeString('en-GB',{timeZone:'UTC'})} UTC. <button onClick={()=>setRetry(n=>n+1)}>Retry</button></p>}
    <div className={s.chartAttribution}><a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™</a><span>© 2024 TradingView, Inc. · Candles: Deribit</span></div>
  </section>;
}
