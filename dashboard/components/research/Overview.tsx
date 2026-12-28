'use client';
import { useEffect, useId, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/intelligence';
import type { optionsBrief } from '../../../src/intelligence/brief';
import Icon from './Icon';
import MarketIntelligence from './MarketIntelligence';
import type { ResearchInput } from '../../../src/intelligence/research.schema';
import { figure, date } from './format';
import type { OptionsSource } from '../../../src/options/types';
export { figure, change, date } from './format';

type Brief = Awaited<ReturnType<typeof optionsBrief>>;

function TermStructure({ rows }: { rows: Brief['rows'] }) {
  const id = useId(), [active, setActive] = useState<string>();
  const valid = rows.filter(row => row.metrics?.atm_iv != null);
  const selected = valid.find(row => row.id === active) || valid[Math.floor(valid.length / 2)];
  if (!valid.length) return <div className="chart-empty"><Icon name="chart" size={38} /><strong>No usable volatility curve</strong><p>Fresh quotes are needed at this cutoff.<br />Missing observations are not plotted.</p></div>;
  const xValues = rows.map(row => Date.parse(row.expires_at)), yValues = valid.map(row => row.metrics!.atm_iv! * 100);
  const loX = Math.min(...xValues), hiX = Math.max(...xValues), loY = Math.max(0, Math.floor(Math.min(...yValues) / 5) * 5 - 5), hiY = Math.ceil(Math.max(...yValues) / 5) * 5 + 5;
  const x = (value: string) => 62 + (hiX === loX ? .5 : (Date.parse(value) - loX) / (hiX - loX)) * 706;
  const y = (value: number) => 254 - (value * 100 - loY) / (hiY - loY) * 210;
  // Never connect missing fits or observations with incompatible identities/times.
  const groups: Brief['rows'][] = [];
  for (const row of rows) {
    if (row.metrics?.atm_iv == null) { if (groups.at(-1)?.length) groups.push([]); continue; }
    const first = groups.at(-1)?.[0], previous = groups.at(-1)?.at(-1);
    if (!groups.length || (first && previous && (first.model_version !== row.model_version || first.settlement_reference !== row.settlement_reference || Math.abs(Date.parse(first.observed_at) - Date.parse(row.observed_at)) > 60000 || Date.parse(previous.expires_at) >= Date.parse(row.expires_at)))) groups.push([]);
    groups.at(-1)!.push(row);
  }
  const line = groups.map(group => group.map((row, i) => `${i ? 'L' : 'M'}${x(row.expires_at)},${y(row.metrics!.atm_iv!)}`).join(' ')).join(' ');
  return <><div className="chart-readout"><div><span>{date(selected.expires_at)} settlement</span><strong>{figure(selected.metrics?.atm_iv == null ? null : selected.metrics.atm_iv * 100)}<small>% ATM IV</small></strong></div><span className="chart-legend"><i />Current curve</span></div><svg className="term-plot" viewBox="0 0 810 300" role="img" aria-label="ATM implied volatility by exact settlement date">
    <defs><linearGradient id={id} x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="var(--ui-orange)" stopOpacity=".26" /><stop offset="1" stopColor="var(--ui-orange)" stopOpacity=".015" /></linearGradient></defs>
    {[0, 1, 2, 3, 4].map(i => { const value = loY + (hiY - loY) * i / 4; const yy = 254 - i * 52.5; return <g key={i}><line x1="62" x2="768" y1={yy} y2={yy} stroke="var(--ui-line)" strokeDasharray="3 5" /><text x="46" y={yy + 4} textAnchor="end">{figure(value, 0)}%</text></g>; })}
    {groups.filter(g => g.length > 1).map((g, i) => <path key={i} d={`M${x(g[0]!.expires_at)},254 ${g.map(r => `L${x(r.expires_at)},${y(r.metrics!.atm_iv!)}`).join(' ')} L${x(g.at(-1)!.expires_at)},254 Z`} fill={`url(#${id})`} />)}
    <path d={line} fill="none" stroke="var(--ui-orange)" strokeWidth="2.4" strokeLinejoin="round" />
    <line x1={x(selected.expires_at)} x2={x(selected.expires_at)} y1="35" y2="254" stroke="var(--ui-muted)" strokeOpacity=".35" />
    {valid.map(row => <g key={row.id}><circle cx={x(row.expires_at)} cy={y(row.metrics!.atm_iv!)} r={row.id === selected.id ? 5 : 3} fill="var(--ui-panel)" stroke="var(--ui-orange)" strokeWidth="2" /><circle tabIndex={0} aria-label={`${date(row.expires_at)}: ${figure(row.metrics!.atm_iv! * 100)} percent ATM volatility`} cx={x(row.expires_at)} cy={y(row.metrics!.atm_iv!)} r="12" fill="transparent" onMouseEnter={() => setActive(row.id)} onFocus={() => setActive(row.id)} /></g>)}
    {(hiX === loX ? [loX] : Array.from({ length: 4 }, (_, i) => loX + (hiX - loX) * i / 3)).map(time => <text key={time} x={x(new Date(time).toISOString())} y="283" textAnchor="middle">{date(new Date(time).toISOString())}</text>)}
  </svg></>;
}

export default function Overview({ at, source, loading, onCompare }: { at: string; source: OptionsSource; loading: boolean; onCompare: (expiry?: string, model?: string, request?: ResearchInput) => void }) {
  const [data, setData] = useState<Brief>(), [error, setError] = useState(''), [retry, setRetry] = useState(0), [more, setMore] = useState(false);
  useEffect(() => {
    if (!at) return;
    const controller = new AbortController(); setError(''); setData(undefined);
    api<Brief>(`/intelligence/BTC/brief?${new URLSearchParams({ source, as_of: at, lookback_hours: '24' })}`, { signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setData(value); }).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
    return () => controller.abort();
  }, [at, source, retry]);
  const pending = loading || (!!at && !data && !error);
  const usable = data?.rows.filter(r => r.metrics?.atm_iv != null) || [];
  const skew = usable.filter(r => r.metrics?.put_premium_vp != null).slice(0, 5);
  const skewMax = Math.max(1, ...skew.map(r => Math.abs(r.metrics!.put_premium_vp!)));
  return <div className="overview-content">
    <div className="section-toolbar"><div className="overview-heading"><h2>Market overview</h2><span>Distribution &amp; repricing</span></div><button className="primary-button" onClick={() => onCompare()}>Compare an outcome<Icon name="arrow" size={16} /></button></div>
    {error && <div className="feedback" role="alert"><Icon name="info" /><span>{error}</span><button onClick={() => setRetry(n => n + 1)}>Retry</button></div>}
    <MarketIntelligence at={at} source={source} loading={pending} selections={data?.selections ?? data?.rows ?? []} onInspect={request => onCompare(request.expires_at, request.model_version, request)} />
    <div className="overview-charts">
      <section className="research-card term-card"><header className="card-heading"><div><h2>Volatility term structure</h2><p>Annualized ATM IV by settlement</p></div><span className="subtle-badge">{data ? `${data.coverage.fresh_atm} usable expiries` : 'Recorded quotes'}</span></header>{pending ? <div className="chart-skeleton" aria-label="Loading volatility curve" role="status" /> : <TermStructure rows={data?.rows || []} />}</section>
      <section className="research-card skew-card"><header className="card-heading"><div><h2>Downside pricing</h2><p>25Δ put IV minus call IV</p></div><Icon name="info" size={17} /></header>{skew.length ? <div className="skew-rows">{skew.map(row => <div key={row.id}><div><span className="skew-symbol"><Icon name="chart" size={16} /></span><strong>{date(row.expires_at)}</strong><span>{figure(row.metrics!.put_premium_vp)}<small> vol pts</small></span></div><div className="skew-track"><span style={{ width: `${Math.abs(row.metrics!.put_premium_vp!) / skewMax * 100}%` }} /></div></div>)}</div> : <div className="chart-empty compact"><Icon name="chart" size={30} /><strong>{pending ? 'Loading wing quotes…' : 'No usable wing quotes'}</strong><p>Skew requires both 25-delta wings.</p></div>}<p className="card-footnote">Positive values mean higher put IV. This is not the dollar cost of protection.</p></section>
    </div>
    <section className="research-card expiry-card"><header className="card-heading"><div><h2>Settlement overview</h2><p>Exact expiries. Changes against the same model 24 hours earlier.</p></div>{(data?.rows.length || 0) > 6 && <button className="text-button" onClick={() => setMore(v => !v)}>{more ? 'Show fewer' : 'View all'}<Icon name="chevron" size={15} /></button>}</header>
      <div className="data-table"><table><thead><tr><th>Settlement · UTC</th><th>ATM IV</th><th>24h Δ · vol pts</th><th>Put − call · vol pts</th><th>Availability</th><th><span className="visually-hidden">Compare settlement</span></th></tr></thead><tbody>
        {data?.rows.slice(0, more ? 24 : 6).map(row => <tr key={row.id}><th scope="row"><span className="row-icon"><Icon name="clock" size={16} /></span>{date(row.expires_at)}<small>{new Date(row.expires_at).toISOString().slice(11, 16)}</small></th><td>{figure(row.metrics?.atm_iv == null ? null : row.metrics.atm_iv * 100)}{row.metrics?.atm_iv != null && '%'}</td><td>{row.changes.atm_change_vp == null ? '—' : `${row.changes.atm_change_vp > 0 ? '+' : ''}${figure(row.changes.atm_change_vp)}`}</td><td>{figure(row.metrics?.put_premium_vp)}</td><td><span className={`availability${row.metrics?.atm_iv == null ? ' unavailable' : ''}`}><i />{row.metrics?.atm_iv == null ? 'Unavailable' : 'Usable quotes'}</span></td><td><button className="icon-button" aria-label={`Compare ${date(row.expires_at)} settlement`} onClick={() => onCompare(row.expires_at, row.model_version)}><Icon name="arrow" size={17} /></button></td></tr>)}
      </tbody></table></div>{!data?.rows.length && <div className="table-empty">{pending ? 'Loading settlement observations…' : 'No snapshots recorded in the preceding 24 hours. Check your connection or wait for collection to resume.'}</div>}
      <div className="table-foot"><span>— Unavailable, not zero</span><span>Changes in volatility points</span></div>
    </section>
  </div>;
}
