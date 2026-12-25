'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage, utc } from '@/lib/intelligence';
import { downloadFile } from '@/lib/pilot';
import type { optionsBrief } from '../../src/intelligence/brief';
import styles from './IntelligenceWorkspace.module.css';

type Brief = Awaited<ReturnType<typeof optionsBrief>>;
const iv = (n: number | null | undefined) => n == null ? '—' : `${(n * 100).toFixed(2)}%`;
const vp = (n: number | null | undefined) => n == null ? '—' : `${n >= 0 ? '+' : ''}${n.toFixed(2)}`;
const date = (s: string) => new Date(s).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });

function note(b: Brief) {
  return [`# BTC options research brief`, `Source: ${b.source} | Cutoff: ${b.as_of} | Reference: ${b.reference_cutoff}`, ...b.headlines, ...b.tenors.map((t) => `${t.days}-day constant-maturity ATM IV: ${iv(t.atm_iv)}; change ${vp(t.change_vp)} vol points. ${t.reason} ${t.reference.reason}`),
    ['| Settlement UTC | ATM IV | Change (vol pts) | 25Δ put minus call (vol pts) | Skew change (vol pts) |',
    '|---|---:|---:|---:|---:|', ...b.rows.map((r) => `| ${r.expires_at} | ${iv(r.metrics?.atm_iv)} | ${vp(r.changes.atm_change_vp)} | ${vp(r.metrics?.put_premium_vp)} | ${vp(r.changes.put_premium_change_vp)} |`)].join('\n'),
    '## Evidence', ...b.rows.map((r) => `- ${r.expires_at}: current ${r.id} (${r.observed_at}, recorded ${r.recorded_at}); reference ${r.reference?.id ?? 'unavailable'} (${r.reference?.observed_at ?? '—'}); model ${r.model_version}; settlement ${r.settlement_reference}; flags ${r.flags.join(', ')}; limitations ${r.metrics?.reasons.join(' ') ?? 'invalid snapshot'} ${r.reference_note}`),
    `## Method: ${b.method}`, ...b.methodology.map((m) => `- ${m}`)].join('\n\n');
}
function TermChart({ rows }: { rows: Brief['rows'] }) {
  const data = rows.filter((r) => r.metrics?.atm_iv != null);
  if (data.length < 2) return null;
  const origin = Math.min(...data.map((r) => Date.parse(r.observed_at)));
  const xs = data.map((r) => (Date.parse(r.expires_at) - origin) / 86_400_000), ys = data.map((r) => r.metrics!.atm_iv! * 100);
  const xMax = Math.max(...xs), low = Math.floor(Math.min(...ys) - 2), high = Math.ceil(Math.max(...ys) + 2);
  const x = (v: number) => 90 + v / Math.max(xMax, 1) * 650, y = (v: number) => 180 - (v - low) / (high - low) * 150;
  return <figure className={styles.termChart}><figcaption>ATM volatility by expiry <span>Annualized % · observed times in the table</span></figcaption>
    <svg viewBox="0 0 800 225" role="img" aria-label="ATM implied volatility by days to expiry; exact values are in the following table">
      {[low, (low + high) / 2, high].map((v) => <g key={v}><line x1="90" x2="740" y1={y(v)} y2={y(v)} stroke="#30353b"/><text x="78" y={y(v) + 4} textAnchor="end">{v.toFixed(1)}%</text></g>)}
      <polyline points={xs.map((v, i) => `${x(v)},${y(ys[i]!)}`).join(' ')} fill="none" stroke="#a8d8ff" strokeWidth="1.5"/>
      {data.map((r, i) => <circle key={r.id} cx={x(xs[i]!)} cy={y(ys[i]!)} r="3" fill="#a8d8ff"><title>{date(r.expires_at)} UTC: {iv(r.metrics?.atm_iv)}</title></circle>)}
      {[0, xMax / 2, xMax].map((v) => <text key={v} x={x(v)} y="204" textAnchor="middle">{v.toFixed(1)}d</text>)}
    </svg></figure>;
}
export default function OptionsBrief({ source, at, onInspect }: { source: string; at: string; onInspect: (expiry: string, model: string) => void }) {
  const [hours, setHours] = useState(24), [retry, setRetry] = useState(0), [data, setData] = useState<Brief>(), [error, setError] = useState('');
  const [evidence, setEvidence] = useState('');
  useEffect(() => {
    const controller = new AbortController(); setData(undefined); setError(''); setEvidence('');
    api<Brief>(`/intelligence/BTC/brief?${new URLSearchParams({ source, as_of: at, lookback_hours: String(hours) })}`, { signal: controller.signal })
      .then((b) => { if (!controller.signal.aborted) setData(b); }).catch((e) => { if (!controller.signal.aborted) setError(errorMessage(e)); });
    return () => controller.abort();
  }, [source, at, hours, retry]);
  const selected = data?.rows.find((r) => r.id === evidence);
  return <section className={styles.brief} aria-labelledby="brief-title">
    <div className={styles.sectionTitle}><h2 id="brief-title">Volatility &amp; downside pricing</h2><label>Compare with<select value={hours} onChange={(e) => setHours(Number(e.target.value))}><option value={1}>1 hour earlier</option><option value={24}>24 hours earlier</option></select></label></div>
    
    {error && <div role="alert">{error} <button onClick={() => setRetry((n) => n + 1)}>Retry</button></div>}
    {!data && !error && <p role="status">Building brief from recorded quotes…</p>}
    {data && <>
      <div className={styles.briefCoverage}><span><b>{data.coverage.fresh_atm}/{data.coverage.expiries}</b> usable expiries</span><span><b>{data.coverage.matched_changes}</b> matched comparisons</span><time dateTime={data.as_of}>As of {utc(data.as_of)}</time></div>
      {!data.rows.length ? <p>No recorded options snapshots in the preceding 24 hours. Choose another source or refresh after collection resumes.</p> : <>
        <div className={styles.briefOverview}>
          <div className={styles.briefSummary}>
            <div className={styles.tenorStrip}>{data.tenors.map((t) => <div key={t.days}><span>{t.days}-day ATM IV</span><strong>{iv(t.atm_iv)}</strong><small>{t.change_vp == null ? `${hours}h change unavailable` : `${vp(t.change_vp)} vp over ${hours}h`}</small>{t.reason && <small>{t.reason}</small>}</div>)}</div>
            <ul className={styles.briefHeadlines}>{data.headlines.map((h) => <li key={h}>{h.replace(/(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}):\d{2}\.\d{3}Z/g, '$1 $2 UTC')}</li>)}</ul>
          </div>
          <TermChart rows={data.rows}/>
        </div>
        <div className={styles.sectionTitle}><h3>Expiry breakdown</h3><span className={styles.muted}>Changes in volatility points</span></div>
        <div className={styles.tableScroll}><table><caption className={styles.srOnly}>Options research brief; changes in volatility points</caption><thead><tr><th>Settlement UTC</th><th>ATM IV</th><th>{hours}h change</th><th>25Δ put premium</th><th>{hours}h change</th><th>Evidence</th></tr></thead><tbody>{data.rows.map((r) => <tr key={r.id} aria-selected={evidence === r.id}>
          <th scope="row">{date(r.expires_at)}<small title={`Observed ${utc(r.observed_at)}`}>{r.metrics?.days_to_expiry.toFixed(2) ?? '—'} days to expiry</small></th>
          <td>{iv(r.metrics?.atm_iv)}</td><td>{vp(r.changes.atm_change_vp)} vp</td><td>{vp(r.metrics?.put_premium_vp)} vp</td><td>{vp(r.changes.put_premium_change_vp)} vp</td>
          <td><button aria-label={`Inspect ${date(r.expires_at)} UTC`} aria-pressed={evidence === r.id} onClick={() => setEvidence(evidence === r.id ? '' : r.id)}>Inspect <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12" fill="none"><path d="M3 9 9 3M3 3h6v6" stroke="currentColor" strokeWidth="1.25"/></svg></button></td>
        </tr>)}</tbody></table></div>
        <p className={styles.muted}>vp = volatility points · — = unavailable, not zero · expiry stays fixed while time remaining changes</p>
        {data.coverage.truncated && <p role="status">Showing the first 24 covered expiries.</p>}
        {selected && <section className={styles.briefEvidence}><div className={styles.sectionTitle}><h3>Evidence · {date(selected.expires_at)} UTC</h3><button onClick={() => onInspect(selected.expires_at, selected.model_version)}>Open probability explorer</button></div>
          <p className={styles.muted}>Observed {utc(selected.observed_at)} UTC</p><p>{selected.metrics?.accepted_quotes ?? 0} retained OTM quotes · {selected.metrics?.rejected_quotes ?? 0} other/rejected inputs</p>
          {selected.metrics?.reasons.map((r) => <p className={styles.warning} key={r}>{r}</p>)}
          <p className={styles.muted}>{selected.reference_note}</p><p className={styles.muted}>Flags: {selected.flags.join(', ') || 'None'}</p>
          <p>25Δ put IV {iv(selected.metrics?.put25_iv)} · call IV {iv(selected.metrics?.call25_iv)} · butterfly {vp(selected.metrics?.butterfly_vp)} vp</p>
          <dl className={styles.metadata}><div><dt>Current snapshot</dt><dd>{selected.id}</dd></div><div><dt>Reference snapshot</dt><dd>{selected.reference?.id ?? 'Unavailable'}</dd></div><div><dt>Reference observed</dt><dd>{utc(selected.reference?.observed_at ?? null)}</dd></div><div><dt>Reference cutoff</dt><dd>{utc(data.reference_cutoff)}</dd></div></dl>
          <div className={styles.tableScroll}><table><thead><tr><th>Instrument</th><th>Strike</th><th>Mid USD</th><th>IV</th><th>|Forward delta|</th></tr></thead><tbody>{selected.metrics?.points.map((p) => <tr key={p.instrument}><td>{p.instrument}</td><td>{p.strike.toLocaleString()}</td><td>{p.mid_usd.toFixed(2)}</td><td>{iv(p.iv)}</td><td>{p.delta_abs.toFixed(3)}</td></tr>)}</tbody></table></div>
        </section>}
        <div className={styles.briefActions}><button onClick={() => downloadFile('implied-options-brief.md', note(data), 'text/markdown')}>Export research note</button><button onClick={() => downloadFile('implied-options-brief.json', JSON.stringify(data, null, 2), 'application/json')}>Export evidence JSON</button></div>
      </>}
      <details><summary>Method &amp; coverage limits</summary><p>ATM measures volatility near the forward price. Positive put premium means higher put IV than call IV at 25 delta.</p><p>{data.method}</p><ul>{data.methodology.map((m) => <li key={m}>{m}</li>)}</ul></details>
    </>}
  </section>;
}
