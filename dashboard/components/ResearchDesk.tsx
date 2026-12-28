'use client';
import { useEffect, useRef, useState } from 'react';
import { api, getKey } from '@/lib/api';
import { errorMessage, flagLabel, path, seriesKey, sourceNames, utc, type DistributionRecord, type HistoryPage, type Series, type SeriesPage } from '@/lib/intelligence';
import { downloadFile } from '@/lib/pilot';
import type { ResearchComparison, ResearchFinding, ResearchInput } from '../../src/intelligence/research.schema';
import Icon from './research/Icon';
import Dialog from './research/Dialog';
import UtcDateTimeField from './research/UtcDateTimeField';
import ComparisonChart from './research/ComparisonChart';
import MarketInputs from './research/MarketInputs';
import { date, figure } from './research/Overview';
import { OPTIONS_SOURCE_NAMES, type OptionsSource } from '../../src/options/types';

const root = '/intelligence/BTC/research';
const inputTime = (at: string) => at ? new Date(at).toISOString().replace(/Z$/, '') : '';
const signed = (n: number | null | undefined) => n == null ? '—' : `${n > 0 ? '+' : ''}${figure(n)}`;
type Props = { at: string; source?: OptionsSource; mode?: 'compare' | 'findings'; focus?: { expiry: string; model: string; request?: ResearchInput }; onConnect?: () => void };

export default function ResearchDesk({ at, source = 'deribit', mode = 'compare', focus, onConnect }: Props) {
  const [series, setSeries] = useState<Series[]>([]), [selected, setSelected] = useState(focus ? JSON.stringify([focus.expiry, focus.model]) : '');
  const [offset, setOffset] = useState(0), [next, setNext] = useState<number | null>(null), [revision, setRevision] = useState(0);
  const [records, setRecords] = useState<DistributionRecord[]>([]), [identity, setIdentity] = useState('');
  const [loading, setLoading] = useState(false), [recordBusy, setRecordBusy] = useState(false), [error, setError] = useState('');
  const [threshold, setThreshold] = useState(focus?.request ? String(focus.request.threshold) : ''), [operator, setOperator] = useState<'lte' | 'gt'>(focus?.request?.operator ?? 'lte');
  const [reference, setReference] = useState(''), [current, setCurrent] = useState('');
  const [busy, setBusy] = useState(false), [configure, setConfigure] = useState(mode === 'compare');
  const [comparison, setComparison] = useState<ResearchComparison>(), [finding, setFinding] = useState<ResearchFinding>();
  const request = useRef<AbortController | null>(null);
  const chosen = series.find(item => seriesKey(item) === selected) || (focus && selected === JSON.stringify([focus.expiry, focus.model]) ? { expires_at: focus.expiry, model_version: focus.model } : undefined);
  const record = records.find(item => item.settlement_reference === identity);
  useEffect(() => () => request.current?.abort(), []);
  useEffect(() => {
    setCurrent(inputTime(focus?.request?.current_cutoff ?? at));
    setReference(focus?.request?.reference_cutoff ? inputTime(focus.request.reference_cutoff) : at ? inputTime(new Date(Date.parse(at) - 86400000).toISOString()) : '');
  }, [at, focus?.request]);
  useEffect(() => {
    if (!at || mode === 'findings') return;
    const controller = new AbortController(); setLoading(true); setError('');
    api<SeriesPage>(path('series', { source, as_of: at, offset: String(offset) }), { signal: controller.signal }).then(page => {
      if (controller.signal.aborted) return;
      setSeries(old => offset ? [...new Map([...old, ...page.series].map(item => [seriesKey(item), item])).values()] : page.series);
      const preferred = page.series.find(s => s.expires_at === focus?.expiry && s.model_version === focus.model) || page.series[0];
      setSelected(old => old || (preferred ? seriesKey(preferred) : '')); setNext(page.next_offset);
    }).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [at, source, mode, offset, revision, focus?.expiry, focus?.model]);
  useEffect(() => {
    setRecords([]); setIdentity('');
    if (!chosen || !at) return;
    const controller = new AbortController(); setRecordBusy(true);
    api<HistoryPage>(path('distributions', { source, as_of: at, expires_at: chosen.expires_at, model_version: chosen.model_version, limit: '100' }), { signal: controller.signal }).then(page => {
      if (controller.signal.aborted) return;
      const distinct = [...new Map(page.distributions.filter(r => r.settlement_reference).map(r => [r.settlement_reference, r])).values()];
      const requestedIdentity = focus?.request?.settlement_reference;
      setRecords(distinct); setIdentity(requestedIdentity && selected === JSON.stringify([focus?.expiry, focus?.model]) ? requestedIdentity : distinct[0]?.settlement_reference || '');
    }).catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); }).finally(() => { if (!controller.signal.aborted) setRecordBusy(false); });
    return () => controller.abort();
  }, [selected, source, at, revision]);
  async function evaluate(save: boolean) {
    if (busy) return;
    if (!save && !record) { setError('No recorded settlement is available. Check your API connection or load more settlements.'); return; }
    const controller = new AbortController(); request.current?.abort(); request.current = controller;
    setBusy(true); setError('');
    try {
      // Saving always uses the displayed comparison's request, not unsubmitted form edits.
      const input: ResearchInput = save && comparison ? comparison.request : {
        source, expires_at: record!.expires_at!, model_version: record!.model_version, settlement_reference: identity,
        threshold: Number(threshold), operator, reference_cutoff: new Date(`${reference}Z`).toISOString(), current_cutoff: new Date(`${current}Z`).toISOString(),
      };
      if (Date.parse(input.reference_cutoff) >= Date.parse(input.current_cutoff) || Date.parse(input.current_cutoff) > Date.now()) throw new Error('Reference cutoff must precede the current cutoff. Both must be in the past.');
      if (!(input.threshold > 0)) throw new Error('Enter a BTC price level greater than zero.');
      if (save) {
        const value = await api<ResearchFinding>(`${root}/findings`, { method: 'POST', body: input, signal: controller.signal });
        if (!controller.signal.aborted) { setFinding(value); setComparison(value.comparison); }
      } else {
        const value = await api<ResearchComparison>(`${root}/comparisons`, { method: 'POST', body: input, signal: controller.signal });
        if (!controller.signal.aborted) { setFinding(undefined); setComparison(value); setConfigure(false); }
      }
    } catch (e) { if (!controller.signal.aborted) setError(errorMessage(e)); }
    finally { if (!controller.signal.aborted) setBusy(false); }
  }
  if (mode === 'findings') return <FindingLibrary onConnect={onConnect} />;
  return <div className="comparison-workspace">
    <div className="section-toolbar"><div className="comparison-identity"><div><strong>{comparison ? `BTC ${comparison.request.operator === 'lte' ? 'at or below' : 'above'} $${figure(comparison.request.threshold, 2)}` : 'New research comparison'}</strong><span>{comparison ? `Settles ${utc(comparison.request.expires_at)}` : 'Fixed price level · exact settlement'}</span></div></div><div className="toolbar-actions"><button className="secondary-button" disabled={busy} onClick={() => setConfigure(true)}><Icon name="settings" size={16} />{comparison ? 'Edit comparison' : 'Set up comparison'}</button>{comparison && !finding && <button className="primary-button" disabled={busy} onClick={() => void evaluate(true)}><Icon name="file" size={16} />{busy ? 'Saving…' : 'Save finding'}</button>}</div></div>
    {error && !configure && <div className="feedback" role="alert"><Icon name="info" /><span>{error}</span></div>}
    {comparison ? <FindingResult comparison={comparison} finding={finding} /> : <section className="research-card"><div className="card-heading"><div><h2>How has the distribution changed?</h2><p>Compare the same settlement at two reporting cutoffs.</p></div></div><ComparisonChart /></section>}
    {configure && <Dialog title="Set up a comparison" onClose={() => { if (!busy) setConfigure(false); }}><form onSubmit={e => { e.preventDefault(); void evaluate(false); }}>
      <p className="field-note">{OPTIONS_SOURCE_NAMES[source]} · BTC options</p>
      <fieldset disabled={busy}><div className="comparison-fields">
        <label>Settlement · UTC<select value={selected} onChange={e => setSelected(e.target.value)} disabled={loading || (!series.length && !chosen)}>{!series.length && !chosen && <option value="">{loading ? 'Loading settlements…' : 'No recorded settlements'}</option>}{chosen && !series.some(item => seriesKey(item) === selected) && <option value={selected}>{utc(chosen.expires_at)} / {chosen.model_version}</option>}{series.map(item => <option key={seriesKey(item)} value={seriesKey(item)}>{utc(item.expires_at)} / {item.model_version}</option>)}</select></label>
        {next != null && <button className="text-button" type="button" disabled={loading} onClick={() => setOffset(next)}>Load more settlements</button>}
        <div className="two-fields"><label>BTC outcome<select value={operator} onChange={e => setOperator(e.target.value as 'lte' | 'gt')}><option value="lte">At or below</option><option value="gt">Above</option></select></label><label>Price level · USD<input name="threshold" type="number" min="0.01" step="any" required placeholder="90000" value={threshold} onChange={e => setThreshold(e.target.value)} /></label></div>
        <div className="two-fields"><UtcDateTimeField label="Reference cutoff" name="reference-cutoff" value={reference} onChange={setReference} /><UtcDateTimeField label="Current cutoff" name="current-cutoff" value={current} onChange={setCurrent} /></div>
        {records.length > 1 && <label>Settlement reference<select value={identity} onChange={e => setIdentity(e.target.value)}>{records.map(r => <option key={r.settlement_reference!}>{r.settlement_reference}</option>)}</select></label>}
      </div></fieldset>
      <p className="field-note">Both readings use the same venue, settlement and model. All times are UTC.</p>
      {error && <div className="feedback" role="alert"><span>{error}</span><button type="button" onClick={() => setRevision(n => n + 1)}>Retry data</button></div>}
      {!record && !loading && !recordBusy && <p className="field-note">No stored observation found for this selection. {onConnect && <button type="button" className="text-button" onClick={() => { setConfigure(false); onConnect(); }}>Connection settings</button>}</p>}
      <div className="dialog-actions"><button type="button" className="secondary-button" disabled={busy} onClick={() => setConfigure(false)}>Cancel</button><button className="primary-button" type="submit" disabled={busy || loading || recordBusy}><Icon name="chart" size={16} />{busy ? 'Comparing…' : 'Compare readings'}</button></div>
    </form></Dialog>}
  </div>;
}

function Evidence({ comparison: c, onClose }: { comparison: ResearchComparison; onClose: () => void }) {
  return <Dialog title="Evidence & methodology" onClose={onClose}><div className="evidence-content">{([['Reference', c.reference], ['Current', c.current]] as const).map(([label, reading]) => <section key={label}><h3>{label} reading <span className="subtle-badge">{reading.status}</span></h3><dl><dt>Requested cutoff</dt><dd>{utc(reading.cutoff)}</dd><dt>Observed</dt><dd>{utc(reading.snapshot?.observed_at || null)}</dd><dt>Recorded</dt><dd>{utc(reading.snapshot?.recorded_at || null)}</dd><dt>Snapshot</dt><dd>{reading.snapshot?.id || 'Unavailable'}</dd></dl>{[...reading.reasons, ...reading.quality_flags, ...(reading.context?.reasons || [])].length > 0 && <ul>{[...new Set([...reading.reasons, ...reading.quality_flags, ...(reading.context?.reasons || [])])].map(reason => <li key={reason}>{flagLabel(reason)}</li>)}</ul>}</section>)}<section><h3>Contract identity</h3><dl><dt>Settlement reference</dt><dd>{c.request.settlement_reference}</dd><dt>Model</dt><dd>{c.request.model_version}</dd><dt>Policy / evaluator</dt><dd>{c.policy.version} / {c.evaluator_version}</dd></dl></section><section><h3>Interpretation</h3><ul>{c.limitations.map(text => <li key={text}>{text}</li>)}</ul></section></div></Dialog>;
}

export function FindingResult({ comparison: c, finding }: { comparison: ResearchComparison; finding?: ResearchFinding }) {
  const [evidence, setEvidence] = useState(false), [error, setError] = useState(''), [exporting, setExporting] = useState('');
  async function download(format: 'json' | 'csv' | 'markdown') {
    if (!finding) return;
    setExporting(format); setError('');
    try {
      const response = await fetch(`/v1${root}/findings/${finding.id}/export?format=${format}`, { headers: { 'x-api-key': getKey() } });
      if (!response.ok) throw new Error(`Export failed (${response.status}). Check your connection and access key, then retry.`);
      downloadFile(`implied-finding-${finding.id}.${format === 'markdown' ? 'md' : format}`, await response.text(), response.headers.get('content-type') || 'text/plain');
    } catch (e) { setError(errorMessage(e)); } finally { setExporting(''); }
  }
  return <div className="finding-result" aria-live="polite">
    <div className="result-metrics">
      <article className="metric-tile spot-tile"><div className="metric-label"><span className="tile-icon"><Icon name="chart" /></span>Probability change</div><strong>{signed(c.change_pp)}{c.change_pp != null && <small>pp</small>}</strong><div className="tile-bottom"><span>{c.status === 'eligible' ? 'Percentage points' : 'Comparison unavailable'}</span><span>Fixed outcome</span></div><div className="tile-contour" aria-hidden="true" /></article>
      <article className="metric-tile"><div className="metric-label"><span className="legend-line reference" />Reference probability</div><strong>{c.display.reference_percent ?? '—'}{c.display.reference_percent != null && <small>%</small>}</strong><div className="tile-bottom"><span>{utc(c.request.reference_cutoff)}</span></div></article>
      <article className="metric-tile"><div className="metric-label"><span className="legend-line" />Current probability</div><strong>{c.display.current_percent ?? '—'}{c.display.current_percent != null && <small>%</small>}</strong><div className="tile-bottom"><span>{utc(c.request.current_cutoff)}</span></div></article>
    </div>
    {c.status !== 'eligible' && <div className="feedback"><Icon name="info" /><span>{c.reasons.map(reason => `${reason.startsWith('reference:') ? 'Reference' : 'Current'}: ${flagLabel(reason.split(':').slice(1).join(':'))}`).join('. ')}</span></div>}
    <div className="comparison-grid">
      <section className="research-card"><header className="card-heading"><div><h2>Implied settlement distribution</h2><p>{sourceNames[c.request.source]} · {utc(c.request.expires_at)} settlement · {c.request.source === 'polymarket' ? 'prediction-market pricing' : 'risk-neutral pricing'}</p></div><button className="icon-button" aria-label="Inspect comparison evidence" onClick={() => setEvidence(true)}><Icon name="info" size={17} /></button></header><div className="distribution-legend"><span><i className="legend-line reference" />Reference</span><span><i className="legend-line" />Current</span></div><ComparisonChart comparison={c} allowPartial /></section>
      <section className="research-card context-card"><header className="card-heading"><div><h2>Market context</h2><p>From the same two readings</p></div></header>
        {[
          { label: 'BTC spot', unit: 'USD', before: c.reference.context?.spot_usd, current: c.current.context?.spot_usd, delta: c.context_changes.spot_percent, suffix: '%', price: true },
          { label: 'ATM implied volatility', unit: '% annualized', before: c.reference.context?.atm_iv == null ? null : c.reference.context.atm_iv * 100, current: c.current.context?.atm_iv == null ? null : c.current.context.atm_iv * 100, delta: c.context_changes.atm_iv_vp, suffix: 'vol pts' },
          { label: '25Δ put − call IV', unit: 'vol points', before: c.reference.context?.put_minus_call_iv_vp, current: c.current.context?.put_minus_call_iv_vp, delta: c.context_changes.put_minus_call_iv_vp, suffix: 'vol pts' },
        ].filter(row => c.request.source !== 'polymarket' || row.price).map(row => <div className="context-reading" key={row.label}><div><span>{row.label}</span><small>{row.unit}</small></div><strong>{figure(row.current)}<span className={row.price && row.delta != null ? row.delta >= 0 ? 'market-up' : 'market-down' : ''}>{signed(row.delta)} {row.delta == null ? '' : row.suffix}</span></strong><p>Reference {figure(row.before)}</p></div>)}
      </section>
    </div>
    <section className="research-card note-card"><div className="note-icon"><Icon name="file" size={23} /></div><div className="note-copy"><h2>{finding ? 'Saved research finding' : 'Research note preview'}</h2><p>{c.note}</p><small>{finding ? `Saved ${utc(finding.created_at)} · ${finding.id}` : 'Save to freeze both readings and export the evidence.'}</small></div><div className="note-actions">{finding && <details className="export-menu"><summary className="primary-button"><Icon name="download" size={17} />Export finding</summary><div>{(['markdown', 'csv', 'json'] as const).map(format => <button disabled={!!exporting} key={format} onClick={() => void download(format)}>{exporting === format ? 'Exporting…' : format === 'markdown' ? 'Research note (.md)' : format === 'csv' ? 'Spreadsheet (.csv)' : 'Full evidence (.json)'}</button>)}</div></details>}<button className="text-button" onClick={() => setEvidence(true)}>Inspect evidence<Icon name="chevron" size={15} /></button></div></section>
    {error && <div className="feedback" role="alert">{error}</div>}
    {evidence && <Evidence comparison={c} onClose={() => setEvidence(false)} />}
    <details className="research-card"><summary>Underlying market inputs · reference and current</summary>
      <h3>Reference inputs</h3><MarketInputs inputs={c.reference.evidence?.inputs} prediction={c.request.source === 'polymarket'} />
      <h3>Current inputs</h3><MarketInputs inputs={c.current.evidence?.inputs} prediction={c.request.source === 'polymarket'} />
    </details>
  </div>;
}

function FindingLibrary({ onConnect }: { onConnect?: () => void }) {
  const [rows, setRows] = useState<{ id: string; created_at: string }[]>([]), [next, setNext] = useState<number | null>(null);
  const [offset, setOffset] = useState(0), [revision, setRevision] = useState(0), [loading, setLoading] = useState(false);
  const [error, setError] = useState(''), [id, setId] = useState(''), [finding, setFinding] = useState<ResearchFinding>();
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError('');
    api<{ findings: typeof rows; next_offset: number | null }>(`${root}/findings?limit=20&offset=${offset}`, { signal: controller.signal })
      .then(page => { if (!controller.signal.aborted) { setRows(page.findings); setNext(page.next_offset); } })
      .catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [offset, revision]);
  useEffect(() => {
    setFinding(undefined); if (!id) return;
    const controller = new AbortController(); setError('');
    api<ResearchFinding>(`${root}/findings/${encodeURIComponent(id)}`, { signal: controller.signal }).then(value => { if (!controller.signal.aborted) setFinding(value); })
      .catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); });
    return () => controller.abort();
  }, [id, revision]);
  return <div className="findings-library">
    <div className="section-toolbar"><div className="overview-heading"><h2>Saved evidence</h2><span>Private workspace</span></div><button className="icon-button" aria-label="Refresh findings" onClick={() => setRevision(n => n + 1)}><Icon name="refresh" /></button></div>
    {error && <div className="feedback" role="alert"><Icon name="info" /><span>{error}</span>{onConnect && <button onClick={onConnect}>Connection settings</button>}</div>}
    <section className="research-card"><header className="card-heading"><div><h2>Evidence library</h2><p>Frozen readings, original inputs and publication-ready exports.</p></div><Icon name="file" /></header>
      {loading ? <div className="table-empty" role="status">Loading saved findings…</div> : !rows.length && !error ? <div className="comparison-empty"><div className="empty-orbits" aria-hidden="true"><span /><span /><Icon name="file" size={34} /></div><h3>Your research starts here</h3><p>Save a comparison to keep its original readings and evidence in this library.</p></div> : <div className="finding-list">{rows.map(row => <button key={row.id} aria-pressed={id === row.id} onClick={() => setId(row.id)}><span className="file-icon"><Icon name="file" /></span><div><strong>Research finding · {date(row.created_at)}</strong><small>{row.id}</small></div><time>{new Date(row.created_at).toISOString().slice(11, 16)} UTC</time><Icon name="chevron" size={17} /></button>)}</div>}
      {(offset > 0 || next != null) && <div className="pagination"><button className="secondary-button" disabled={loading || offset === 0} onClick={() => setOffset(Math.max(0, offset - 20))}>Previous</button><button className="secondary-button" disabled={loading || next == null} onClick={() => setOffset(next!)}>Next</button></div>}
    </section>
    {id && !finding && !error && <div className="feedback" role="status">Opening original evidence…</div>}
    {finding && <div className="opened-finding"><div className="section-toolbar"><div className="comparison-identity"><div><strong>BTC {finding.comparison.request.operator === 'lte' ? 'at or below' : 'above'} ${figure(finding.comparison.request.threshold, 2)}</strong><span>Settles {utc(finding.comparison.request.expires_at)}</span></div></div><span className="subtle-badge"><Icon name="check" size={12} /> Evidence frozen</span></div><FindingResult key={finding.id} finding={finding} comparison={finding.comparison} /></div>}
  </div>;
}
