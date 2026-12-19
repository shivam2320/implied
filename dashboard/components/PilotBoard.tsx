'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage, flagLabel, percent, utc, type DistributionRecord } from '@/lib/intelligence';
import { downloadFile, monitorsCsv, type MonitorPage } from '@/lib/pilot';
import styles from './IntelligenceWorkspace.module.css';

export function PilotMonitorForm({ record }: { record: DistributionRecord }) {
  const [price, setPrice] = useState(String(Math.round(record.spot))), [operator, setOperator] = useState<'gt' | 'lte'>('gt');
  const [change, setChange] = useState('2'), [busy, setBusy] = useState(false), [message, setMessage] = useState('');
  return <details className={styles.secondary}><summary>Monitor a probability change</summary>
    <p>Flag a change from this observation in either direction. The settlement stays fixed.</p>
    <form onSubmit={async (e) => { e.preventDefault(); setBusy(true); setMessage('');
      try { await api('/pilot/monitors', { method: 'POST', body: { distribution_id: record.id, threshold: Number(price), operator, change_pp: Number(change) } }); setMessage('Monitor saved. See your monitoring board above.'); window.dispatchEvent(new Event('implied:monitors-changed')); }
      catch (error) { setMessage(errorMessage(error)); } finally { setBusy(false); }
    }}><label>BTC finishes<select value={operator} onChange={(e) => setOperator(e.target.value as 'gt' | 'lte')}><option value="gt">Above</option><option value="lte">At or below</option></select></label>
      <label>Monitor price (USD)<input type="number" min="0.01" step="any" required value={price} onChange={(e) => setPrice(e.target.value)} /></label>
      <label>Alert change (percentage points)<input type="number" min="0.01" max="100" step="0.01" required value={change} onChange={(e) => setChange(e.target.value)} /></label>
      <button disabled={busy}>{busy ? 'Saving…' : 'Add monitor'}</button></form><p role="status">{message}</p>
  </details>;
}

export default function PilotBoard({ refreshTick }: { refreshTick: number }) {
  const [page, setPage] = useState<MonitorPage>(), [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const load = useCallback(async () => {
    setBusy(true);
    try { setPage(await api<MonitorPage>('/pilot/monitors')); setError(''); }
    catch (e) { setPage(undefined); setError(errorMessage(e)); } finally { setBusy(false); }
  }, []);
  useEffect(() => {
    void load();
    const handler = () => void load();
    const timer = setInterval(() => { if (!document.hidden) void load(); }, 60_000);
    window.addEventListener('implied:monitors-changed', handler);
    return () => { clearInterval(timer); window.removeEventListener('implied:monitors-changed', handler); };
  }, [load, refreshTick]);
  const mutate = async (id: string, action: 'reset' | 'remove') => {
    setBusy(true);
    try { await api(`/pilot/monitors/${id}${action === 'reset' ? '/reset' : ''}`, { method: action === 'reset' ? 'POST' : 'DELETE' }); await load(); }
    catch (e) { setError(errorMessage(e)); } finally { setBusy(false); }
  };
  return <details className={styles.monitorDisclosure}><summary>Saved monitors{page ? ` · ${page.monitors.length} saved${page.monitors.some((m) => m.status === 'triggered') ? ` · ${page.monitors.filter((m) => m.status === 'triggered').length} changes flagged` : ''}` : ''}</summary><section className={`${styles.changes} ${styles.pilotBoard}`} aria-labelledby="pilot-board-title">
    <div className={styles.sectionTitle}><h2 id="pilot-board-title">Your monitoring board</h2><button disabled={busy} onClick={() => void load()}>{busy ? 'Checking…' : 'Check monitors'}</button></div>
    <p className={styles.muted}>Saved to your access key. Checked every minute while this page is visible, or on refresh. No background or email alerts.</p>
    {error && <p role="alert">{error}</p>}
    {page && <><p role="status">{page.monitors.filter((m) => m.status === 'triggered').length} changes flagged · checked {utc(page.checked_at)}</p>
      {!page.monitors.length && <p>Choose a source and settlement below, then “Monitor a probability change”.</p>}
      {!!page.monitors.length && <><div className={styles.tableScroll}><table><caption className={styles.srOnly}>Saved BTC questions and change alerts</caption><thead><tr><th>Question / exact settlement</th><th>Status</th><th>Reference → latest</th><th>Change</th><th>Actions</th></tr></thead><tbody>{page.monitors.map((m) => <tr key={m.id}>
        <th scope="row">BTC {m.operator === 'gt' ? 'above' : 'at or below'} ${m.threshold.toLocaleString()}<small>{m.source} · {utc(m.expires_at)}</small></th>
        <td><strong className={m.status === 'triggered' ? styles.warning : undefined}>{m.status}</strong><small>Flag at ±{m.alert_change_pp} pp</small></td>
        <td>{m.probability == null ? 'No usable current observation' : `${percent(m.baseline_probability!)} → ${percent(m.probability)}`}<small>{m.observed_at ? utc(m.observed_at) : 'Current data withheld'}</small></td>
        <td>{m.change_pp == null ? '—' : `${m.change_pp > 0 ? '+' : ''}${m.change_pp.toFixed(2)} pp`}</td>
        <td><button disabled={busy || m.probability == null} onClick={() => void mutate(m.id, 'reset')}>Use latest as reference</button><button disabled={busy} onClick={() => void mutate(m.id, 'remove')} aria-label={`Remove monitor ${m.source} ${m.threshold}`}>Remove</button><details><summary>Evidence</summary><p>Reference: {utc(m.baseline_observed_at || null)} · {m.baseline_id}</p><p>Model: {m.model_version} · {m.settlement_reference}</p><p>{m.flags?.map(flagLabel).join(' · ')}</p><p>Use latest as reference acknowledges the current change and begins a new comparison. Export first to retain the old reference in your research.</p></details></td>
      </tr>)}</tbody></table></div><div className={styles.sectionTitle}><button onClick={() => downloadFile('implied-monitoring.csv', monitorsCsv(page.monitors), 'text/csv;charset=utf-8')}>Export monitoring CSV</button><button onClick={() => downloadFile('implied-monitoring.json', JSON.stringify(page, null, 2), 'application/json')}>Export monitoring JSON</button></div></>}
    </>}
    <details className={styles.secondary}><summary>Pilot quick start</summary><ol><li>Connect your dedicated key in “API connection” below.</li><li>Choose a source, expiry and fixed threshold you already monitor in your research.</li><li>Add a monitor with a meaningful change in percentage points, for example 2 pp.</li><li>Return before your research meeting, inspect flagged changes and export the evidence.</li></ol><p>Options probabilities reflect market pricing and risk premia. A flagged change is a research prompt, not a trading recommendation or a calibrated real-world forecast.</p></details>
  </section></details>;
}
