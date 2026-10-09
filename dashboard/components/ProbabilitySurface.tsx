'use client';
import { useMemo, useRef, useState } from 'react';
import { num, usd } from '@/lib/format';

type Params = { mu1: number; sigma1: number; mu2: number; sigma2: number; lambda: number };
type Curve = { key: string; label: string; observedAt: string; params: Params; color: string; current: boolean };

const W = 820, H = 330, L = 58, R = 20, T = 20, B = 38;
function erf(x: number) {
  const t = 1 / (1 + .3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - .284496736) * t + .254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}
const normalCdf = (z: number) => .5 * (1 + erf(z / Math.SQRT2));
const cdf = (price: number, p: Params) => price <= 0 ? 0 : p.lambda * normalCdf((Math.log(price) - p.mu1) / p.sigma1) + (1 - p.lambda) * normalCdf((Math.log(price) - p.mu2) / p.sigma2);
const survival = (price: number, p: Params) => 1 - cdf(price, p);
function quantile(probability: number, p: Params) {
  let low = Math.exp(Math.min(p.mu1 - 8 * p.sigma1, p.mu2 - 8 * p.sigma2));
  let high = Math.exp(Math.max(p.mu1 + 8 * p.sigma1, p.mu2 + 8 * p.sigma2));
  for (let index = 0; index < 70; index += 1) { const mid = (low + high) / 2; if (cdf(mid, p) < probability) low = mid; else high = mid; }
  return (low + high) / 2;
}
const validParams = (p: any): p is Params => p && ['mu1', 'sigma1', 'mu2', 'sigma2', 'lambda'].every((key) => Number.isFinite(p[key]));
const terminalProbability = (market: any) => {
  const value = market?.executable_quote?.midpoint ?? market?.probability;
  if (!Number.isFinite(value)) return null;
  return market.structure?.comparator === 'lte' ? 1 - value : value;
};

function nearestPrior(points: any[], target: number, windowMs: number) {
  const eligible = points.filter((point) => Date.parse(point.observed_at) <= target);
  const match = eligible[eligible.length - 1];
  if (!match || target - Date.parse(match.observed_at) > Math.max(300_000, windowMs * .1)) return null;
  return match;
}

export default function ProbabilitySurface({ snapshot, history, markets }: { snapshot: any; history: any; markets: any[] }) {
  const [threshold, setThreshold] = useState('');
  const [showRaw, setShowRaw] = useState(true);
  const [lookbacks, setLookbacks] = useState<Record<string, boolean>>({ '1h': false, '4h': true, '24h': false });
  const [hoverPrice, setHoverPrice] = useState<number | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const params = snapshot?.distribution?.params;
  const spot = snapshot?.spot;
  const currentAt = Date.parse(snapshot?.observed_at || '');
  const points = Array.isArray(history?.points) ? history.points : [];
  const colors: Record<string, string> = { current: 'var(--teal)', '1h': 'var(--blue)', '4h': 'var(--gold)', '24h': 'var(--purple)' };

  const curves = useMemo(() => {
    if (!validParams(params) || !Number.isFinite(currentAt)) return [] as Curve[];
    const result: Curve[] = [{ key: 'current', label: 'Current', observedAt: snapshot.observed_at, params, color: colors.current, current: true }];
    for (const [label, hours] of [['1h', 1], ['4h', 4], ['24h', 24]] as const) {
      if (!lookbacks[label]) continue;
      const point = nearestPrior(points, currentAt - hours * 3_600_000, hours * 3_600_000);
      if (point && validParams(point.distribution?.params)) result.push({ key: label, label, observedAt: point.observed_at, params: point.distribution.params, color: colors[label], current: false });
    }
    return result;
  }, [params, points, currentAt, lookbacks, snapshot?.observed_at]);

  const quantiles = snapshot?.distribution?.quantiles;
  const range = useMemo(() => {
    const values = [quantiles?.p05, quantiles?.p95, spot].filter(Number.isFinite) as number[];
    if (!values.length) return null;
    let lo = Math.min(...values), hi = Math.max(...values);
    const pad = Math.max((hi - lo) * .12, hi * .01); lo -= pad; hi += pad;
    return { lo, hi };
  }, [quantiles, spot]);
  const raw = useMemo(() => (markets || []).filter((market) => market.market_type === 'HIT_PRICE' && market.structure?.basis === 'terminal' && Number.isFinite(market.structure?.strike))
    .map((market) => ({ market, strike: Number(market.structure.strike), probability: terminalProbability(market) }))
    .filter((row) => row.probability != null), [markets]);

  if (!range || !curves.length) return <div className="empty chart-empty">Not enough market data to show the probability surface yet</div>;
  const sx = (value: number) => L + ((value - range.lo) / (range.hi - range.lo)) * (W - L - R);
  const sy = (value: number) => T + (1 - value) * (H - T - B);
  const path = (curve: Curve) => Array.from({ length: 181 }, (_, index) => {
    const price = range.lo + (index / 180) * (range.hi - range.lo);
    return `${index ? 'L' : 'M'}${sx(price).toFixed(1)},${sy(survival(price, curve.params)).toFixed(1)}`;
  }).join(' ');
  const query = Number(threshold.replace(/[$,]/g, ''));
  const queryProbability = Number.isFinite(query) && query > 0 ? survival(query, params) : null;
  const xTicks = Array.from({ length: 5 }, (_, index) => range.lo + (index / 4) * (range.hi - range.lo));
  const onMove = (event: React.MouseEvent<SVGSVGElement>) => {
    const svg = svgRef.current;
    const matrix = svg?.getScreenCTM();
    if (!svg || !matrix) return;
    const point = svg.createSVGPoint();
    point.x = event.clientX; point.y = event.clientY;
    const x = point.matrixTransform(matrix.inverse()).x;
    if (x < L || x > W - R) return setHoverPrice(null);
    setHoverPrice(range.lo + ((x - L) / (W - L - R)) * (range.hi - range.lo));
  };
  const hoverX = hoverPrice == null ? null : sx(hoverPrice);
  const tooltipWidth = 150;
  const tooltipHeight = 25 + curves.length * 14;
  const tooltipX = hoverX == null ? 0 : Math.min(W - R - tooltipWidth, Math.max(L, hoverX > W / 2 ? hoverX - tooltipWidth - 8 : hoverX + 8));

  return <div>
    <div className="surface-controls">
      <label className="threshold-query"><span>Enter BTC settlement price</span><input inputMode="decimal" value={threshold} onChange={(event) => setThreshold(event.target.value)} placeholder="e.g. 85000" /></label>
      <div className="threshold-result"><span className="threshold-result-label">Calculated probability</span><span>{queryProbability == null ? 'Enter a BTC price in the field on the left' : <><b>{num(queryProbability * 100, 1)}%</b> chance of finishing above {usd(query)}</>}</span></div>
      <label className="toggle-control"><input type="checkbox" checked={showRaw} onChange={(event) => setShowRaw(event.target.checked)} /> Raw terminal quotes</label>
    </div>
    <div className="surface-lookbacks" aria-label="Historical curve overlays">
      <b>Compare with earlier curves</b><span>See how the implied probabilities moved:</span>{(['1h', '4h', '24h'] as const).map((label) => <label key={label}><input type="checkbox" checked={lookbacks[label]} onChange={(event) => setLookbacks((value) => ({ ...value, [label]: event.target.checked }))} /> {label} earlier</label>)}
    </div>
    <svg ref={svgRef} className="surface-chart" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Probability that BTC finishes above each price threshold" onMouseMove={onMove} onMouseLeave={() => setHoverPrice(null)}>
      {[0, .25, .5, .75, 1].map((value) => <g key={value}><line x1={L} x2={W - R} y1={sy(value)} y2={sy(value)} stroke="var(--line)" /><text x={L - 8} y={sy(value) + 3} textAnchor="end" fill="var(--muted)" fontSize="9">{num(value * 100, 0)}%</text></g>)}
      {xTicks.map((value) => <text key={value} x={sx(value)} y={H - 8} textAnchor="middle" fill="var(--muted)" fontSize="9">{usd(value)}</text>)}
      {Number.isFinite(spot) ? <g><line x1={sx(spot)} x2={sx(spot)} y1={T} y2={H - B} stroke="var(--muted)" strokeDasharray="4 4" /><text x={sx(spot)} y={T + 10} textAnchor="middle" fill="var(--muted)" fontSize="9">SPOT</text></g> : null}
      {curves.map((curve) => <path key={curve.key} d={path(curve)} fill="none" stroke={curve.color} strokeWidth={curve.current ? 2.5 : 1.5} strokeDasharray={curve.current ? undefined : '5 4'} />)}
      {showRaw ? raw.filter((row) => row.strike >= range.lo && row.strike <= range.hi).map((row) => <circle key={row.market.id} cx={sx(row.strike)} cy={sy(row.probability!)} r="3.5" fill="var(--green)" stroke="#000" aria-label={`${usd(row.strike)} ${num(row.probability! * 100, 1)} percent`}><title>{row.market.title} · {num(row.probability! * 100, 1)}%</title></circle>) : null}
      {queryProbability != null && query >= range.lo && query <= range.hi ? <g><line x1={sx(query)} x2={sx(query)} y1={sy(queryProbability)} y2={H - B} stroke="var(--text)" strokeDasharray="2 3" /><circle cx={sx(query)} cy={sy(queryProbability)} r="4" fill="var(--text)" /></g> : null}
      {hoverPrice != null && hoverX != null ? <g className="mono" pointerEvents="none">
        <line x1={hoverX} x2={hoverX} y1={T} y2={H - B} stroke="var(--text)" strokeDasharray="2 3" opacity=".55" />
        <circle cx={hoverX} cy={sy(survival(hoverPrice, params))} r="4" fill="var(--teal)" stroke="#000" />
        <g transform={`translate(${tooltipX},${T + 5})`}>
          <rect width={tooltipWidth} height={tooltipHeight} rx="4" fill="#0a0b0df2" stroke="var(--line)" />
          <text x="8" y="15" fill="var(--text)" fontSize="10" fontWeight="700">{usd(hoverPrice)}</text>
          {curves.map((curve, index) => <text key={curve.key} x="8" y={31 + index * 14} fill={curve.color} fontSize="9.5">{curve.label}: {num(survival(hoverPrice, curve.params) * 100, 1)}% above</text>)}
        </g>
      </g> : null}
    </svg>
    <div className="surface-legend">{curves.map((curve) => <span key={curve.key}><i style={{ background: curve.color }} />{curve.label} · {new Date(curve.observedAt).toLocaleString()}</span>)}{showRaw ? <span><i style={{ background: 'var(--green)', borderRadius: '50%' }} />raw terminal quote</span> : null}</div>
    <div className="quantile-strip">{[[10, quantile(.1, params)], [25, quantile(.25, params)], [50, quantile(.5, params)], [75, quantile(.75, params)], [90, quantile(.9, params)]].map(([label, value]) => <div key={label}><span>P{label}</span><b>{usd(value)}</b></div>)}</div>
    <div className="chain-footnote">Y-axis is P(BTC finishes above threshold) for the selected exact settlement. Raw points include terminal contracts only; barrier/touch markets are excluded from this display.</div>
  </div>;
}
