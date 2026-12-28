'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage, flagLabel, utc } from '@/lib/intelligence';
import type { MarketOverview } from '../../../src/intelligence/overview';
import type { ResearchInput } from '../../../src/intelligence/research.schema';
import ComparisonChart from './ComparisonChart';
import Icon from './Icon';
import { figure } from './format';
import s from './MarketIntelligence.module.css';
import { OPTIONS_SOURCE_NAMES, type OptionsSource } from '../../../src/options/types';
import { IMPLIED_RANGE_BANDS } from '../../../src/options/ranges';
import ResearchExploration from './ResearchExploration';

type Selection = { expires_at: string; model_version: string; settlement_reference: string; collection_reason?: string | null };
type Props = {
  at: string; source: OptionsSource; loading: boolean; selections: Selection[];
  onInspect: (request: ResearchInput) => void;
};
const key = (row: Selection) => JSON.stringify([row.expires_at, row.model_version, row.settlement_reference]);
const money = (value: number | null | undefined) => value == null ? '—' : `$${figure(value, value < 1000 ? 2 : 0)}`;
const exactMoney = (value: number) => `$${value.toLocaleString('en-US', { maximumFractionDigits: 2 })}`;
const percent = (value: number | null | undefined) => value == null ? '—' : `${figure(value * 100)}%`;
const delta = (value: number | null | undefined) => value == null ? '—' : `${value > 0 ? '+' : ''}${figure(value)} pp`;
const shortTime = (value: string) => new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });

export default function MarketIntelligence({ at, source, loading, selections, onInspect }: Props) {
  const [selected, setSelected] = useState('');
  // Default by maturity, never by whichever fit happens to look usable.
  const initial = selections.filter(row => Date.parse(row.expires_at) > Date.parse(at)).sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at))[0];
  const selection = selected ? selections.find(row => key(row) === selected) : initial;
  return <section className={s.intelligence} aria-label="Market repricing intelligence">
    <div className={s.scope}>
      <div><strong>Market repricing</strong><span>One settlement · two reporting cutoffs</span></div>
      <div className={s.settlementControl}><label>Settlement · UTC<select aria-label="Intelligence settlement" value={selected || (initial ? key(initial) : '')}
        disabled={loading || !selections.length} onChange={event => setSelected(event.target.value)}>
        {!selections.length && <option value="">{loading ? 'Loading settlements…' : `No recorded ${OPTIONS_SOURCE_NAMES[source]} settlements`}</option>}
        {selected && !selection && <option value={selected}>Selected settlement unavailable</option>}
        {selections.map((row, index) => <option key={key(row)} value={key(row)}>{shortTime(row.expires_at)}{row.expires_at.slice(0, 10) === at.slice(0, 10) ? ' · Today' : ''}{row.collection_reason ? ' · unavailable' : ''}{selections.filter(other => other.expires_at === row.expires_at).length > 1 ? ` · Series ${index + 1}` : ''}</option>)}
      </select></label></div>
    </div>
    <SelectedMarket key={`${source}:${at}:${selection ? key(selection) : 'none'}`} at={at} source={source} selection={selection} loading={loading} onInspect={onInspect} />
  </section>;
}

function SelectedMarket({ at, source, selection, loading, onInspect }: Omit<Props, 'selections'> & { selection?: Selection }) {
  const [data, setData] = useState<MarketOverview>(), [error, setError] = useState(''), [retry, setRetry] = useState(0);
  const [alternativeCutoff, setAlternativeCutoff] = useState<string>();
  const referenceCutoff = alternativeCutoff ?? (at ? new Date(Date.parse(at) - 86400000).toISOString() : '');
  const elapsed = alternativeCutoff ? `${((Date.parse(at) - Date.parse(alternativeCutoff)) / 3600000).toFixed(2)}h` : '24h';
  useEffect(() => {
    if (!selection || !at) return;
    const controller = new AbortController();
    setData(undefined); setError('');
    api<MarketOverview>('/intelligence/BTC/research/overview', { method: 'POST', signal: controller.signal, body: {
      expires_at: selection.expires_at, model_version: selection.model_version, settlement_reference: selection.settlement_reference,
      source, current_cutoff: at, reference_cutoff: referenceCutoff,
    } }).then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
    return () => controller.abort();
  }, [at, source, selection, retry, referenceCutoff]);
  const pending = loading || (!!selection && !!at && !data && !error);
  const c = data?.comparison, context = c?.current.status === 'eligible' ? c.current.context : null;
   const central = data?.ranges.current.find(range => range.mass === IMPLIED_RANGE_BANDS[0].mass);
  const available = c?.status === 'eligible';
  const inspect = (row: NonNullable<typeof data>['outcomes'][number]) => {
    if (c) onInspect({ ...c.request, threshold: row.threshold, operator: row.operator });
  };
  return <div aria-busy={pending}>
    {error && <div className="feedback" role="alert"><Icon name="info" /><span>{error}</span><button onClick={() => setRetry(n => n + 1)}>Retry intelligence</button></div>}
    <div className={s.lead}>
      <section className={`research-card ${s.distribution}`}>
        <header className="card-heading"><div><h2>Implied probability distribution</h2><p>{selection ? `${shortTime(selection.expires_at)} UTC settlement` : 'Select a recorded settlement to begin'}</p></div><span className="subtle-badge">Risk-neutral pricing</span></header>
        {selection?.collection_reason && <p className={s.caption} role="status">Latest collection: {selection.collection_reason === 'insufficient_strike_coverage' ? 'Not enough fresh, two-sided strikes on both sides of the forward to fit this expiry.' : selection.collection_reason === 'invalid_forward' ? 'A valid forward price could not be established from the available quotes.' : selection.collection_reason.replace(/_/g, ' ')} No substitute expiry is used.</p>}
        <div className={s.legend}>
          <span><i className="legend-line" />Current{c && c.current.status !== 'eligible' ? ' · unavailable' : ''}</span>
          <span><i className="legend-line reference" />{elapsed} earlier{alternativeCutoff ? ' · alternative' : ''}{c && c.reference.status !== 'eligible' ? ' · unavailable' : ''}</span>
        </div>
        {pending ? <div className="chart-skeleton" role="status" aria-label="Loading probability distributions" /> : <ComparisonChart comparison={c} allowPartial showThreshold={false} onResearch={c ? (threshold, operator) => onInspect({ ...c.request, threshold, operator }) : undefined} />}
        <div className={s.bands} aria-label="Central implied price ranges">{IMPLIED_RANGE_BANDS.map(({ sigma, mass }) => {
          const band = data?.ranges.current.find(row => row.mass === mass), before = data?.ranges.reference.find(row => row.mass === mass);
          return <div key={mass}><span>{sigma}σ equivalent · {(mass * 100).toFixed(2)}%{band?.extrapolated && <span title="One or both bounds lie outside observed option strikes"> *</span>}</span>
            <strong>{band ? `${money(band.low)} – ${money(band.high)}` : '—'}</strong>
            <small>Prior {before ? `${money(before.low)} – ${money(before.high)}` : 'unavailable'}</small></div>;
        })}</div>
        <p className={s.caption}>Equal-tailed risk-neutral ranges with normal-equivalent coverage, not mean ± σ price bands or forecast confidence intervals. The fitted distribution can be skewed. * Bounds outside quoted strikes.</p>
      </section>
      <section className={`research-card ${s.brief}`} aria-live="polite">
        <header className="card-heading"><h2>Market brief</h2><Icon name="file" size={18} /></header>
        <span className={s.briefLabel}>{available ? `Largest tracked change · ${elapsed}${alternativeCutoff ? ' alternative' : ''}` : pending ? 'Reading the evidence…' : 'Coverage update'}</span>
        <h3>{data?.brief.headline ?? (pending ? 'Comparing matched readings…' : 'Waiting for eligible observations.')}</h3>
        {data?.brief.statements.map(text => <p key={text}>{text}</p>)}
        {!data && !pending && <p>Connect to recorded data to see probability changes for a fixed settlement.</p>}
        {!alternativeCutoff && data?.alternative && <div className={s.alternative}>
          <strong>24h reference unavailable</strong>
          <p>An eligible earlier reading is available at {data.alternative.reference_cutoff} — {data.alternative.elapsed_hours.toFixed(2)} hours before the current cutoff. Freshness is checked at that reporting time.</p>
          <button className="secondary-button" onClick={() => setAlternativeCutoff(data.alternative!.reference_cutoff)}>Use {data.alternative.elapsed_hours.toFixed(2)}h comparison</button>
        </div>}
        {alternativeCutoff && <div className={s.alternative}><strong>Alternative comparison · {elapsed}</strong><p>The exact 24h reference was unavailable. This comparison uses {alternativeCutoff}; it is not a 24h change.</p><button className="text-button" onClick={() => setAlternativeCutoff(undefined)}>Return to exact 24h</button></div>}
        {!alternativeCutoff && c?.reference.status === 'unavailable' && c.current.status === 'eligible' && !data?.alternative && <p>No eligible alternative found among the 100 latest snapshots in the preceding 24 hours before the requested reference. Use Repricing for a custom cutoff.</p>}
        <div className={s.cutoffs}><span>Current cutoff<strong>{at ? `${shortTime(at)} UTC` : 'Unavailable'}</strong></span><span>Reference cutoff<strong>{referenceCutoff ? `${shortTime(referenceCutoff)} UTC` : 'Unavailable'}</strong></span></div>
        <p className={s.briefNote}>Descriptive changes among the four tracked outcomes. No causal explanation or forecast is inferred.</p>
      </section>
    </div>
    <section className={`research-card ${s.movers}`}>
      <header className="card-heading"><div><h2>Probability movers</h2><p>{available ? 'Ranked by absolute change across four fixed outcomes' : 'Fixed outcomes · changes require both eligible readings'}</p></div><span className="subtle-badge">Same settlement / model</span></header>
       <div className="data-table"><table><thead><tr><th>BTC at settlement</th><th>{elapsed} earlier</th><th>Current</th><th>Change</th><th><span className="visually-hidden">Inspect repricing</span></th></tr></thead>
        <tbody>{data?.outcomes.map(row => <tr key={`${row.operator}:${row.threshold}`}>
          <th scope="row">{row.operator === 'lte' ? 'At or below' : 'Above'} {exactMoney(row.threshold)}
            {(row.current_flags.includes('threshold_extrapolated') || row.reference_flags.includes('threshold_extrapolated')) && <small title="This outcome lies outside quoted strikes in at least one reading">Extrapolated</small>}
          </th><td>{percent(row.reference_probability)}</td><td>{percent(row.current_probability)}</td>
          <td><span className={s.change}>{row.change_pp != null && <Icon name={row.change_pp < 0 ? 'down' : 'up'} size={13} />}{delta(row.change_pp)}</span></td>
          <td><button className="text-button" aria-label={`Inspect BTC ${row.operator === 'lte' ? 'at or below' : 'above'} ${exactMoney(row.threshold)}`} onClick={() => inspect(row)}>Inspect<Icon name="chevron" size={14} /></button></td>
        </tr>)}</tbody></table></div>
      {!data?.outcomes.length && <div className="table-empty">{pending ? 'Evaluating fixed outcomes…' : 'No eligible observation is available to define monitored outcomes.'}</div>}
      <p className={s.caption}>{data?.grid.anchor_spot
        ? `Levels fixed at 20% / 10% below and 10% / 20% above the ${data.grid.reference_available ? 'reference' : 'current'} spot (${money(data.grid.anchor_spot)}). ${data.grid.reference_available ? 'Identical dollar levels at both cutoffs.' : 'Reference unavailable; changes are not calculated.'}`
        : 'Levels use a documented spot-relative grid, then remain fixed across both readings.'}</p>
    </section>
    {c && <ResearchExploration request={c.request} defaultThreshold={context?.spot_usd} onInspect={onInspect} />}
    <div className={`${s.metrics}${pending ? ' pending' : ''}`}>
      <article className="metric-tile spot-tile"><div className="metric-label">BTC reference price</div><strong>{money(context?.spot_usd)}</strong><div className="tile-bottom"><span>{context && c?.current.snapshot ? `${shortTime(c.current.snapshot.observed_at)} UTC` : pending ? 'Loading observations…' : 'Current reading unavailable'}</span></div></article>
      <article className={`metric-tile ${s.rangeMetric}`}><div className="metric-label">1σ-equivalent range</div><strong>{central ? `${money(central.low)} – ${money(central.high)}` : '—'}</strong><div className="tile-bottom"><span>68.27% central implied probability{central?.extrapolated ? ' · extrapolated tails' : ''}</span></div></article>
      <article className="metric-tile"><div className="metric-label">ATM implied volatility</div><strong>{context?.atm_iv == null ? '—' : <>{figure(context.atm_iv * 100)}<small>%</small></>}</strong><div className="tile-bottom"><span>Selected settlement · annualized</span></div></article>
      <article className="metric-tile"><div className="metric-label">Downside skew</div><strong>{context?.put_minus_call_iv_vp == null ? '—' : <>{figure(context.put_minus_call_iv_vp)}<small>vol pts</small></>}</strong><div className="tile-bottom"><span>25Δ put − call IV · same reading</span></div></article>
    </div>
    {c && <details className={s.quality}>
      <summary><Icon name="info" size={16} />Data quality &amp; provenance<span>{c.current.status === 'eligible' ? 'Current eligible' : 'Current unavailable'} · {c.reference.status === 'eligible' ? 'Reference eligible' : 'Reference unavailable'}</span></summary>
      <div className={s.qualityGrid}>{([['Current', c.current], ['Reference', c.reference]] as const).map(([name, reading]) => <section key={name}><h3>{name} reading</h3>
        <dl><dt>Observed</dt><dd>{utc(reading.snapshot?.observed_at ?? null)}</dd><dt>Recorded</dt><dd>{utc(reading.snapshot?.recorded_at ?? null)}</dd><dt>Snapshot</dt><dd>{reading.snapshot?.id ?? 'Unavailable'}</dd></dl>
        <ul>{[...new Set([...reading.reasons, ...reading.quality_flags.filter(flag => flag !== 'threshold_extrapolated'), ...(reading.context?.reasons ?? [])])].map(flag => <li key={flag}>{flagLabel(flag)}</li>)}</ul>
      </section>)}</div>
      <p>{OPTIONS_SOURCE_NAMES[source]} · {selection?.settlement_reference} · {selection?.model_version} · {c.policy.version}. No stale fallback or expiry substitution. Selection defaults to the nearest listed settlement at least seven days out, otherwise the nearest listed settlement.</p>
    </details>}
  </div>;
}
