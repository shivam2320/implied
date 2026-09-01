'use client';
import { usd, num } from '@/lib/format';

type Row = {
  series_id?: string;
  bucket: string;
  expires_at?: string;
  median: number;
  expected_range_50?: { low: number; high: number };
  expected_range_90?: { low: number; high: number };
  probability_above_spot?: number;
  annualized_dispersion?: number | null;
  market_count?: number;
};

const W = 720, H = 270, L = 58, R = 18, T = 20, B = 42;

export default function TermStructureChart({ term, spot }: { term: any; spot?: number | null }) {
  const rows: Row[] = term?.series?.length ? term.series : term?.buckets || [];
  if (!rows.length) return <div className="empty chart-empty">No fitted term structure yet</div>;
  const values = rows.flatMap((r) => [r.expected_range_90?.low, r.expected_range_90?.high, r.median]).filter((x): x is number => Number.isFinite(x));
  if (spot) values.push(spot);
  let lo = Math.min(...values), hi = Math.max(...values);
  const pad = Math.max((hi - lo) * 0.1, hi * 0.01); lo -= pad; hi += pad;
  const x = (i: number) => rows.length === 1 ? (L + W - R) / 2 : L + (i / (rows.length - 1)) * (W - L - R);
  const y = (v: number) => T + ((hi - v) / Math.max(1e-9, hi - lo)) * (H - T - B);
  const polygon = (key: 'expected_range_50' | 'expected_range_90') => {
    const top = rows.map((r, i) => `${x(i)},${y(r[key]?.high ?? r.median)}`);
    const bottom = rows.map((r, i) => `${x(rows.length - 1 - i)},${y(rows[rows.length - 1 - i]![key]?.low ?? rows[rows.length - 1 - i]!.median)}`);
    return [...top, ...bottom].join(' ');
  };
  const median = rows.map((r, i) => `${i ? 'L' : 'M'}${x(i)},${y(r.median)}`).join(' ');
  const ticks = Array.from({ length: 5 }, (_, i) => lo + ((hi - lo) * i) / 4);

  return <>
    <svg viewBox={`0 0 ${W} ${H}`} className="metric-chart" preserveAspectRatio="none">
      {ticks.map((v) => <g key={v}><line x1={L} y1={y(v)} x2={W - R} y2={y(v)} stroke="var(--line)" /><text x={L - 8} y={y(v) + 3} fill="var(--muted)" fontSize="9" textAnchor="end">{usd(v)}</text></g>)}
      <polygon points={polygon('expected_range_90')} fill="var(--teal)" fillOpacity=".08" />
      <polygon points={polygon('expected_range_50')} fill="var(--teal)" fillOpacity=".2" />
      {spot ? <><line x1={L} y1={y(spot)} x2={W - R} y2={y(spot)} stroke="var(--gold)" strokeDasharray="4 4" /><text x={W - R} y={y(spot) - 5} fill="var(--gold)" fontSize="9" textAnchor="end">spot {usd(spot)}</text></> : null}
      <path d={median} fill="none" stroke="var(--teal)" strokeWidth="2" />
      {rows.map((r, i) => <g key={r.series_id || `${r.bucket}:${r.expires_at}`}><circle cx={x(i)} cy={y(r.median)} r="3" fill="var(--teal)" /><text x={x(i)} y={H - 23} fill="var(--text)" fontSize="9" textAnchor="middle">{r.expires_at ? new Date(r.expires_at).toLocaleDateString([], { month: 'short', day: 'numeric' }) : r.bucket}</text><text x={x(i)} y={H - 9} fill="var(--muted)" fontSize="8" textAnchor="middle">{num((r.probability_above_spot ?? 0) * 100, 0)}% &gt; spot · {r.market_count ?? 0}m</text></g>)}
    </svg>
    <div className="chart-legend"><span className="provenance fitted">exact series</span><span><i style={{ background: 'var(--teal)', opacity: .2 }} />50% range</span><span><i style={{ background: 'var(--teal)', opacity: .08 }} />90% range</span><span className="teal-line">— median</span></div>
  </>;
}
