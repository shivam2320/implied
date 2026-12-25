'use client';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage, flagLabel, measureLabel, path, percent, seriesKey, sourceNames, utc } from '@/lib/intelligence';
import type { ComparisonResult, DistributionRecord, HistoryPage, ProbabilityResult, Series, SeriesPage, Source, Status } from '@/lib/intelligence';
import styles from './IntelligenceWorkspace.module.css';
import ProbabilityChanges from './ProbabilityChanges';
import OptionsBrief from './OptionsBrief';
import PilotBoard, { PilotMonitorForm } from './PilotBoard';
import DistributionCurve, { type DistributionQuestion } from './DistributionCurve';
import SnapshotPriceChart from './SnapshotPriceChart';
import ResearchDesk from './ResearchDesk';
import theme from './ResearchTheme.module.css';
import { componentsOf, evaluateQuestion, fitChanges, historyBlocker, historyOverlay, qualityChanges, questionLabel, quoteChanges, summaryOf } from '@/lib/distributionHistory';

function useResource<T>(url: string | null, revision = 0) {
  const [state, setState] = useState<{ url: string | null; revision: number; data?: T; error?: unknown }>({ url: null, revision: -1 });
  useEffect(() => {
    if (!url) return;
    const controller = new AbortController();
    api<T>(url, { signal: controller.signal }).then((data) => {
      if (!controller.signal.aborted) setState({ url, revision, data });
    }).catch((error: unknown) => { if (!controller.signal.aborted) setState({ url, revision, error }); });
    return () => controller.abort();
  }, [url, revision]);
  const current: { data?: T; error?: unknown } = state.url === url && state.revision === revision ? state : {};
  return { ...current, loading: !!url && !('data' in current) && !('error' in current) };
}
const dateLabel = (value: string) => new Date(value).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';

function ErrorNotice({ error, retry }: { error: unknown; retry: () => void }) {
  return <div className={styles.notice} role="alert"><span>{errorMessage(error)}</span><button onClick={retry}>Retry</button></div>;
}
function Flags({ flags }: { flags: string[] }) {
  return <ul className={styles.flags}>{[...new Set(flags)].map((flag) => <li key={flag}>{flagLabel(flag)}</li>)}</ul>;
}
function Download({ value, name }: { value: unknown; name: string }) {
  return <button onClick={() => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
    const a = document.createElement('a'); a.href = url; a.download = `${name}.json`; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }}>Export JSON</button>;
}

export default function IntelligenceWorkspace({ refreshTick = 0 }: { refreshTick?: number }) {
  const [revision, setRevision] = useState(0);
  const status = useResource<Status>('/intelligence/BTC/status', revision + refreshTick);
  const [source, setSource] = useState<Source>('deribit');
  const [view, setView] = useState<'research' | 'brief' | 'explorer'>('research');
  const [focus, setFocus] = useState<{ expiry: string; model: string }>();
  const [cutoff, setCutoff] = useState('');
  const [draft, setDraft] = useState('');
  const [historical, setHistorical] = useState(false);
  const [timeError, setTimeError] = useState('');
  const [latestBusy, setLatestBusy] = useState(false);
  const [keyDraft, setKeyDraft] = useState('');
  const [keyRevision, setKeyRevision] = useState(0);
  const at = cutoff || status.data?.checked_at || '';
  // Freeze the first server timestamp. A health refresh must not rewrite historical results.
  useEffect(() => { if (status.data && !cutoff) setCutoff(status.data.checked_at); }, [status.data, cutoff]);
  const latest = async () => {
    setLatestBusy(true); setTimeError('');
    try { const fresh = await api<Status>('/intelligence/BTC/status'); setCutoff(fresh.checked_at); setDraft(''); setHistorical(false); setRevision((n) => n + 1); }
    catch (error) { setTimeError(errorMessage(error)); }
    finally { setLatestBusy(false); }
  };
  return <div className={`${styles.workspace} ${theme.theme}`}>
    <header className={styles.heading}><div><h1>BTC research workspace</h1><p>Compare risk pricing. Inspect the evidence. Prepare your next note.</p></div><button disabled={latestBusy} onClick={() => void latest()}>{latestBusy ? 'Updating…' : 'Update market data'}</button></header>
    <div className={styles.viewTabs} aria-label="Research view"><button aria-pressed={view === 'research'} onClick={() => setView('research')}>Research comparisons</button><button aria-pressed={view === 'brief'} onClick={() => { setView('brief'); if (source === 'polymarket') setSource('deribit'); }}>Volatility context</button><button aria-pressed={view === 'explorer'} onClick={() => setView('explorer')}>Probability explorer</button></div>
    {view === 'research' && <ResearchDesk key={`${keyRevision}:${at}`} at={at} />}
    {view !== 'research' && <PilotBoard key={keyRevision} refreshTick={refreshTick} />}
    {view !== 'research' && <div className={styles.marketTabs} aria-label="Market source">{(['deribit', 'derive', 'paradex', 'delta-india', ...(view === 'explorer' ? ['polymarket'] : [])] as Source[]).map((id) => <button key={id} aria-pressed={source === id} onClick={() => { setSource(id); setFocus(undefined); }}>{id === 'polymarket' ? 'Prediction markets' : `${sourceNames[id]} options`}</button>)}<select aria-label="Other market sources" value={source === 'delta-global' ? source : ''} onChange={(e) => setSource(e.target.value as Source)}><option value="" disabled>Other sources</option><option value="delta-global">Delta Global options</option></select></div>}
    {status.error != null && <ErrorNotice error={status.error} retry={() => setRevision((n) => n + 1)} />}
    {timeError && <p role="alert" className={styles.warning}>{timeError}</p>}
    {historical && <p className={styles.warning}>Historical view · data recorded by {dateLabel(at)}. Use “Update market data” to return to the latest view.</p>}
    {view !== 'research' && (at ? view === 'brief' && source !== 'polymarket' ? <OptionsBrief key={`${source}:${keyRevision}`} source={source} at={at} onInspect={(expiry, model) => { setFocus({ expiry, model }); setView('explorer'); }} /> : <SeriesExplorer key={`${source}:${at}:${keyRevision}:${focus?.expiry}`} source={source} at={at} focus={focus} /> : <p role="status">Loading market observations…</p>)}
    <details className={styles.secondary}><summary>Look back at an earlier time</summary>
      <form onSubmit={(e) => { e.preventDefault(); const date = new Date(draft); if (!draft || !Number.isFinite(date.getTime()) || date.getTime() > Date.now()) { setTimeError('Choose a valid time in the past.'); return; } setCutoff(date.toISOString()); setHistorical(true); setTimeError(''); }}>
        <label>Available as of <span>(your local time)</span><input type="datetime-local" step="1" value={draft} onChange={(e) => setDraft(e.target.value)} required /></label>
        <button type="submit" disabled={latestBusy}>Apply cutoff</button><button type="button" disabled={latestBusy} onClick={() => void latest()}>{latestBusy ? 'Loading…' : 'Use latest available'}</button>
      </form>
      {at && <p>Fixed cutoff: <strong className={styles.mono}>{utc(at)}</strong></p>}
      <p className={styles.muted}>Only observations recorded by this time are included. Legacy rows with unknown recording times are excluded.</p>
      {timeError && <p role="alert" className={styles.warning}>{timeError}</p>}
    </details>
    <details className={styles.secondary}><summary>Source availability</summary>
      <div className={styles.sectionTitle}><h2 id="sources-title">Source health</h2><button onClick={() => setRevision((n) => n + 1)}>Refresh health</button></div>
      <p className={styles.muted}>Current feed state{status.data ? ` · checked ${utc(status.data.checked_at)}` : ''}. Latest unexpired snapshot per source; individual expiries may differ. Historical flags use your cutoff.</p>
      {status.loading && <p role="status">Checking sources…</p>}
      {status.error != null && <ErrorNotice error={status.error} retry={() => setRevision((n) => n + 1)} />}
      {status.data && <div className={styles.sources}>{status.data.sources.map((s) => <button key={s.source} className={styles.source} aria-pressed={source === s.source} onClick={() => { setSource(s.source); if (s.source === 'polymarket') setView('explorer'); }}>
        <span><strong>{sourceNames[s.source]}</strong><span className={s.status === 'available' ? styles.good : styles.warning}>{s.status}</span></span>
        <small>{s.observed_at ? `Observed ${utc(s.observed_at)}` : 'No recorded observation'}</small>
        {s.flags.filter((f) => !['model_dependent_tails', 'probability_uncertainty_unavailable'].includes(f)).map((f) => <small key={f}>{flagLabel(f)}</small>)}
      </button>)}</div>}
    </details>
    <details className={styles.credentials}><summary>API connection</summary><form onSubmit={(e) => { e.preventDefault(); localStorage.setItem('imp_key', keyDraft.trim()); setKeyDraft(''); setRevision((n) => n + 1); setKeyRevision((n) => n + 1); }}><label>API key<input type="password" autoComplete="off" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} placeholder="Enter your API key" required /></label><button type="submit">Save key and reconnect</button></form><p className={styles.muted}>Saved only in this browser, using the dashboard’s existing key storage.</p></details>
  </div>;
}

function SeriesExplorer({ source, at, focus }: { source: Source; at: string; focus?: { expiry: string; model: string } }) {
  const [offset, setOffset] = useState(0), [revision, setRevision] = useState(0);
  const page = useResource<SeriesPage>(path('series', { source, as_of: at, offset: String(offset) }), revision);
  const [rows, setRows] = useState<Series[]>([]), [selection, setSelection] = useState(focus?.expiry ?? '');
  useEffect(() => { if (page.data) setRows((old) => [...new Map([...old, ...page.data!.series].map((s) => [seriesKey(s), s])).values()]); }, [page.data]);
  const dates = [...new Set(rows.map((r) => r.expires_at))].sort();
  const chosenDate = selection || dates.find((d) => d > at) || dates[dates.length - 1];
  const versions = rows.filter((r) => r.expires_at === chosenDate).sort((a, b) => b.latest_observed_at.localeCompare(a.latest_observed_at));
  const [model, setModel] = useState(focus?.model ?? '');
  const selected = versions.find((r) => r.model_version === model) || versions[0];
  return <section>
    <div className={styles.expiryBar}><label>Settlement date<select value={chosenDate || ''} onChange={(e) => { setSelection(e.target.value); setModel(''); }} disabled={!rows.length}>
      {!rows.length && <option value="">No dates available</option>}{dates.map((date) => <option key={date} value={date}>{dateLabel(date)}</option>)}
    </select></label><p>Where BTC finishes at settlement, not whether it touches a price.</p>{page.data?.next_offset != null && <button onClick={() => setOffset(page.data!.next_offset!)}>More dates</button>}</div>
    {page.loading && <p role="status">Loading exact series…</p>}
    {page.error != null && <ErrorNotice error={page.error} retry={() => setRevision((n) => n + 1)} />}
    {page.data && !rows.length && <p className={styles.empty}>No snapshots were recorded for this source by the chosen cutoff. Try a later time or another source.</p>}
    {selected && <HistoryExplorer key={seriesKey(selected)} source={source} at={at} series={selected} />}
    {versions.length > 1 && <details className={styles.secondary}><summary>Choose a model version</summary><label>Stored model<select value={selected?.model_version || ''} onChange={(e) => setModel(e.target.value)}>{versions.map((v) => <option key={v.model_version}>{v.model_version}</option>)}</select></label></details>}
  </section>;
}

function HistoryExplorer({ source, at, series }: { source: Source; at: string; series: Series }) {
  const [cursor, setCursor] = useState(''), [revision, setRevision] = useState(0);
  const query = { source, as_of: at, expires_at: series.expires_at, model_version: series.model_version, limit: '20', ...(cursor ? { cursor } : {}) };
  const page = useResource<HistoryPage>(path('distributions', query), revision);
  const [rows, setRows] = useState<DistributionRecord[]>([]), [selectedId, setSelectedId] = useState('');
  useEffect(() => { if (page.data) setRows((old) => [...new Map([...old, ...page.data!.distributions].map((r) => [r.id, r])).values()]); }, [page.data]);
  const record = rows.find((r) => r.id === selectedId) || rows[0];
  return <>
    {page.loading && <p role="status">Loading stored observations…</p>}
    {page.error != null && <ErrorNotice error={page.error} retry={() => setRevision((n) => n + 1)} />}
    {record && <Inspector key={record.id} record={record} at={at} observations={rows} />}
    <details className={styles.secondary}><summary>Earlier observations <span>{series.snapshots} saved</span></summary>
    <div className={styles.sectionTitle}><h2>Observation history</h2><span className={styles.muted}>{rows.length} loaded · {series.snapshots} recorded by cutoff</span></div>
    <div className={styles.tableScroll}><table><caption className={styles.srOnly}>Choose an immutable distribution snapshot</caption><thead><tr><th>Observed (UTC)</th><th>Recorded (UTC)</th><th>Quality at cutoff</th><th>Snapshot</th></tr></thead><tbody>{rows.map((r) => <tr key={r.id} aria-selected={record?.id === r.id}><td>{utc(r.observed_at)}</td><td>{utc(r.recorded_at)}</td><td>{!r.quality.usable ? 'Unusable' : r.quality.flags.includes('stale') ? 'Stale' : 'Usable'}{r.quality.flags.includes('expired') ? ' · expired' : ''}</td><td><button aria-pressed={record?.id === r.id} onClick={() => setSelectedId(r.id)}>{record?.id === r.id ? 'Selected' : 'Inspect'}</button></td></tr>)}</tbody></table></div>
    {page.data?.next_cursor && <button className={styles.more} onClick={() => setCursor(page.data!.next_cursor!)}>Load older observations</button>}
    {page.data && !rows.length && <p className={styles.empty}>No eligible observations at this cutoff.</p>}
    </details>
  </>;
}

function Inspector({ record, at, observations }: { record: DistributionRecord; at: string; observations: DistributionRecord[] }) {
  const usable = record.quality.usable && record.event_type === 'terminal';
  const [baseline, setBaseline] = useState('previous');
  const [showComparison, setShowComparison] = useState(false);
  const [question, setQuestion] = useState<DistributionQuestion>({ kind: 'above', threshold: record.spot, lower: null, upper: null, valid: true });
  const onQuestion = useCallback((q: DistributionQuestion) => setQuestion(q), []);
  const candidates = observations.filter((r) => r.observed_at < record.observed_at);
  const hours = baseline === '1h' ? 1 : baseline === '24h' ? 24 : 0;
  const target = hours ? new Date(Date.parse(record.observed_at) - hours * 3600000).toISOString() : '';
  const [retry, setRetry] = useState(0);
  const older = useResource<HistoryPage>(target ? path('distributions', { source: record.source, expires_at: record.expires_at!, model_version: record.model_version, as_of: target, limit: '1' }) : null, retry);
  const chosen = target ? older.data?.distributions[0] : baseline === 'previous' ? candidates[0] : candidates.find((r) => r.id === baseline);
  const earlierAt = target || (chosen ? new Date(Math.max(Date.parse(chosen.recorded_at!), Date.parse(chosen.observed_at))).toISOString() : at);
  // Re-read the reference at its own cutoff so historical freshness isn't judged today.
  const earlierRead = useResource<DistributionRecord>(chosen ? path(`distributions/${encodeURIComponent(chosen.id)}`, { as_of: earlierAt }) : null, retry);
  const earlier = earlierRead.data;
  const blocked = earlier ? historyBlocker(record, earlier) : null;
  const summary = useMemo(() => summaryOf(record), [record]);
  const previousSummary = useMemo(() => earlier && !blocked ? summaryOf(earlier) : null, [earlier, blocked]);
  const density = useMemo(() => ({ components: componentsOf(record), median: summary.median, spot: record.spot,
    strikeCount: Array.isArray(record.inputs) ? new Set(record.inputs.map((q: { strike?: number }) => q.strike)).size : 0 }), [record, summary]);
  const overlays = useMemo(() => earlier && !blocked ? [historyOverlay(earlier)] : [], [earlier, blocked]);
  const quotes = useMemo(() => earlier && !blocked ? quoteChanges(record, earlier) : null, [record, earlier, blocked]);
  const flags = earlier ? qualityChanges(record, earlier) : null;
  const important = record.quality.flags.filter((f) => ['stale', 'expired', 'future_quote', 'unusable_fit', 'quote_freshness_unverified'].includes(f));
  const threshold = question.threshold == null ? '' : String(question.threshold);
  const operator = question.kind === 'above' ? 'gt' : 'lte';
  return <section className={styles.inspector}>
    {usable ? <>
      <div className={styles.replayControls}><label>Compare with<select value={baseline} onChange={(e) => setBaseline(e.target.value)}><option value="previous">Previous saved observation</option><option value="1h">1 hour earlier</option><option value="24h">24 hours earlier</option>{candidates.map((r) => <option key={r.id} value={r.id}>{utc(r.observed_at)}</option>)}</select></label><div className={styles.replayIdentity}><span>Selected: <b>{utc(record.observed_at)}</b></span><span>Reference: <b>{earlier ? utc(earlier.observed_at) : 'Not available'}</b></span></div></div>
      {older.loading || earlierRead.loading ? <p role="status">Loading the historical reference…</p> : null}
      {(older.error || earlierRead.error) != null && <ErrorNotice error={older.error || earlierRead.error} retry={() => setRetry((n) => n + 1)} />}
      {!older.loading && !earlierRead.loading && !chosen && <p className={styles.warning}>{target ? 'No snapshot was recorded by this lookback cutoff. Try a shorter interval.' : 'No earlier observation is loaded. Load older observations below to extend the reference choices.'} The selected distribution is still available.</p>}
      {blocked && <p className={styles.warning}>Historical comparison unavailable: {blocked}</p>}
      {important.length > 0 && <Flags flags={important} />}
      <div className={styles.chartLegend}><span>Solid: selected observation</span>{earlier && !blocked && <span>Dashed gold: {utc(earlier.observed_at)}</span>}</div>
      <div className={styles.fullChart}><DistributionCurve v2={null} density={density} densityLabel={`${sourceNames[record.source as Source]} · ${measureLabel(record.measure)}`} overlays={overlays} expiryChoices={[{ id: record.id, expiresAt: record.expires_at!, label: dateLabel(record.expires_at!) }]} selectedExpiry={record.id} onQuestionChange={onQuestion} editorial showDiagnostics={false} /></div>
      {record.source === 'deribit' && <SnapshotPriceChart record={record} at={at}/>}
      <p className={styles.muted}>Market-implied probabilities, not forecasts. Tails depend on the model; confidence intervals are unavailable.</p>
      {earlier && !blocked && <>
        <HistoricalProbability current={record} earlier={earlier} at={at} earlierAt={earlierAt} question={question} />
        {previousSummary && <div className={styles.changeMetrics}><div><span>Median price</span><strong>${Math.round(previousSummary.median).toLocaleString()} → ${Math.round(summary.median).toLocaleString()}</strong><small>{summary.median - previousSummary.median >= 0 ? '+' : '−'}${Math.abs(Math.round(summary.median - previousSummary.median)).toLocaleString()}</small></div><div><span>Central 90% range</span><strong>${Math.round(previousSummary.p05).toLocaleString()}–${Math.round(previousSummary.p95).toLocaleString()}</strong><small>Now ${Math.round(summary.p05).toLocaleString()}–${Math.round(summary.p95).toLocaleString()}</small></div><div><span>Spot at observation</span><strong>${Math.round(earlier.spot).toLocaleString()} → ${Math.round(record.spot).toLocaleString()}</strong><small>Same settlement; less time remaining</small></div></div>}
        <details id="change-evidence" className={styles.secondary}><summary>What changed in the inputs?</summary><p>Observed changes alongside the distribution shift. This is not a causal attribution; time to settlement, spot, quotes and fit composition can all change.</p>
          {quotes && <><p>{quotes.matched} matched quotes · {quotes.added} added · {quotes.removed} removed. {quotes.changes.length} matched quotes changed.</p><div className={styles.tableScroll}><table><thead><tr><th>Instrument</th><th>Earlier mid</th><th>Selected mid</th><th>Change</th><th>Spread before → after</th></tr></thead><tbody>{quotes.changes.slice(0, 30).map((q) => <tr key={q.label}><td>{q.label}</td><td>{q.before.toFixed(4)}</td><td>{q.now.toFixed(4)}</td><td>{q.change >= 0 ? '+' : ''}{q.change.toFixed(4)}</td><td>{q.oldSpread?.toFixed(4) ?? 'Unknown'} → {q.newSpread?.toFixed(4) ?? 'Unknown'}</td></tr>)}</tbody></table></div><p className={styles.muted}>Largest 30 absolute midpoint changes. Saved inputs may include quotes rejected by the fitter; fit counts below describe accepted observations. {record.measure === 'risk_neutral' ? 'Option premiums and spreads are in normalized USD.' : 'Prediction-market quote values are probabilities.'} Full saved inputs are available in the export.</p></>}
          <h3>Fit diagnostics</h3><div className={styles.tableScroll}><table><thead><tr><th>Metric</th><th>Earlier</th><th>Selected</th></tr></thead><tbody>{fitChanges(record, earlier).map((m) => <tr key={m.label}><td>{m.label}</td><td>{m.before.toLocaleString(undefined, { maximumFractionDigits: 5 })}</td><td>{m.now.toLocaleString(undefined, { maximumFractionDigits: 5 })}</td></tr>)}</tbody></table></div>
          {flags && <><h3>Quality flag changes</h3>{!flags.added.length && !flags.cleared.length ? <p>No quality flags changed.</p> : <><p>Added</p><Flags flags={flags.added} /><p>Cleared</p><Flags flags={flags.cleared} /></>}<p className={styles.muted}>Each observation’s quality is evaluated at its own displayed cutoff.</p></>}
          <Download value={{ current_cutoff: at, reference_cutoff: earlierAt, current: record, reference: earlier, quote_changes: quotes, quality_changes: flags }} name={`implied-replay-${record.id}`} />
        </details>
      </>}
      <PilotMonitorForm key={record.id} record={record} />
      <details className={styles.secondary}><summary>Largest probability moves &amp; saved questions</summary><ProbabilityChanges current={record} earlier={earlier && !blocked ? earlier : undefined} observations={observations} /></details>
      <details className={styles.secondary} onToggle={(e) => setShowComparison(e.currentTarget.open)}><summary>Compare with another market</summary>{showComparison && (question.kind === 'above' || question.kind === 'below' ? <Comparison record={record} at={at} threshold={threshold} operator={operator} valid={question.valid} /> : <p>Select “Finish above” or “Finish below” in the chart to compare a threshold across markets.</p>)}</details>
    </> : <div className={styles.empty}><h2>No reliable terminal probability for this date</h2><p>{record.event_type !== 'terminal' ? 'This fit includes markets about touching a price before expiry. Those do not answer where BTC finishes at settlement.' : 'This observation does not meet the fit-quality requirements.'}</p><p>Choose another settlement date or switch to an options source above.</p></div>}
    <details className={styles.secondary}><summary>Data quality &amp; methodology</summary>
      <Flags flags={record.quality.flags} /><p>{record.uncertainty.reason}</p><p>Historical comparisons keep source, expiry, model and settlement reference fixed.</p><p>Selected cutoff: {utc(at)}{earlier ? ` · Reference cutoff: ${utc(earlierAt)}` : ''}</p>
      <dl className={styles.metadata}><div><dt>Exact settlement</dt><dd>{utc(record.expires_at)}</dd></div><div><dt>Settlement reference</dt><dd>{record.settlement_reference || 'Unverified — comparison blocked'}</dd></div><div><dt>Observed</dt><dd>{utc(record.observed_at)}</dd></div><div><dt>Recorded</dt><dd>{utc(record.recorded_at)}</dd></div><div><dt>Model version</dt><dd>{record.model_version}</dd></div><div><dt>Snapshot ID</dt><dd>{record.id}</dd></div><div><dt>Available as of</dt><dd>{utc(at)}</dd></div></dl>
      <ul>{record.assumptions.map((a) => <li key={a}>{a}</li>)}</ul><Download value={{ as_of: at, distribution: record }} name={`implied-${record.id}`} />
      <details><summary>Saved inputs and model parameters</summary><pre>{JSON.stringify({ inputs: record.inputs, diagnostics: record.quality.diagnostics, uncertainty: record.uncertainty, distribution: record.distribution }, null, 2)}</pre></details>
    </details>
  </section>;
}

function HistoricalProbability({ current, earlier, at, earlierAt, question }: { current: DistributionRecord; earlier: DistributionRecord; at: string; earlierAt: string; question: DistributionQuestion }) {
  const [retry, setRetry] = useState(0);
  const signature = JSON.stringify([current.id, earlier.id, at, earlierAt, question, retry]);
  type Result = { current: Awaited<ReturnType<typeof evaluateQuestion>>; earlier: Awaited<ReturnType<typeof evaluateQuestion>> };
  const [state, setState] = useState<{ signature: string; result?: Result; error?: unknown }>({ signature: '' });
  useEffect(() => {
    if (!question.valid) return;
    const controller = new AbortController();
    const timer = setTimeout(() => {
      const read = (url: string) => api<ProbabilityResult>(url, { signal: controller.signal });
      Promise.all([evaluateQuestion(current, at, question, read), evaluateQuestion(earlier, earlierAt, question, read)])
        .then(([now, then]) => { if (!controller.signal.aborted) setState({ signature, result: { current: now, earlier: then } }); })
        .catch((error: unknown) => { if (!controller.signal.aborted) setState({ signature, error }); });
    }, 400);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [signature, current, earlier, at, earlierAt, question]);
  const result = state.signature === signature ? state.result : undefined;
  const error = state.signature === signature ? state.error : undefined;
  return <section className={styles.historyResult} aria-live="polite"><h2>How the probability changed</h2><p>{question.valid ? questionLabel(question) : 'Choose a valid price or range in the chart.'}</p>
    {question.valid && !result && !error && <p role="status">Calculating both saved observations…</p>}
    {error != null && <ErrorNotice error={error} retry={() => setRetry((n) => n + 1)} />}
    {result && <><div className={styles.changeMetrics}><div><span>Earlier</span><strong>{percent(result.earlier.probability)}</strong><small>{utc(earlier.observed_at)}</small></div><div><span>Selected</span><strong>{percent(result.current.probability)}</strong><small>{utc(current.observed_at)}</small></div><div><span>Change</span><strong>{result.current.probability >= result.earlier.probability ? '+' : ''}{((result.current.probability - result.earlier.probability) * 100).toFixed(2)} pp</strong><small>Percentage points, at the same fixed prices</small></div></div>
      <Flags flags={[...result.current.flags, ...result.earlier.flags].filter((f) => ['stale', 'expired', 'threshold_extrapolated', 'quote_freshness_unverified'].includes(f))} />
      <Download value={{ current_cutoff: at, reference_cutoff: earlierAt, question, ...result }} name={`implied-probability-change-${current.id}`} /></>}
  </section>;
}

function Comparison({ record, at, threshold, operator, valid }: { record: DistributionRecord; at: string; threshold: string; operator: 'gt' | 'lte'; valid: boolean }) {
  const [candidate, setCandidate] = useState(''), [request, setRequest] = useState<string | null>(null), [revision, setRevision] = useState(0);
  const current = candidate.trim() ? path('comparison', { as_of: at, left: record.id, right: candidate.trim(), threshold, operator }) : null;
  const result = useResource<ComparisonResult>(request, revision);
  const blocked = !record.settlement_reference || record.quality.flags.some((f) => ['stale', 'expired', 'future_quote', 'quote_freshness_unverified'].includes(f));
  return <section className={styles.comparison}><h3>Cross-source comparison</h3><p>Comparison requires the same terminal settlement, exact expiry, fresh usable fits and observations within 60 seconds. A difference is descriptive, not an arbitrage signal.</p>
    <CandidatePicker record={record} at={at} onSelect={setCandidate} />
    <form className={styles.controls} onSubmit={(e) => { e.preventDefault(); if (current && valid && !blocked) { setRequest(current); setRevision((n) => n + 1); } }}><details><summary>Use a snapshot ID instead</summary><label>Comparison snapshot ID<input value={candidate} maxLength={128} onChange={(e) => setCandidate(e.target.value)} placeholder="Paste a snapshot ID" /></label></details><button disabled={blocked || !valid || !candidate.trim() || result.loading} type="submit">Compare probabilities</button></form>
    {blocked && <p className={styles.warning}>Comparison blocked: this snapshot has an unverified settlement, stale inputs or an expired contract.</p>}
    {result.loading && <p role="status">Checking contract compatibility…</p>}
    {request === current && result.error != null && <ErrorNotice error={result.error} retry={() => setRevision((n) => n + 1)} />}
    {request === current && result.data && <div className={styles.result} aria-live="polite"><strong>{(result.data.probability_difference * 100).toFixed(2)} pp</strong><p>{sourceNames[result.data.left.source as Source]} {percent(result.data.left.probability)} − {sourceNames[result.data.right.source as Source]} {percent(result.data.right.probability)}</p><p>{result.data.interpretation}</p><Download value={{ as_of: at, ...result.data }} name="implied-comparison" /></div>}
  </section>;
}

function CandidatePicker({ record, at, onSelect }: { record: DistributionRecord; at: string; onSelect: (id: string) => void }) {
  const [source, setSource] = useState<Source>(record.source === 'deribit' ? 'delta-india' : 'deribit');
  return <><label>Comparison source<select value={source} onChange={(e) => { setSource(e.target.value as Source); onSelect(''); }}>{Object.entries(sourceNames).filter(([s]) => s !== record.source).map(([s, name]) => <option key={s} value={s}>{name}</option>)}</select></label>
    <CandidateSeries key={source} source={source} at={at} expiry={record.expires_at!} onSelect={onSelect} /></>;
}
function CandidateSeries({ source, at, expiry, onSelect }: { source: Source; at: string; expiry: string; onSelect: (id: string) => void }) {
  const [offset, setOffset] = useState(0), [revision, setRevision] = useState(0), [model, setModel] = useState('');
  const page = useResource<SeriesPage>(path('series', { source, as_of: at, expires_at: expiry, offset: String(offset) }), revision);
  const [series, setSeries] = useState<Series[]>([]);
  useEffect(() => { if (page.data) setSeries((old) => [...new Map([...old, ...page.data!.series].map((s) => [seriesKey(s), s])).values()]); }, [page.data]);
  const selected = model || series[0]?.model_version;
  return <>
    {page.loading && <p role="status">Finding identical expiries…</p>}
    {page.error != null && <ErrorNotice error={page.error} retry={() => setRevision((n) => n + 1)} />}
    {page.data && !series.length && <p className={styles.warning}>No recorded contracts from this source have the exact expiry {utc(expiry)} at this cutoff. No comparison is available.</p>}
    {series.length > 0 && <label>Comparison model<select value={selected} onChange={(e) => { setModel(e.target.value); onSelect(''); }}>{series.map((s) => <option key={s.model_version} value={s.model_version}>{s.model_version}</option>)}</select></label>}
    {page.data?.next_offset != null && <button onClick={() => setOffset(page.data!.next_offset!)}>Load more models</button>}
    {selected && <CandidateObservations key={selected} source={source} at={at} expiry={expiry} model={selected} onSelect={onSelect} />}
  </>;
}
function CandidateObservations({ source, at, expiry, model, onSelect }: { source: Source; at: string; expiry: string; model: string; onSelect: (id: string) => void }) {
  const [cursor, setCursor] = useState(''), [revision, setRevision] = useState(0), [selected, setSelected] = useState('');
  const page = useResource<HistoryPage>(path('distributions', { source, as_of: at, expires_at: expiry, model_version: model, limit: '20', ...(cursor ? { cursor } : {}) }), revision);
  const [rows, setRows] = useState<DistributionRecord[]>([]);
  useEffect(() => { if (page.data) setRows((old) => [...new Map([...old, ...page.data!.distributions].map((r) => [r.id, r])).values()]); }, [page.data]);
  return <>
    {page.loading && <p role="status">Loading comparison observations…</p>}
    {page.error != null && <ErrorNotice error={page.error} retry={() => setRevision((n) => n + 1)} />}
    <label>Comparison observation (UTC)<select value={selected} onChange={(e) => { setSelected(e.target.value); onSelect(e.target.value); }}><option value="">Choose an observation</option>{rows.map((r) => <option key={r.id} value={r.id}>{utc(r.observed_at)} · {r.quality.usable ? 'usable' : 'unusable'} · {r.settlement_reference || 'settlement unverified'}</option>)}</select></label>
    {page.data?.next_cursor && <button onClick={() => setCursor(page.data!.next_cursor!)}>Load older candidates</button>}
  </>;
}
