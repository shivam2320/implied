'use client';
import { useMemo, useState } from 'react';
import { num, usd, cls } from '@/lib/format';

const settlementDate = (value: string) => {
  const date = new Date(value);
  const dayMonthYear = `${date.getDate()} ${date.toLocaleString('en', { month: 'short' })} ${date.getFullYear()}`;
  const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  return `${dayMonthYear}, ${time}`;
};

const W = 720, H = 250, L = 68, R = 18, T = 18, B = 32;

function duration(ms: number) {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const hours = minutes / 60;
  if (hours < 48) return `${num(hours, hours < 10 ? 1 : 0)}h`;
  return `${num(hours / 24, 1)}d`;
}

export default function DistributionHistoryChart({ history }: { history: any }) {
  const [scale, setScale] = useState<'range' | 'focus'>('range');
  const histories: any[] = Array.isArray(history?.series) ? history.series : [];
  const [seriesPick, setSeriesPick] = useState('');
  const activeSeries = (seriesPick && histories.some((s) => s.series_id === seriesPick) ? seriesPick : '') || histories[0]?.series_id || '';
  const selected = histories.find((s) => s.series_id === activeSeries) || histories[0] || history;
  const source: any[] = selected?.points || [];
  // A restarted/overlapping worker can write two snapshots seconds apart. Keep
  // the newer one so “snapshots” reflects independent sampling cycles.
  const rows = useMemo(() => source.reduce((out: any[], row: any) => {
    const last = out[out.length - 1];
    if (last && new Date(row.observed_at).getTime() - new Date(last.observed_at).getTime() < 15_000) out[out.length - 1] = row;
    else out.push(row);
    return out;
  }, []), [source]);
  const seriesControl = histories.length ? <div className="chart-toolbar history-series-control">
    <select className="series-select" value={activeSeries} onChange={(e) => setSeriesPick(e.target.value)} aria-label="Distribution history settlement series">
      {histories.map((s) => <option key={s.series_id} value={s.series_id}>{s.expires_at ? settlementDate(s.expires_at) : 'Unknown settlement'} · {s.bucket} · {s.points?.length ?? 0} snapshots</option>)}
    </select>
  </div> : null;
  if (rows.length < 2) return <>{seriesControl}<div className="empty chart-empty">This exact settlement history is warming up — at least two worker snapshots are required</div></>;

  const values = rows.flatMap((r) => scale === 'focus'
    ? [r.distribution?.median, r.spot]
    : [r.distribution?.expected_ranges?.p90?.low, r.distribution?.expected_ranges?.p90?.high, r.distribution?.median, r.spot])
    .filter((x): x is number => Number.isFinite(x));
  let lo = Math.min(...values), hi = Math.max(...values);
  const pad = Math.max((hi - lo) * .1, hi * .001); lo -= pad; hi += pad;
  const x = (i: number) => L + (i / (rows.length - 1)) * (W - L - R);
  const y = (v: number) => T + ((hi - v) / Math.max(1e-9, hi - lo)) * (H - T - B);
  const band = (name: 'p50' | 'p90') => [...rows.map((r, i) => `${x(i)},${y(r.distribution.expected_ranges[name].high)}`), ...rows.map((_, i) => { const j = rows.length - 1 - i; return `${x(j)},${y(rows[j].distribution.expected_ranges[name].low)}`; })].join(' ');
  const path = (pick: (r: any) => number) => rows.map((r, i) => `${i ? 'L' : 'M'}${x(i)},${y(pick(r))}`).join(' ');
  const first = rows[0], last = rows[rows.length - 1];
  const medianDelta = last.distribution.median / first.distribution.median - 1;
  const pDelta = last.distribution.probability_above_spot - first.distribution.probability_above_spot;
  const dDelta = (last.distribution.annualized_dispersion ?? 0) - (first.distribution.annualized_dispersion ?? 0);
  const elapsed = new Date(last.observed_at).getTime() - new Date(first.observed_at).getTime();
  const ticks = Array.from({ length: 5 }, (_, i) => hi - (i / 4) * (hi - lo));

  return <>
    {seriesControl}
    <div className="chart-toolbar">
      <span>{selected?.expires_at ? <>Settlement <b>{settlementDate(selected.expires_at)}</b> · </> : null}displayed window <b className="mono">{duration(elapsed)}</b> · {rows.length} worker snapshots</span>
      <div className="segmented"><button className={scale === 'range' ? 'on' : ''} onClick={() => setScale('range')}>Full range</button><button className={scale === 'focus' ? 'on' : ''} onClick={() => setScale('focus')}>Median / spot</button></div>
    </div>
    <div className="micro-kpis">
      <div><span>Median change</span><b className={cls(medianDelta)}>{medianDelta >= 0 ? '+' : ''}{num(medianDelta * 100, 2)}%</b></div>
      <div><span>P(final &gt; spot) change</span><b className={cls(pDelta)}>{pDelta >= 0 ? '+' : ''}{num(pDelta * 100, 1)}pp</b></div>
      <div><span>Annualized dispersion Δ</span><b className={cls(dDelta)}>{dDelta >= 0 ? '+' : ''}{num(dDelta * 100, 1)}pp</b></div>
      <div><span>Worker snapshots</span><b>{rows.length}</b></div>
    </div>
    <svg viewBox={`0 0 ${W} ${H}`} className="metric-chart" preserveAspectRatio="none">
      {ticks.map((tick) => <g key={tick}><line x1={L} x2={W - R} y1={y(tick)} y2={y(tick)} stroke="var(--line)" strokeWidth="1"/><text x={L - 7} y={y(tick) + 3} fill="var(--muted)" fontSize="8" textAnchor="end">{usd(tick)}</text></g>)}
      {scale === 'range' && <><polygon points={band('p90')} fill="var(--teal)" fillOpacity=".07" /><polygon points={band('p50')} fill="var(--teal)" fillOpacity=".18" /></>}
      <path d={path((r) => r.spot)} fill="none" stroke="var(--gold)" strokeWidth="1.4" strokeDasharray="4 3" />
      <path d={path((r) => r.distribution.median)} fill="none" stroke="var(--teal)" strokeWidth="2" />
      <text x={L} y={H - 8} fill="var(--muted)" fontSize="9">{new Date(first.observed_at).toLocaleTimeString()}</text>
      <text x={W - R} y={H - 8} fill="var(--muted)" fontSize="9" textAnchor="end">{new Date(last.observed_at).toLocaleTimeString()}</text>
      <text x={W - R} y={y(last.spot) - 5} fill="var(--gold)" fontSize="9" textAnchor="end">spot {usd(last.spot)}</text>
      <text x={W - R} y={y(last.distribution.median) + 12} fill="var(--teal)" fontSize="9" textAnchor="end">median {usd(last.distribution.median)}</text>
    </svg>
    <div className="chart-legend"><span><i style={{ background: 'var(--teal)' }} />crowd median</span><span className="gold">- - spot</span>{scale === 'range' && <><span><i style={{ background: 'rgba(45,212,191,.18)' }} />50% range</span><span><i style={{ background: 'rgba(45,212,191,.07)' }} />90% range</span></>}</div>
    <div className="chain-footnote">Changes are first-to-last within the displayed window—not 24h unless the window says 24h. Near-expiry annualized dispersion is sensitive to time remaining.</div>
  </>;
}
