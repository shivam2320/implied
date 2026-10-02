'use client';
import { useMemo, useState } from 'react';
import { cls, hz, num, usd } from '@/lib/format';
import DistributionHistoryChart from './DistributionHistoryChart';
import { MetricHelpButton } from './MetricHelp';

type WindowKey = '1h' | '4h' | '24h' | '7d';
const windows: WindowKey[] = ['1h', '4h', '24h', '7d'];
const field: Record<WindowKey, string> = { '1h': 'change1h', '4h': 'change4h', '24h': 'change24h', '7d': 'change7d' };
const width = (range: any) => Number.isFinite(range?.low) && Number.isFinite(range?.high) ? range.high - range.low : null;
const signed = (value: number | null, suffix: string, digits = 2) => value == null ? '—' : `${value >= 0 ? '+' : ''}${num(value, digits)}${suffix}`;

function findPoint(points: any[], timestamp?: string | null) {
  if (!timestamp) return null;
  const target = Date.parse(timestamp);
  return [...points].sort((a, b) => Math.abs(Date.parse(a.observed_at) - target) - Math.abs(Date.parse(b.observed_at) - target))[0] || null;
}

export default function RepricingWorkspace({ asset, shift, history, rows, selectedWindow, onWindowChange }: { asset: string; shift: any; history: any; rows: any[]; selectedWindow: WindowKey; onWindowChange: (window: WindowKey) => void }) {
  const window = selectedWindow;
  const [basisFilter, setBasisFilter] = useState<'terminal' | 'touch'>('terminal');
  const points = Array.isArray(history?.points) ? history.points : [];
  const current = points[points.length - 1] || null;
  const summary = windows.map((key) => {
    const state = shift?.windows?.[key];
    const baseline = state?.status === 'available' ? findPoint(points, state.baseline_at) : null;
    const now = current?.distribution;
    const then = baseline?.distribution;
    const delta = (a: any, b: any) => Number.isFinite(a) && Number.isFinite(b) ? a - b : null;
    return {
      key, state, baseline,
      median: state?.status === 'available' ? state.change_pct : null,
      pAbove: delta(now?.probability_above_spot, then?.probability_above_spot),
      range50: delta(width(now?.expected_ranges?.p50), width(then?.expected_ranges?.p50)),
      range90: delta(width(now?.expected_ranges?.p90), width(then?.expected_ranges?.p90)),
      skew: delta(now?.skew_5pct, then?.skew_5pct),
      dispersion: delta(now?.annualized_dispersion, then?.annualized_dispersion),
    };
  });
  const activeSummary = summary.find((item) => item.key === window)!;

  const matrix = useMemo(() => rows.filter((row) => {
    const basis = row.structure?.basis;
    return row.marketType === 'HIT_PRICE' && basis === basisFilter && Number.isFinite(row.structure?.strike) && row.expiresAt;
  }).sort((a, b) => Number(a.structure.strike) - Number(b.structure.strike)), [rows, basisFilter]);
  const expiries = [...new Set(matrix.map((row) => row.expiresAt as string))].sort((a, b) => Date.parse(a) - Date.parse(b));
  const strikes = [...new Set(matrix.map((row) => Number(row.structure.strike)))].sort((a, b) => a - b);
  const byCell = new Map(matrix.map((row) => [`${row.structure.strike}|${row.expiresAt}`, row]));
  const values = matrix.map((row) => row[field[window]]).filter(Number.isFinite).map((value) => Math.abs(value));
  const baselineCount = values.length;
  const max = Math.max(.01, ...values);
  const color = (value: number) => value >= 0 ? `rgba(63,224,143,${.08 + .72 * Math.abs(value) / max})` : `rgba(246,70,93,${.08 + .72 * Math.abs(value) / max})`;

  return <>
    <div className="panel"><h3>Change Summary</h3>
      <div className="segmented repricing-window">{windows.map((key) => <button key={key} className={window === key ? 'on' : ''} onClick={() => onWindowChange(key)}>{key}</button>)}</div>
      {activeSummary.state?.status !== 'available' || !activeSummary.baseline ? <div className="empty">{window} comparison unavailable · {hz(activeSummary.state?.reason_code || 'insufficient history')}</div> : <>
        <div className="repricing-baseline">Current {current?.observed_at ? new Date(current.observed_at).toLocaleString() : '—'} · baseline {new Date(activeSummary.baseline.observed_at).toLocaleString()}</div>
        <div className="cards repricing-summary">
          <div className="card"><div className="k">Median <MetricHelpButton metric="median" /></div><div className={`v ${cls(activeSummary.median)}`}>{signed(activeSummary.median, '%')}</div><div className="s">same settlement</div></div>
          <div className="card"><div className="k">P(above spot) <MetricHelpButton metric="finishAboveSpot" /></div><div className={`v ${cls(activeSummary.pAbove)}`}>{activeSummary.pAbove == null ? '—' : signed(activeSummary.pAbove * 100, 'pp')}</div><div className="s">fit-time spot references</div></div>
          <div className="card"><div className="k">50% width <MetricHelpButton metric="expectedRange50" /></div><div className={`v ${cls(activeSummary.range50)}`}>{activeSummary.range50 == null ? '—' : signed(activeSummary.range50, '', 0)}</div><div className="s">USD change</div></div>
          <div className="card"><div className="k">90% width <MetricHelpButton metric="expectedRange90" /></div><div className={`v ${cls(activeSummary.range90)}`}>{activeSummary.range90 == null ? '—' : signed(activeSummary.range90, '', 0)}</div><div className="s">USD change</div></div>
          <div className="card"><div className="k">Tail skew <MetricHelpButton metric="tailSkew" /></div><div className={`v ${cls(activeSummary.skew)}`}>{activeSummary.skew == null ? '—' : signed(activeSummary.skew * 100, 'pp')}</div><div className="s">upside minus downside</div></div>
          <div className="card"><div className="k">Dispersion <MetricHelpButton metric="dispersion" /></div><div className={`v ${cls(activeSummary.dispersion)}`}>{activeSummary.dispersion == null ? '—' : signed(activeSummary.dispersion * 100, 'pp')}</div><div className="s">annualized fitted width</div></div>
        </div>
      </>}
    </div>
    <div className="panel"><h3>Strike / Settlement Heatmap <span className="tag">all open {asset} markets · probability-point change</span></h3>
      <div className="chain-controls"><div className="segmented"><button className={basisFilter === 'terminal' ? 'on' : ''} onClick={() => setBasisFilter('terminal')}>terminal</button><button className={basisFilter === 'touch' ? 'on' : ''} onClick={() => setBasisFilter('touch')}>touch / barrier</button></div><span className="sticker">{window} changes · missing baselines stay blank</span></div>
      {!matrix.length
        ? <div className="empty">No open {basisFilter} threshold markets are available.</div>
        : baselineCount === 0
          ? <div className="empty">No {basisFilter} market has a stored observation at least {window} old yet. Current markets exist, but this heatmap needs an earlier snapshot before it can calculate a change.</div>
          : <div className="repricing-heatmap"><table><thead><tr><th>Threshold</th>{expiries.map((expiry) => <th key={expiry}>{new Date(expiry).toLocaleDateString()}</th>)}</tr></thead><tbody>{strikes.map((strike) => <tr key={strike}><td className="mono">{usd(strike)}</td>{expiries.map((expiry) => { const row = byCell.get(`${strike}|${expiry}`); const value = row?.[field[window]]; return <td key={expiry} className="mono" style={Number.isFinite(value) ? { background: color(value), color: 'var(--text)' } : undefined} title={row ? row.title : 'No market'}>{Number.isFinite(value) ? signed(value * 100, 'pt', 1) : '—'}</td>; })}</tr>)}</tbody></table></div>}
    </div>
    <div className="panel"><h3>Distribution History</h3><DistributionHistoryChart history={history} /></div>
    <div className="panel"><h3>Largest Movers <span className="tag">all open {asset} markets</span></h3>{!rows.length ? <div className="empty">Awaiting enough history for repricing windows</div> : <div className="table-scroll"><table><thead><tr><th>Market</th><th>Semantics</th><th>Settlement</th><th>Prob</th>{windows.map((key) => <th key={key}>{key}</th>)}<th>Score <MetricHelpButton metric="repricingScore" /></th></tr></thead><tbody>{rows.slice(0, 30).map((row) => <tr key={row.marketId}><td style={{ textAlign: 'left', whiteSpace: 'normal', minWidth: 260 }}>{row.title}</td><td>{hz(row.structure?.basis || row.marketType || 'unknown')}</td><td>{row.expiresAt ? new Date(row.expiresAt).toLocaleString() : '—'}</td><td className="mono">{num(row.probability * 100, 1)}%</td>{windows.map((key) => <td key={key} className={`mono ${cls(row[field[key]])}`}>{Number.isFinite(row[field[key]]) ? signed(row[field[key]] * 100, 'pt', 1) : '—'}</td>)}<td className="mono">{num(row.repricingScore, 2)}</td></tr>)}</tbody></table></div>}</div>
  </>;
}
