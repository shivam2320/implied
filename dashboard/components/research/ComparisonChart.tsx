'use client';
import { useId, useMemo, useRef, useState } from 'react';
import type { PointerEvent } from 'react';
import { percent } from '@/lib/intelligence';
import { chartExtrapolated, chartPdf, chartProbability, chartQuantile, type ChartMode, type ChartDistribution } from '@/lib/researchChart';
import type { ResearchComparison } from '../../../src/intelligence/research.schema';
import Icon from './Icon';
import s from './ComparisonChart.module.css';
import { IMPLIED_RANGE_BANDS } from '../../../src/options/ranges';

const usd = (n: number) => `$${n.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const inputPrice = (n: number) => String(Number(n.toFixed(2)));
const validPrice = (text: string) => text.trim() && Number.isFinite(Number(text)) && Number(text) > 0 ? Number(text) : NaN;
const chance = (p: number | null) => p == null ? 'Unavailable' : percent(p);

export default function ComparisonChart({ comparison, allowPartial = false, showThreshold = true, onResearch }: { comparison?: ResearchComparison; allowPartial?: boolean; showThreshold?: boolean; onResearch?: (threshold: number, operator: 'lte' | 'gt') => void }) {
  const reference = comparison?.reference.status === 'eligible' ? comparison.reference.evidence : null;
  const current = comparison?.current.status === 'eligible' ? comparison.current.evidence : null;
  if (!comparison || (allowPartial ? !reference && !current : !reference || !current)) return <div className="comparison-empty"><div className="empty-orbits" aria-hidden="true"><span /><span /><Icon name="chart" size={36} /></div><h3>{allowPartial ? 'No eligible distribution' : comparison ? 'No comparable readings' : 'A clearer view of what changed'}</h3><p>{allowPartial ? 'Fresh, usable observations are required at the reporting cutoffs. Unavailable readings are not plotted.' : comparison ? 'Both cutoffs need usable observations. Inspect the evidence to see which reading is unavailable.' : 'Choose a BTC price level and settlement. Compare the pricing at two report cutoffs.'}</p></div>;
  return <DistributionExplorer key={`${current?.id}:${reference?.id}:${comparison.request.threshold}:${comparison.request.operator}`}
    current={current} reference={reference} threshold={comparison.request.threshold} operator={comparison.request.operator} showThreshold={showThreshold} onResearch={onResearch} />;
}

export function DistributionExplorer({ current, reference = null, threshold, operator = 'lte', showThreshold = false, comparisonMode = true, onResearch }: {
  current: ChartDistribution | null; reference?: ChartDistribution | null;
  threshold: number; operator?: 'lte' | 'gt'; showThreshold?: boolean; comparisonMode?: boolean;
  onResearch?: (threshold: number, operator: 'lte' | 'gt') => void;
}) {
  const id = useId(), svg = useRef<SVGSVGElement>(null);
  const primary = (current ?? reference)!;
  const initial = useMemo(() => ({
    low: chartQuantile(primary, (1 - IMPLIED_RANGE_BANDS[0].mass) / 2), high: chartQuantile(primary, (1 + IMPLIED_RANGE_BANDS[0].mass) / 2), median: chartQuantile(primary, .5),
  }), [primary]);
  const defaultMode: ChartMode = showThreshold ? operator === 'lte' ? 'below' : 'above' : 'between';
  const [mode, setMode] = useState<ChartMode>(defaultMode), [target, setTarget] = useState(inputPrice(showThreshold ? threshold : primary.spot));
  const [lower, setLower] = useState(inputPrice(initial.low)), [upper, setUpper] = useState(inputPrice(initial.high));
  const [percentile, setPercentile] = useState('50'), [hover, setHover] = useState<number | null>(null);
  const drag = useRef<{ start: number; handle: 'lower' | 'upper' | null; moved: boolean } | null>(null);
  const range = mode === 'between' || mode === 'outside';
  const p = Number(percentile), percentileValid = percentile.trim() && Number.isFinite(p) && p >= .1 && p <= 99.9;
  const low = range ? validPrice(lower) : mode === 'percentile' ? percentileValid ? chartQuantile(primary, p / 100) : NaN : validPrice(target);
  const high = validPrice(upper);
  const valid = Number.isFinite(low) && (!range || Number.isFinite(high) && high > low);
  const now = valid ? chartProbability(current, mode, low, high) : null, before = valid ? chartProbability(reference, mode, low, high) : null;
  const difference = now != null && before != null ? (now - before) * 100 : null;
  const prices = valid ? range ? [low, high] : [low] : [];
  const extrapolated = valid && (chartExtrapolated(current, prices) || chartExtrapolated(reference, prices));
  const plot = useMemo(() => {
    const records = [current, reference].filter((record): record is ChartDistribution => !!record);
    const min = Math.min(...records.map(record => chartQuantile(record, .001)));
    const max = Math.max(...records.map(record => chartQuantile(record, .999)));
    const points = (record: ChartDistribution | null) => record ? Array.from({ length: 301 }, (_, i) => {
      const price = min + (max - min) * i / 300;
      return { price, density: chartPdf(record, price) };
    }) : [];
    const after = points(current), before = points(reference);
    return { min, max, after, before, peak: Math.max(...after.map(p => p.density), ...before.map(p => p.density)) };
  }, [current, reference]);
  const x = (n: number) => 54 + (n - plot.min) / (plot.max - plot.min) * 722;
  const y = (n: number) => 260 - n / plot.peak * 205;
  const line = (points: typeof plot.after) => points.map((point, i) => `${i ? 'L' : 'M'}${x(point.price).toFixed(2)},${y(point.density).toFixed(2)}`).join(' ');
  const area = (record: ChartDistribution, points: typeof plot.after, a: number, b: number) => {
    a = Math.max(plot.min, a); b = Math.min(plot.max, b);
    if (a >= b) return '';
    const segment = [{ price: a, density: chartPdf(record, a) }, ...points.filter(point => point.price > a && point.price < b), { price: b, density: chartPdf(record, b) }];
    return `${line(segment)} L${x(b)},260 L${x(a)},260 Z`;
  };
  const intervals = !valid ? [] : range ? mode === 'between' ? [[low, high]] : [[plot.min, low], [high, plot.max]]
    : mode === 'above' ? [[low, plot.max]] : [[plot.min, low]];
  const selected = primary === current ? plot.after : plot.before;
  const shade = intervals.map(([a, b]) => area(primary, selected, a!, b!)).join(' ');
  const position = (event: PointerEvent<SVGSVGElement>) => {
    const matrix = svg.current?.getScreenCTM();
    if (!matrix) return null;
    const point = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
    return Math.max(plot.min, Math.min(plot.max, plot.min + (point.x - 54) / 722 * (plot.max - plot.min)));
  };
  const setLevel = (price: number) => {
    if (mode === 'percentile') setPercentile(String(Math.max(.1, Math.min(99.9, Number((chartProbability(primary, 'below', price)! * 100).toFixed(2))))));
    else setTarget(inputPrice(price));
  };
  const move = (event: PointerEvent<SVGSVGElement>) => {
    const price = position(event); if (price == null) return;
    setHover(price);
    if (!drag.current) return;
    if (Math.abs(price - drag.current.start) > (plot.max - plot.min) / 500) drag.current.moved = true;
    if (!range) setLevel(price);
    else if (drag.current.handle === 'lower') setLower(inputPrice(Math.min(price, high - .01)));
    else if (drag.current.handle === 'upper') setUpper(inputPrice(Math.max(price, low + .01)));
    else if (drag.current.moved) { setLower(inputPrice(Math.min(price, drag.current.start))); setUpper(inputPrice(Math.max(price, drag.current.start))); }
  };
  const start = (event: PointerEvent<SVGSVGElement>) => {
    if (event.button !== 0) return;
    const price = position(event); if (price == null) return;
    const handle = (event.target as Element).getAttribute('data-handle');
    drag.current = { start: price, handle: handle === 'lower' || handle === 'upper' ? handle : null, moved: false };
    event.currentTarget.setPointerCapture(event.pointerId); setHover(price);
    if (!range) setLevel(price);
  };
  const end = (event: PointerEvent<SVGSVGElement>) => {
    const price = position(event), active = drag.current;
    if (active && range && !active.moved && price != null && valid) {
      if (Math.abs(price - low) <= Math.abs(price - high)) setLower(inputPrice(Math.min(price, high - .01)));
      else setUpper(inputPrice(Math.max(price, low + .01)));
    }
    drag.current = null;
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const preset = (mass: number) => {
    setMode('between'); setLower(inputPrice(chartQuantile(primary, (1 - mass) / 2))); setUpper(inputPrice(chartQuantile(primary, (1 + mass) / 2)));
  };
  const reset = () => { setMode(defaultMode); setTarget(inputPrice(showThreshold ? threshold : primary.spot)); setLower(inputPrice(initial.low)); setUpper(inputPrice(initial.high)); setPercentile('50'); setHover(null); };
  const tick = (n: number) => n >= 1000 ? `$${(n / 1000).toFixed(n < 100000 ? 1 : 0)}k` : `$${n.toFixed(0)}`;
  const probe = hover ?? (valid && !range ? low : null);
  const selectionLabel = !valid ? 'Enter a valid positive price or range' : mode === 'percentile' ? `Percentile ${p} · ${p}% of fitted probability lies at or below ${usd(low)}` : `BTC settles ${range ? `${mode === 'outside' ? 'outside' : 'between'} ${usd(low)} – ${usd(high)}` : `${mode === 'above' ? 'above' : 'at or below'} ${usd(low)}`}`;
  return <div className={s.explorer}>
    <div className={s.controls}>
      <label>BTC at settlement<select aria-label="Chart outcome" value={mode} onChange={e => setMode(e.target.value as ChartMode)}>
        <option value="below">At or below a price</option><option value="above">Above a price</option><option value="between">Inside a price range</option><option value="outside">Outside a price range</option><option value="percentile">Find a percentile price</option>
      </select></label>
      {range ? <><label>Lower · USD<input aria-label="Chart lower price" type="number" min=".01" step="any" value={lower} onChange={e => setLower(e.target.value)} /></label><label>Upper · USD<input aria-label="Chart upper price" type="number" min=".01" step="any" value={upper} onChange={e => setUpper(e.target.value)} /></label></>
        : mode === 'percentile' ? <label>Percentile · {current ? 'current' : 'reference'}<input aria-label="Chart percentile" type="number" min=".1" max="99.9" step=".1" value={percentile} onChange={e => setPercentile(e.target.value)} /></label>
          : <label>Price · USD<input aria-label="Chart target price" type="number" min=".01" step="any" value={target} onChange={e => setTarget(e.target.value)} /></label>}
    </div>
    <div className={s.presets}><span>Central probability range</span>{IMPLIED_RANGE_BANDS.map(({ sigma, mass }) => <button key={mass} title={`${(mass * 100).toFixed(2)}% central probability; normal-equivalent coverage, not mean ± ${sigma} standard deviations`} onClick={() => preset(mass)}>{sigma}σ · {(mass * 100).toFixed(2)}%</button>)}<button className={s.reset} onClick={reset}>Reset</button></div>
    <div className={s.readout} aria-live="polite"><span className={s.outcome}>{selectionLabel}</span>
      <div><span>{mode === 'percentile' ? 'Percentile price' : comparisonMode ? 'Current implied probability' : 'Implied probability'}</span><strong>{valid ? mode === 'percentile' ? usd(low) : chance(now) : '—'}</strong></div>
      {comparisonMode ? <><div><span>Reference probability{mode === 'percentile' ? ' · below price' : ''}</span><strong>{valid ? chance(before) : '—'}</strong></div>
      <div><span>Probability change</span><strong>{difference == null ? '—' : `${difference > 0 ? '+' : ''}${difference.toFixed(2)} pp`}</strong></div></> :
        <><div><span>{range ? 'Below lower bound' : 'At or below price'}</span><strong>{valid ? chance(chartProbability(current, 'below', low)) : '—'}</strong></div>
        <div><span>{range ? 'Above upper bound' : 'Above price'}</span><strong>{valid ? chance(chartProbability(current, 'above', range ? high : low)) : '—'}</strong></div></>}
    </div>
    {onResearch && <button className={s.researchAction} disabled={!valid || range} onClick={() => onResearch(low, mode === 'above' ? 'gt' : 'lte')}>{range ? 'Select a single-price outcome to research its history' : 'Research this price level'}</button>}
    {!valid && <p className={s.warning} role="alert">{mode === 'percentile' ? 'Enter a percentile from 0.1 to 99.9.' : range ? 'Enter positive prices with the upper price greater than the lower price.' : 'Enter a finite price greater than zero.'}</p>}
    {extrapolated && <p className={s.warning}>Selection extends beyond quoted strikes in at least one reading; probabilities depend on extrapolated tails.</p>}
    <div className={s.markers}><span>Spot <strong>{usd(primary.spot)}</strong></span><span title="Half of the fitted probability lies below this price">Implied median <strong>{usd(initial.median)}</strong></span>{!current && <span>Reference reading only</span>}</div>
    <div className={s.probe} aria-live="off">{probe != null ? <><strong>{usd(probe)}</strong><span>At or below {chance(chartProbability(current, 'below', probe))}</span><span>Above {chance(chartProbability(current, 'above', probe))}</span>{comparisonMode && <span>Reference at or below {chance(chartProbability(reference, 'below', probe))}</span>}</> : <span>Hover to inspect · Click to set a price · Drag to adjust the range</span>}</div>
    <svg ref={svg} className={`term-plot comparison-plot ${s.plot}`} viewBox="0 0 810 308" role="img"
      aria-label={`${primary.measure === 'prediction_market_implied' ? 'Prediction-market-implied' : 'Options-implied'} probability density. ${selectionLabel}. Use the price fields or range presets for keyboard interaction.`}
      onPointerMove={move} onPointerDown={start} onPointerUp={end} onPointerCancel={() => { drag.current = null; setHover(null); }} onPointerLeave={() => { if (!drag.current) setHover(null); }}>
      <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor={current ? 'var(--ui-orange)' : 'var(--ui-muted)'} stopOpacity=".4" /><stop offset="1" stopColor={current ? 'var(--ui-orange)' : 'var(--ui-muted)'} stopOpacity=".06" /></linearGradient></defs>
      {[0, 1, 2, 3].map(i => <line key={i} x1="54" x2="776" y1={260 - i * 65} y2={260 - i * 65} stroke="var(--ui-line)" strokeDasharray="3 5" />)}
      <path d={shade} fill={`url(#${id})`} />
      {reference && <path d={line(plot.before)} fill="none" stroke="var(--ui-muted)" strokeWidth="1.7" strokeDasharray="5 4" />}
      {current && <path d={line(plot.after)} fill="none" stroke="var(--ui-orange)" strokeWidth="2.5" />}
      {[{ price: primary.spot, label: 'Spot' }, { price: initial.median, label: 'Median' }].map(marker => marker.price >= plot.min && marker.price <= plot.max && <line key={marker.label} x1={x(marker.price)} x2={x(marker.price)} y1="44" y2="260" stroke="var(--ui-muted)" strokeOpacity=".35" strokeDasharray="2 6"><title>{marker.label}: {usd(marker.price)}</title></line>)}
      {prices.map((price, i) => price >= plot.min && price <= plot.max && <g key={i}><line x1={x(price)} x2={x(price)} y1="35" y2="260" stroke="var(--ui-orange)" strokeDasharray="3 4" strokeOpacity=".8" /><circle data-handle={range ? i ? 'upper' : 'lower' : undefined} cx={x(price)} cy="260" r="9" fill="var(--ui-panel)" stroke="var(--ui-orange)" strokeWidth="2" /><text x={Math.max(94, Math.min(736, x(price)))} y={range && i ? 30 : 16} textAnchor="middle">{range ? i ? 'Upper' : 'Lower' : 'Level'} {tick(price)}</text></g>)}
      {hover != null && <g><line x1={x(hover)} x2={x(hover)} y1="44" y2="260" stroke="var(--ui-text)" strokeOpacity=".5" /><circle cx={x(hover)} cy={y(chartPdf(primary, hover))} r="4" fill="var(--ui-orange)" stroke="var(--ui-panel)" strokeWidth="2" /></g>}
      {[0, 1, 2, 3, 4].map(i => <text key={i} x={54 + i * 180.5} y="286" textAnchor="middle">{tick(plot.min + (plot.max - plot.min) * i / 4)}</text>)}
    </svg>
    <div className="plot-foot"><span>BTC settlement price · USD</span><span>Density height is not probability</span></div>
    <details className={s.methodology}><summary>How to read this distribution</summary><p className={s.caption}>The shaded area represents the selected outcome. Probabilities refer to the settlement price, not whether BTC touches a level before expiry. Central ranges leave equal probability in each tail; σ labels indicate normal-equivalent coverage, not symmetric price bands. {comparisonMode && (showThreshold ? 'Exploring does not change the saved comparison.' : 'Both readings use the same price levels; changes are in percentage points.')} Prices outside the chart remain included in the probability calculation.</p></details>
  </div>;
}
