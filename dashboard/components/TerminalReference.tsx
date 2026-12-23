'use client';
import { useEffect, useRef, useState } from 'react';
import { createChart, ColorType, PriceScaleMode, LineStyle, type IChartApi, type AutoscaleInfoProvider, type UTCTimestamp } from 'lightweight-charts';
import type { OverlayContract } from '../../src/intelligence/overlay';
import { intervalProbability, overlayResponse } from '../../src/intelligence/overlay';
import { DensityPrimitive } from '@/lib/densityPrimitive';
import { percent, utc, type Series } from '@/lib/intelligence';
import s from './TerminalReference.module.css';

type Candle = { time: number; open: number; high: number; low: number; close: number };
async function read<T>(params: Record<string, string>, signal: AbortSignal): Promise<T> {
  const response = await fetch(`/api/terminal?${new URLSearchParams(params)}`, { signal, cache: 'no-store' });
  const body = await response.json();
  if (!response.ok) throw new Error(body.error || 'Reference data unavailable');
  return body.data as T;
}

export default function TerminalReference() {
  const [series, setSeries] = useState<Series[]>([]), [selection, setSelection] = useState('');
  const [overlay, setOverlay] = useState<OverlayContract>(), [candles, setCandles] = useState<Candle[]>([]);
  const [error, setError] = useState(''), [loading, setLoading] = useState(false), [retry, setRetry] = useState(0);
  const [log, setLog] = useState(false), [low, setLow] = useState(''), [high, setHigh] = useState('');
  const [mass, setMass] = useState<number>(), [now, setNow] = useState(Date.now());
  const host = useRef<HTMLDivElement>(null), chart = useRef<IChartApi | undefined>(undefined);
  const primitive = useRef<DensityPrimitive | undefined>(undefined), target = useRef<'low' | 'high'>('low');
  useEffect(() => {
    const abort = new AbortController();
    read<{ series: Series[] }>({ mode: 'series' }, abort.signal).then(data => {
      setSeries(data.series);
    }).catch(e => { if (!abort.signal.aborted) setError(e.message); });
    return () => abort.abort();
  }, [retry]);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1_000); return () => clearInterval(timer); }, []);
  useEffect(() => {
    const abort = new AbortController();
    setOverlay(undefined); setCandles([]); setMass(undefined); setError(''); setLoading(false);
    if (!selection) return () => abort.abort();
    const selected = JSON.parse(selection) as Series;
    setLoading(true);
    Promise.all([
      read<{ as_of: string; distributions: { id: string }[] }>({ mode: 'snapshot', expiry: selected.expires_at, model: selected.model_version }, abort.signal)
        .then(async data => {
          if (!data.distributions[0]) throw new Error('No recorded snapshot for this exact expiry and model.');
          const contract = await read<OverlayContract>({ mode: 'overlay', id: data.distributions[0].id, as_of: data.as_of }, abort.signal);
          const parsed = overlayResponse.safeParse(contract);
          if (!parsed.success) throw new Error('Invalid overlay contract.');
          return parsed.data;
        }),
      read<{ candles: Candle[] }>({ mode: 'candles' }, abort.signal),
    ]).then(([contract, data]) => {
      if (abort.signal.aborted) return;
      if (contract.snapshot.expires_at !== selected.expires_at || contract.snapshot.model_version !== selected.model_version) throw new Error('Snapshot identity mismatch.');
      setOverlay(contract); setCandles(data.candles);
      setLow(String(Math.round(contract.plot?.quantiles.p25 ?? contract.snapshot.spot * .9)));
      setHigh(String(Math.round(contract.plot?.quantiles.p75 ?? contract.snapshot.spot * 1.1)));
    }).catch(e => { if (!abort.signal.aborted) setError(e.message); })
      .finally(() => { if (!abort.signal.aborted) setLoading(false); });
    return () => abort.abort();
  }, [selection, retry]);
  const expired = overlay?.snapshot.expires_at ? Date.parse(overlay.snapshot.expires_at) <= now : false;
  const stale = overlay ? now >= Date.parse(overlay.valid_until) || overlay.availability === 'stale' : false;
  const drawable = overlay?.plot && overlay.availability === 'available' && !expired && !stale && !error;
  useEffect(() => {
    if (!host.current || !candles.length || !drawable || !overlay?.plot) return;
    const c = createChart(host.current, {
      autoSize: true, layout: { background: { type: ColorType.Solid, color: '#0b1414' }, textColor: '#a5bdb8' },
      grid: { vertLines: { color: '#182829' }, horzLines: { color: '#182829' } },
      rightPriceScale: { mode: log ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal, borderColor: '#304545' },
      timeScale: { timeVisible: true }, handleScale: true, handleScroll: true,
    });
    const cs = c.addCandlestickSeries({ upColor: '#47d2ac', downColor: '#e67e76', borderVisible: false,
      wickUpColor: '#47d2ac', wickDownColor: '#e67e76' });
    cs.setData(candles.map(row => ({ ...row, time: row.time as UTCTimestamp })));
    const plot = overlay.plot;
    const autoscaleInfoProvider: AutoscaleInfoProvider = original => {
      const info = original();
      return info ? { ...info, priceRange: { minValue: Math.min(info.priceRange.minValue, plot.quantiles.p05),
        maxValue: Math.max(info.priceRange.maxValue, plot.quantiles.p95) } } : null;
    };
    cs.applyOptions({ autoscaleInfoProvider });
    const p = new DensityPrimitive(plot, [Number(low), Number(high)], setMass);
    cs.attachPrimitive(p); primitive.current = p; chart.current = c;
    for (const [label, value] of [['5%', plot.quantiles.p05], ['50%', plot.quantiles.median], ['95%', plot.quantiles.p95]] as const) {
      cs.createPriceLine({ price: value, color: '#6b958a', lineWidth: 1, lineStyle: LineStyle.Dashed, axisLabelVisible: true, title: label });
    }
    c.subscribeClick(event => {
      if (!event.point) return;
      const price = cs.coordinateToPrice(event.point.y);
      if (price === null || price <= 0) return;
      (target.current === 'low' ? setLow : setHigh)(price.toFixed(2));
      target.current = target.current === 'low' ? 'high' : 'low';
    });
    c.timeScale().fitContent();
    return () => { cs.detachPrimitive(p); c.remove(); primitive.current = undefined; chart.current = undefined; };
    // Interval changes update the primitive without rebuilding or resetting the chart.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candles, overlay, drawable]);
  useEffect(() => { chart.current?.priceScale('right').applyOptions({ mode: log ? PriceScaleMode.Logarithmic : PriceScaleMode.Normal }); }, [log]);
  const validInterval = Number.isFinite(Number(low)) && Number.isFinite(Number(high)) && Number(low) > 0 && Number(high) > Number(low);
  useEffect(() => { primitive.current?.setInterval(validInterval ? [Number(low), Number(high)] : [0, 0]); }, [low, high, validInterval]);
  const probability = drawable && validInterval ? intervalProbability(Number(low), Number(high), overlay.plot!.components) : undefined;
  const status = error ? 'Unavailable' : loading ? 'Loading' : expired ? 'Expired' : stale ? 'Stale — refresh required' : overlay?.availability ?? 'Choose an expiry';
  return <main className={s.page}>
    <header className={s.header}><div><a href="/dashboard">← Implied</a><h1>Terminal reference</h1><p>BTC / USD · Deribit options · Risk-neutral terminal distribution</p></div><span className={s.badge}>LOCAL REFERENCE · v1</span></header>
    <section className={s.controls}>
      <label>Exact expiry / model<select value={selection} onChange={e => { setOverlay(undefined); setCandles([]); setSelection(e.target.value); }}>
        <option value="">Choose an expiry</option>{series.map(row => <option key={`${row.expires_at}:${row.model_version}`} value={JSON.stringify({ expires_at: row.expires_at, model_version: row.model_version })}>{utc(row.expires_at)} · {row.model_version}</option>)}
      </select></label>
      <button onClick={() => { setOverlay(undefined); setCandles([]); setRetry(v => v + 1); }}>Refresh</button>
      <label><input type="checkbox" checked={log} onChange={e => setLog(e.target.checked)} /> Log price axis</label>
    </section>
    <div className={s.state} role="status">{status}</div>{error && <p role="alert">{error}</p>}
    {overlay?.snapshot.quality.flags.includes('synthetic_fixture_not_live_data') && <p className={s.state}>Synthetic demonstration — not live market data</p>}
    <section className={s.panel} aria-label="BTC price chart with aligned probability density">
      <div ref={host} className={s.chart} />
      {!drawable && <div className={s.empty}>Density withheld until a fresh, usable snapshot is selected.</div>}
    </section>
    <section className={s.controls}>
      <label>Lower price (USD/BTC)<input type="number" min="0" value={low} onChange={e => setLow(e.target.value)} /></label>
      <label>Upper price (USD/BTC)<input type="number" min="0" value={high} onChange={e => setHigh(e.target.value)} /></label>
      <strong>{probability === undefined ? 'Interval unavailable' : `${percent(probability)} inside interval`}</strong>
    </section>
    <p className={s.note}>Click the chart to alternate lower/upper bounds. Drag or scroll to pan/zoom. Dashed lines: 5%, 50%, 95% quantiles.</p>
    <p className={s.note}>Width represents density per USD/BTC, including on a log axis—not probability per pixel. Displayed mass: {drawable && mass !== undefined ? percent(mass) : '—'}. Cropped tails are not renormalized.</p>
    {overlay && <section className={s.metadata}>
      <h2>Snapshot evidence</h2><dl>
        <dt>Snapshot</dt><dd>{overlay.snapshot.id}</dd><dt>Expiry / settlement</dt><dd>{utc(overlay.snapshot.expires_at)} · {overlay.snapshot.settlement_reference}</dd>
        <dt>Observed / recorded</dt><dd>{utc(overlay.snapshot.observed_at)} / {utc(overlay.snapshot.recorded_at)}</dd>
        <dt>Reference price</dt><dd>{overlay.snapshot.spot_reference ? `${overlay.snapshot.spot_reference.source} · ${overlay.snapshot.spot_reference.reference} · ${overlay.snapshot.spot_reference.field} · ${overlay.snapshot.spot_reference.timestamp_basis} · observed ${utc(overlay.snapshot.spot_reference.observed_at)} · received ${utc(overlay.snapshot.spot_reference.received_at)}` : 'Unknown'}</dd>
        <dt>Quality flags</dt><dd>{overlay.snapshot.quality.flags.join(' · ')}</dd>
        <dt>Model / measure</dt><dd>{overlay.snapshot.model_version} · {overlay.measure}</dd>
        <dt>Density units</dt><dd>{overlay.density_unit}</dd>
      </dl>
    </section>}
    <footer className={s.note}>Candles: Deribit BTC perpetual (context, not the expiry settlement path). <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™</a> · © TradingView, Inc.</footer>
  </main>;
}
