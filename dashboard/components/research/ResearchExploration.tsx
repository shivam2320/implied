'use client';
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { downloadFile } from '@/lib/pilot';
import { densityPoints, errorMessage, flagLabel, percent, sourceNames, utc, type DistributionRecord } from '@/lib/intelligence';
import { chartProbability } from '@/lib/researchChart';
import type { ResearchInput } from '../../../src/intelligence/research.schema';
import type { CrossVenue, EventStudy, ExplorationInput, Percentiles, ProbabilityHistory } from '../../../src/intelligence/exploration.schema';
import { figure } from './format';
import UtcDateTimeField from './UtcDateTimeField';
import s from './ResearchExploration.module.css';

type Tab = 'history' | 'cross-venue' | 'percentiles' | 'events';
const tabs: Array<{ id: Tab; label: string }> = [
  { id: 'history', label: 'Probability history' }, { id: 'cross-venue', label: 'Cross-venue' },
  { id: 'percentiles', label: 'IV & skew percentiles' }, { id: 'events', label: 'Event repricing' },
];
function useResearch<T>(route: string, input: object | null) {
  const body = input ? JSON.stringify(input) : '';
  const [data, setData] = useState<T>(), [error, setError] = useState(''), [busy, setBusy] = useState(false), [revision, setRevision] = useState(0);
  useEffect(() => {
    setData(undefined); setError(''); setBusy(false);
    if (!body) return;
    const controller = new AbortController(); setBusy(true);
    api<T>(`/intelligence/BTC/research/${route}`, { method: 'POST', body: JSON.parse(body), signal: controller.signal })
      .then(value => { if (!controller.signal.aborted) setData(value); })
      .catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); })
      .finally(() => { if (!controller.signal.aborted) setBusy(false); });
    return () => controller.abort();
  }, [route, body, revision]);
  return { data, error, busy, retry: () => setRevision(n => n + 1) };
}
function LoadState({ error, busy, retry }: { error: string; busy: boolean; retry: () => void }) {
  return <>{busy && <p role="status">Evaluating recorded evidence…</p>}{error && <div className="feedback" role="alert"><span>{error}</span><button onClick={retry}>Retry</button></div>}</>;
}
const exportData = (name: string, data: unknown) => downloadFile(`implied-${name}.json`, JSON.stringify(data, null, 2), 'application/json');
function exportHistoryCsv(data: ProbabilityHistory) {
  const cell = (value: unknown) => {
    const raw = String(value ?? '');
    return `"${(/^[\s]*[=+\-@]/.test(raw) ? `'${raw}` : raw).replace(/"/g, '""')}"`;
  };
  const headers = ['source', 'expiry', 'model', 'contract_identity', 'threshold_usd', 'operator', 'cutoff', 'probability', 'snapshot_id', 'observed_at', 'recorded_at', 'reasons', 'flags'];
  const q = data.request;
  const rows = data.points.map(p => [q.source, q.expires_at, q.model_version, q.settlement_reference, q.threshold, q.operator,
    p.cutoff, p.probability, p.snapshot_id, p.observed_at, p.recorded_at, p.reasons.join('; '), p.flags.join('; ')].map(cell).join(','));
  downloadFile('implied-probability-history.csv', [headers.join(','), ...rows].join('\r\n'), 'text/csv');
}
const compactTime = (value: string) => new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const usd = (value: number) => `$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const pct = (value: number | null) => value == null ? '—' : percent(value);
const pp = (value: number | null) => value == null ? '—' : `${value > 0 ? '+' : ''}${figure(value)} pp`;

export default function ResearchExploration({ request, defaultThreshold, onInspect }: {
  request: ResearchInput; defaultThreshold?: number; onInspect: (request: ResearchInput) => void;
}) {
  const [tab, setTab] = useState<Tab>('history');
  const [threshold, setThreshold] = useState(String(Number((defaultThreshold ?? request.threshold).toFixed(2))));
  const [operator, setOperator] = useState<'lte' | 'gt'>('lte');
  const [question, setQuestion] = useState({ threshold: Number(threshold), operator });
  const input: ExplorationInput = { source: request.source, expires_at: request.expires_at,
    model_version: request.model_version, settlement_reference: request.settlement_reference,
    as_of: request.current_cutoff, ...question };
  return <section className={`research-card ${s.exploration}`} aria-label="Historical and cross-market research">
    <header className="card-heading"><div><h2>Historical & cross-market research</h2><p>One fixed outcome. Recorded evidence across time and venues.</p></div></header>
    <div className={s.tabs} aria-label="Research analysis">{tabs.map(item => <button key={item.id} aria-pressed={tab === item.id} onClick={() => setTab(item.id)}>{item.label}</button>)}</div>
    <form className={s.question} onSubmit={event => { event.preventDefault(); setQuestion({ threshold: Number(threshold), operator }); }}>
      <label>Outcome<select aria-label="Research outcome" value={operator} onChange={event => setOperator(event.target.value as 'lte' | 'gt')}><option value="lte">At or below</option><option value="gt">Above</option></select></label>
      <label>BTC settlement price · USD<input aria-label="Research threshold" required type="number" min=".01" step="any" value={threshold} onChange={event => setThreshold(event.target.value)} /></label>
      <button className="secondary-button" type="submit">Apply outcome</button>
    </form>
    <p className={s.scope}>{sourceNames[input.source]} · BTC {question.operator === 'lte' ? '≤' : '>'} {usd(question.threshold)} · settles {utc(input.expires_at)}<br />Model {input.model_version} · cutoff {utc(input.as_of)}</p>
    {tab === 'history' && <HistoryPanel input={input} onInspect={onInspect} />}
    {tab === 'cross-venue' && <CrossPanel input={input} />}
    {tab === 'percentiles' && <PercentilePanel input={input} />}
    {tab === 'events' && <EventPanel input={input} onInspect={onInspect} />}
  </section>;
}

export function HistoryPanel({ input, onInspect }: { input: ExplorationInput; onInspect: (request: ResearchInput) => void }) {
  const [days, setDays] = useState(input.source === 'polymarket' ? 1 : 7), [minutes, setMinutes] = useState(input.source === 'polymarket' ? 15 : 360);
  const query = { ...input, from: new Date(Date.parse(input.as_of) - days * 86400000).toISOString(), interval_minutes: minutes };
  const result = useResearch<ProbabilityHistory>('history', query);
  const [selected, setSelected] = useState<string>();
  const points = result.data?.points ?? [], active = points.find(p => p.cutoff === selected) ?? points.at(-1);
  const start = Date.parse(query.from), end = Date.parse(input.as_of);
  const x = (time: string) => 50 + (Date.parse(time) - start) / (end - start) * 700;
  const y = (probability: number) => 230 - probability * 200;
  let segment = false;
  const path = points.map(point => {
    if (point.probability == null) { segment = false; return ''; }
    const value = `${segment ? 'L' : 'M'}${x(point.cutoff)},${y(point.probability)}`; segment = true; return value;
  }).join(' ');
  const inspect = () => { if (active && active.cutoff !== input.as_of) {
    const { as_of, ...identity } = input;
    onInspect({ ...identity, reference_cutoff: active.cutoff, current_cutoff: as_of });
  } };
  return <div className={s.panel}>
    <div className={s.controls}>
      <label>Window<select aria-label="Probability history window" value={days} onChange={event => { const value = Number(event.target.value); setDays(value); if (value === 90 || value === 30 && minutes <= 60 || value > 1 && minutes === 15) setMinutes(value === 90 ? 1440 : 360); }}><option value="1">1 day</option><option value="7">7 days</option><option value="30">30 days</option><option value="90">90 days</option></select></label>
      <label>Reporting interval<select aria-label="Probability sampling interval" value={minutes} onChange={event => setMinutes(Number(event.target.value))}><option value="15" disabled={days > 1}>15 minutes</option><option value="60" disabled={days > 7}>1 hour</option><option value="360" disabled={days > 30}>6 hours</option><option value="1440">1 day</option></select></label>
      {result.data && <><button className="text-button" onClick={() => exportData('probability-history', result.data)}>Export JSON</button><button className="text-button" onClick={() => exportHistoryCsv(result.data!)}>Export CSV</button></>}
    </div>
    <LoadState {...result} />
    {result.data && <>
      <div className={s.readout}><strong>{active ? pct(active.probability) : '—'}</strong><span>{active ? utc(active.cutoff) : 'No observation'} · {result.data.eligible_points}/{points.length} eligible cutoffs</span><button className="text-button" disabled={!active || active.cutoff === input.as_of} onClick={inspect}>Inspect to current</button></div>
      <svg className={s.plot} viewBox="0 0 800 280" role="img" aria-label="Fixed-outcome probability history; gaps are unavailable readings">
        {[0, .25, .5, .75, 1].map(p => <g key={p}><line x1="50" x2="750" y1={y(p)} y2={y(p)} stroke="var(--ui-line)" /><text x="40" y={y(p) + 4} textAnchor="end">{p * 100}%</text></g>)}
        <path d={path} fill="none" stroke="var(--ui-orange)" strokeWidth="2" />
        {points.map(point => <g key={point.cutoff} tabIndex={0} role="button" aria-label={`${utc(point.cutoff)}: ${point.probability == null ? 'unavailable' : pct(point.probability)}`} onFocus={() => setSelected(point.cutoff)} onMouseEnter={() => setSelected(point.cutoff)} onClick={() => setSelected(point.cutoff)} onKeyDown={event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); setSelected(point.cutoff); } }}>
          <circle cx={x(point.cutoff)} cy={point.probability == null ? 240 : y(point.probability)} r={active?.cutoff === point.cutoff ? 5 : 3} fill={point.probability == null ? 'var(--ui-muted)' : 'var(--ui-orange)'} />
          <circle cx={x(point.cutoff)} cy={point.probability == null ? 240 : y(point.probability)} r="9" fill="transparent" />
        </g>)}
        {[0, .5, 1].map(fraction => <text key={fraction} x={50 + fraction * 700} y="268" textAnchor={fraction === 0 ? 'start' : fraction === 1 ? 'end' : 'middle'}>{compactTime(new Date(start + fraction * (end - start)).toISOString())}</text>)}
      </svg>
      {!result.data.eligible_points && <p>No eligible observations at these cutoffs. Try another window or a finer reporting interval.</p>}
      <p className={s.note}>Sampled probabilities for the same dollar threshold, expiry, settlement and model. Lines connect adjacent eligible cutoffs only; they do not imply continuous observations. No fill-forward or interpolation across missing cutoffs.</p>
      {active && <p className={s.note}>Selected snapshot: {active.snapshot_id ?? 'none'} · observed {active.observed_at ? utc(active.observed_at) : 'unavailable'}<br />{[...active.reasons, ...active.flags].map(flagLabel).join(' · ')}</p>}
      <details className={s.details}><summary>All reporting cutoffs & provenance</summary><div className="data-table"><table><thead><tr><th>Cutoff · UTC</th><th>Probability</th><th>Observed · UTC</th><th>Evidence</th></tr></thead><tbody>{points.map(point => <tr key={point.cutoff}><th scope="row">{utc(point.cutoff)}</th><td>{pct(point.probability)}</td><td>{point.observed_at ? utc(point.observed_at) : '—'}</td><td>{point.reasons.length ? point.reasons.map(flagLabel).join('; ') : point.snapshot_id}</td></tr>)}</tbody></table></div></details>
    </>}
  </div>;
}

const colors = ['var(--ui-orange)', '#51b7a4', '#a78bfa', '#78a9e0', '#d3ad56'];
function VenueOverlay({ records }: { records: Array<{ name: string; record: DistributionRecord }> }) {
  const [probe, setProbe] = useState<number>();
  const series = useMemo(() => records.map(item => ({ ...item, points: densityPoints(item.record) })), [records]);
  const all = series.flatMap(item => item.points), min = Math.min(...all.map(p => p.price)), max = Math.max(...all.map(p => p.price));
  const peak = Math.max(...all.map(p => p.density));
  const x = (value: number) => 50 + (value - min) / (max - min) * 700, y = (value: number) => 230 - value / peak * 200;
  return <><div className={s.legend}>{series.map((item, index) => <span key={item.name}><i style={{ background: colors[index % colors.length] }} />{item.name}</span>)}</div>
    <svg className={s.plot} viewBox="0 0 800 280" role="img" aria-label="Compatible venue probability-density overlays on a common USD price axis" onPointerMove={event => {
      const matrix = event.currentTarget.getScreenCTM();
      if (matrix) { const local = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()); setProbe(min + Math.max(0, Math.min(700, local.x - 50)) / 700 * (max - min)); }
    }} onPointerLeave={() => setProbe(undefined)}>
      {[0, 1, 2, 3].map(i => <line key={i} x1="50" x2="750" y1={230 - i * 65} y2={230 - i * 65} stroke="var(--ui-line)" />)}
      {series.map((item, index) => <path key={item.name} d={item.points.map((p, i) => `${i ? 'L' : 'M'}${x(p.price)},${y(p.density)}`).join(' ')} fill="none" stroke={colors[index % colors.length]} strokeWidth="2" strokeDasharray={index ? `${index * 3} 3` : undefined} />)}
      {probe != null && <line x1={x(probe)} x2={x(probe)} y1="25" y2="230" stroke="var(--ui-muted)" />}
      {[0, .5, 1].map(f => <text key={f} x={50 + f * 700} y="263" textAnchor={f === 0 ? 'start' : f === 1 ? 'end' : 'middle'}>{usd(min + f * (max - min))}</text>)}
    </svg>
    <p className={s.note}>{probe == null ? 'Move across the curves to inspect cumulative probabilities. Use the outcome fields above for exact-price comparisons.' : `At or below ${usd(probe)}: ${records.map(item => `${item.name} ${pct(chartProbability(item.record, 'below', probe))}`).join(' · ')}`}</p>
  </>;
}
function CrossPanel({ input }: { input: ExplorationInput }) {
  const result = useResearch<CrossVenue>('cross-venue', input);
  const [hidden, setHidden] = useState<string[]>([]);
  const data = result.data;
  const compatible = data?.venues.filter(venue => venue.status === 'compatible') ?? [];
  const records = data?.anchor.status === 'eligible' && data.anchor.evidence ? [
    { name: sourceNames[input.source], record: data.anchor.evidence },
    ...compatible.filter(venue => !hidden.includes(venue.source)).map(venue => ({ name: sourceNames[venue.source as keyof typeof sourceNames] ?? venue.source, record: venue.reading!.evidence! })),
  ] : [];
  return <div className={s.panel}><LoadState {...result} />{data && <>
    <p className={s.note}>Exact expiry, recorded settlement identity, model and risk-neutral measure must match. Observations must be within 60 seconds and pass the reporting-quality policy. Similar venue names or UTC expiries alone do not establish compatibility.</p>
    {compatible.length > 0 ? <>
      <div className={s.choices}>{compatible.map(venue => <label key={venue.source}><input type="checkbox" checked={!hidden.includes(venue.source)} onChange={event => setHidden(event.target.checked ? hidden.filter(source => source !== venue.source) : [...hidden, venue.source])} />{sourceNames[venue.source as keyof typeof sourceNames]}</label>)}</div>
      {records.length > 0 && <VenueOverlay records={records} />}
    </> : <div className={s.empty}><strong>No compatible cross-venue overlay at this cutoff</strong><p>The venue checks below explain the exclusions. Incompatible settlement distributions are not overlaid.</p></div>}
    <div className="data-table"><table><thead><tr><th>Venue</th><th>Eligibility</th><th>Probability</th><th>Δ vs {sourceNames[input.source]}</th><th>Settlement / reason</th></tr></thead><tbody>
      <tr><th scope="row">{sourceNames[input.source]} · anchor</th><td>{data.anchor.status}</td><td>{pct(data.anchor.probability)}</td><td>—</td><td>{input.settlement_reference}{data.anchor.reasons.length > 0 && <small>{data.anchor.reasons.map(flagLabel).join('; ')}</small>}</td></tr>
      {data.venues.map((venue, index) => <tr key={`${venue.source}:${index}`}><th scope="row">{sourceNames[venue.source as keyof typeof sourceNames]}</th><td>{venue.status}</td><td>{pct(venue.reading?.probability ?? null)}</td><td>{pp(venue.difference_pp)}</td><td>{venue.settlement_reference ?? 'No recorded exact expiry'}<small>{venue.reasons.map(flagLabel).join('; ')}</small></td></tr>)}
    </tbody></table></div>
    <p className={s.note}>The chart shows density, not probability; all curves share the same USD price axis. Differences are percentage points in market-implied pricing, not arbitrage returns or physical-probability forecasts. {data.truncated && 'Identity discovery is limited to 50 candidates; results are truncated.'}</p>
    <button className="text-button" onClick={() => exportData('cross-venue', data)}>Export compatibility & evidence</button>
  </>}</div>;
}

function PercentilePanel({ input }: { input: ExplorationInput }) {
  const [days, setDays] = useState(30);
  const result = useResearch<Percentiles>('percentiles', { ...input, lookback_days: days });
  const data = result.data;
  return <div className={s.panel}>
    <div className={s.controls}><label>Historical lookback<select aria-label="Percentile lookback" value={days} onChange={event => setDays(Number(event.target.value))}><option value="30">30 days</option><option value="90">90 days</option></select></label></div>
    <LoadState {...result} />{data && <>
      <p className={s.note}>Current tenor {figure(data.target_tenor_days, 2)} days. Daily observations use the nearest listed tenor within ±{figure(data.tolerance_days, 2)} days, from the same venue, model and settlement definition. This is a tenor-matched sample, not a constant-maturity interpolation.</p>
      <div className={s.ranks}>{[
        { name: 'ATM IV percentile', rank: data.atm_iv, value: data.atm_iv.current == null ? '—' : `${figure(data.atm_iv.current * 100)}% annualized` },
        { name: '25Δ put − call skew percentile', rank: data.skew_vp, value: data.skew_vp.current == null ? '—' : `${figure(data.skew_vp.current)} vol pts` },
      ].map(metric => <article key={metric.name}><h3>{metric.name}</h3><strong>{metric.rank.percentile == null ? 'Unavailable' : `${figure(metric.rank.percentile, 1)}th`}</strong><span>{metric.value}</span><div className={s.rankTrack} role="img" aria-label={metric.rank.percentile == null ? 'Insufficient evidence for a percentile' : `${metric.rank.percentile.toFixed(1)} percentile`}>{metric.rank.percentile != null && <i style={{ left: `${metric.rank.percentile}%` }} />}</div><p>{metric.rank.samples}/{days} eligible daily samples{metric.rank.reason ? ` · ${metric.rank.reason}` : ''}</p></article>)}</div>
      <p className={s.note}>Empirical midrank: 100 × (observations below current + ½ ties) / sample count. Minimum 20 observations, excluding today. This is a percentile, not min–max “IV rank” or a forecast.</p>
      <details className={s.details}><summary>Tenor matches, missing days & provenance</summary><div className="data-table"><table><thead><tr><th>Cutoff · UTC</th><th>Tenor · days</th><th>ATM IV</th><th>Skew · vol pts</th><th>Evidence</th></tr></thead><tbody>{data.history.map(row => <tr key={row.cutoff}><th scope="row">{utc(row.cutoff)}</th><td>{figure(row.tenor_days)}</td><td>{row.atm_iv == null ? '—' : `${figure(row.atm_iv * 100)}%`}</td><td>{figure(row.skew_vp)}</td><td>{row.reasons.length ? row.reasons.map(flagLabel).join('; ') : row.snapshot_id}</td></tr>)}</tbody></table></div></details>
      <button className="text-button" onClick={() => exportData('volatility-percentiles', data)}>Export percentile evidence</button>
    </>}
  </div>;
}

export function EventPanel({ input, onInspect }: { input: ExplorationInput; onInspect: (request: ResearchInput) => void }) {
  const [name, setName] = useState(''), [time, setTime] = useState(new Date(Date.parse(input.as_of) - 86400000).toISOString().slice(0, -1));
  const [url, setUrl] = useState(''), [event, setEvent] = useState<{ event_name: string; event_at: string; event_url?: string }>();
  const result = useResearch<EventStudy>('events', event ? { ...input, ...event } : null);
  const data = result.data;
  return <div className={s.panel}>
    <p className={s.note}>Enter a timestamped event from your research. Compare the same outcome immediately before it and 15m, 1h, 4h and 24h afterward. Event metadata is user supplied, not an automatically verified news feed.</p>
    <form className={s.eventForm} onSubmit={event => { event.preventDefault(); setEvent({ event_name: name.trim(), event_at: new Date(`${time}Z`).toISOString(), ...(url.trim() ? { event_url: url.trim() } : {}) }); }}>
      <label>Event name<input required maxLength={120} value={name} onChange={event => setName(event.target.value)} placeholder="e.g. FOMC statement" /></label>
      <UtcDateTimeField label="Event timestamp" name="event-at" max={input.as_of} value={time} onChange={setTime} />
      <label>Source URL · optional<input type="url" value={url} onChange={event => setUrl(event.target.value)} placeholder="https://…" /></label>
      <button className="secondary-button" disabled={result.busy} type="submit">Analyze event</button>
    </form>
    <LoadState {...result} />{data && <>
      <div className={s.eventNote}><h3>{data.request.event_name}</h3><p>{data.note}</p>{data.request.event_url && <a href={data.request.event_url} target="_blank" rel="noreferrer">Event source</a>}</div>
      <p className={s.note}>Baseline reporting cutoff: {utc(data.baseline_cutoff)}. Quotes must be fresh at every cutoff; post-event readings must actually have been observed after the event. Pending horizons are not evaluated using future data.</p>
      <div className="data-table"><table><thead><tr><th>After event</th><th>Before</th><th>After</th><th>Change</th><th>Status / action</th></tr></thead><tbody>{data.windows.map(window => <tr key={window.minutes_after}>
        <th scope="row">+{window.minutes_after < 60 ? `${window.minutes_after}m` : `${window.minutes_after / 60}h`}<small>{utc(window.cutoff)}</small></th>
        <td>{pct(window.comparison?.reference.probability ?? null)}</td><td>{pct(window.comparison?.current.probability ?? null)}</td><td>{pp(window.comparison?.change_pp ?? null)}</td>
        <td>{window.status}{window.comparison && <button className="text-button" onClick={() => onInspect(window.comparison!.request)}>Inspect / save</button>}</td>
      </tr>)}</tbody></table></div>
      <details className={s.details}><summary>Event-window quality & snapshot provenance</summary>{data.windows.map(window => <div key={window.minutes_after}><strong>+{window.minutes_after} minutes</strong><p>{window.comparison ? `${window.comparison.reference.snapshot?.id ?? 'No reference snapshot'} → ${window.comparison.current.snapshot?.id ?? 'No post-event snapshot'}` : 'Horizon has not occurred at this reporting cutoff.'}</p><p>{window.comparison?.reasons.map(flagLabel).join('; ')}</p></div>)}</details>
      <button className="text-button" onClick={() => exportData('event-study', data)}>Export event & full comparison evidence</button>
    </>}
  </div>;
}
