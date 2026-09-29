'use client';
import { useEffect, useRef, useState } from 'react';
import { createChart, ColorType, LineStyle, CrosshairMode, type IChartApi, type ISeriesApi, type IPriceLine } from 'lightweight-charts';
import { usd, num } from '@/lib/format';

// Real TradingView candles (lightweight-charts) with our market-implied
// exact-settlement terminal and barrier-held levels overlaid as native price lines:
//   decent → yellow · strong → orange · very_strong → red.

type Candle = { time: number; open: number; high: number; low: number; close: number };
type Level = { price: number; certainty: number; strength: string; basis?: 'terminal' | 'barrier'; event?: string };

const TF = {
  hourly: { label: '6H', binance: '5m', limit: 72, cbGran: 300 },
  daily: { label: '24H', binance: '15m', limit: 96, cbGran: 900 },
  weekly: { label: '7D', binance: '1h', limit: 168, cbGran: 3600 },
  monthly: { label: '30D', binance: '4h', limit: 180, cbGran: 21600 },
  longer: { label: 'Long', binance: '1d', limit: 180, cbGran: 86400 },
} as const;
type TfKey = keyof typeof TF;

const TIER_COLOR: Record<string, string> = { decent: '#f5c518', strong: '#ff8a00', very_strong: '#f6465d' };

async function fetchCandles(asset: string, tf: TfKey): Promise<Candle[]> {
  const cfg = TF[tf];
  const base = (asset || 'BTC').toUpperCase();
  try {
    const r = await fetch(`https://api.binance.com/api/v3/klines?symbol=${base}USDT&interval=${cfg.binance}&limit=${cfg.limit}`);
    if (!r.ok) throw new Error('binance');
    const j = await r.json();
    return j.map((k: any[]) => ({ time: Math.floor(k[0] / 1000), open: +k[1], high: +k[2], low: +k[3], close: +k[4] }));
  } catch {
    try {
      const r = await fetch(`https://api.exchange.coinbase.com/products/${base}-USD/candles?granularity=${cfg.cbGran}`);
      if (!r.ok) throw new Error('coinbase');
      const j = await r.json(); // [time, low, high, open, close, volume] desc
      return j.slice(0, cfg.limit).reverse().map((k: any[]) => ({ time: k[0], open: +k[3], high: +k[2], low: +k[1], close: +k[4] }));
    } catch {
      return [];
    }
  }
}

export default function LevelsHeatmap({ lv, asset }: { lv: any; asset: string }) {
  const elRef = useRef<HTMLDivElement>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<'Candlestick'> | null>(null);
  const linesRef = useRef<IPriceLine[]>([]);
  const [status, setStatus] = useState('loading price…');

  const canonical = Array.isArray(lv);
  const windowFor = (k: TfKey) => canonical ? lv.find((x: any) => x.bucket === k) : lv?.[k];
  const available = (Object.keys(TF) as TfKey[]).filter((k) => {
    const w = windowFor(k);
    const range = canonical ? w?.range_bands : w?.range;
    return w && ((w.support?.length) || (w.resistance?.length) || (w.barrier_support?.length) || (w.barrier_resistance?.length) || (range && (range.decent || range.strong || range.very_strong)));
  });
  const [tfSel, setTfSel] = useState<TfKey | ''>('');
  const tf: TfKey = tfSel && available.includes(tfSel) ? tfSel : available.includes('daily') ? 'daily' : available[0] || 'daily';

  // create chart once
  useEffect(() => {
    const el = elRef.current;
    if (!el) return;
    const chart = createChart(el, {
      autoSize: true,
      layout: { background: { type: ColorType.Solid, color: '#06070a' }, textColor: '#9aa0aa', fontSize: 11 },
      grid: { vertLines: { color: 'rgba(255,255,255,.04)' }, horzLines: { color: 'rgba(255,255,255,.04)' } },
      rightPriceScale: { borderColor: 'rgba(255,255,255,.08)' },
      timeScale: { borderColor: 'rgba(255,255,255,.08)', timeVisible: true, secondsVisible: false },
      crosshair: { mode: CrosshairMode.Normal },
    });
    const series = chart.addCandlestickSeries({ upColor: '#0ecb81', downColor: '#f6465d', borderVisible: false, wickUpColor: '#0ecb81', wickDownColor: '#f6465d' });
    chartRef.current = chart;
    seriesRef.current = series;
    return () => { chart.remove(); chartRef.current = null; seriesRef.current = null; linesRef.current = []; };
  }, []);

  // load candles when asset/timeframe change
  useEffect(() => {
    let on = true;
    setStatus('loading price…');
    fetchCandles(asset, tf).then((c) => {
      if (!on || !seriesRef.current) return;
      if (!c.length) { setStatus('price feed unavailable'); return; }
      seriesRef.current.setData(c as any);
      chartRef.current?.timeScale().fitContent();
      setStatus('');
    });
    return () => { on = false; };
  }, [asset, tf]);

  // (re)draw terminal levels, barrier-held levels and ranges as distinct lines.
  useEffect(() => {
    const s = seriesRef.current;
    if (!s) return;
    linesRef.current.forEach((l) => s.removePriceLine(l));
    linesRef.current = [];
    const w = windowFor(tf);
    if (!w) return;
    const add = (price: number, color: string, lineWidth: 1 | 2, lineStyle: LineStyle, title: string) =>
      linesRef.current.push(s.createPriceLine({ price, color, lineWidth, lineStyle, axisLabelVisible: true, title }));

    (w.support || []).forEach((l: Level) => add(l.price, TIER_COLOR[l.strength] || '#f5c518', 2, LineStyle.Solid, `Finish above · ${num(l.certainty * 100, 0)}%`));
    (w.resistance || []).forEach((l: Level) => add(l.price, TIER_COLOR[l.strength] || '#f5c518', 2, LineStyle.Solid, `Finish below · ${num(l.certainty * 100, 0)}%`));
    (w.barrier_support || []).forEach((l: Level) => add(l.price, TIER_COLOR[l.strength] || '#f5c518', 2, LineStyle.Dashed, `No dip to · ${num(l.certainty * 100, 0)}%`));
    (w.barrier_resistance || []).forEach((l: Level) => add(l.price, TIER_COLOR[l.strength] || '#f5c518', 2, LineStyle.Dashed, `Not reach · ${num(l.certainty * 100, 0)}%`));
    // expected-range band edges (dotted, faint, labelled)
    (['decent', 'strong', 'very_strong'] as const).forEach((k) => {
      const b = (canonical ? w.range_bands : w.range)?.[k];
      const tag = k === 'very_strong' ? 'Range (wide)' : k === 'strong' ? 'Range' : 'Range (tight)';
      if (b) { add(b.low, TIER_COLOR[k], 1, LineStyle.Dotted, tag); add(b.high, TIER_COLOR[k], 1, LineStyle.Dotted, tag); }
    });
  }, [lv, tf]);

  return (
    <div>
      <div style={{ display: 'flex', gap: 8, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center' }}>
        <span style={{ fontSize: 11, fontWeight: 700, letterSpacing: 0.8, color: 'var(--muted)', textTransform: 'uppercase', marginRight: 2 }}>Timeframe</span>
        {available.length
          ? available.map((k) => {
              const on = k === tf;
              return (
                <button key={k} onClick={() => setTfSel(k)} style={{
                  padding: '7px 16px', fontSize: 13, fontWeight: 700, cursor: 'pointer', borderRadius: 8,
                  background: on ? 'var(--green)' : 'var(--panel2)', color: on ? '#000' : 'var(--text)',
                  border: '1px solid ' + (on ? 'var(--green)' : 'var(--line)'),
                }}>{TF[k].label}</button>
              );
            })
          : <span className="sticker">no levels yet</span>}
        <span className="sticker" style={{ marginLeft: 'auto' }}>{windowFor(tf) ? `${canonical ? 'exact settlement' : `${windowFor(tf).market_count} markets`} · live ${asset} price` : ''}{status ? ' · ' + status : ''}</span>
      </div>

      <div ref={elRef} style={{ width: '100%', height: 480, borderRadius: 12, overflow: 'hidden', border: '1px solid var(--line)' }} />

      <div className="legend" style={{ marginTop: 10 }}>
        <span><i style={{ background: TIER_COLOR.decent }} />Decent</span>
        <span><i style={{ background: TIER_COLOR.strong }} />Strong</span>
        <span><i style={{ background: TIER_COLOR.very_strong }} />Very strong</span>
        <span className="muted">· solid = terminal event · dashed = barrier-held event · dotted = terminal range · exact settlement only</span>
      </div>
    </div>
  );
}
