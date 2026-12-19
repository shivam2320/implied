'use client';
import { useEffect, useMemo, useState } from 'react';
import type { DistributionRecord } from '@/lib/intelligence';
import { flagLabel, percent, utc } from '@/lib/intelligence';
import { historyBlocker } from '@/lib/distributionHistory';
import { probabilityMoves, questionHistory, questionScope, readSavedQuestions, savedProbability, type SavedQuestion } from '@/lib/probabilityChanges';
import styles from './IntelligenceWorkspace.module.css';

const price = (n: number) => `$${n.toLocaleString(undefined, { maximumFractionDigits: 2 })}`;
const delta = (n: number) => `${n > 0 ? '+' : ''}${(n * 100).toFixed(2)} pp`;
const label = (q: SavedQuestion) => `${q.operator === 'gt' ? 'Above' : 'At or below'} ${price(q.threshold)}`;

export default function ProbabilityChanges({ current, earlier, observations }: { current: DistributionRecord; earlier?: DistributionRecord; observations: DistributionRecord[] }) {
  const reference = earlier && !historyBlocker(current, earlier) ? earlier : undefined;
  const moves = useMemo(() => reference ? probabilityMoves(current, reference) : [], [current, reference]);
  return <section className={styles.changes} aria-labelledby="changes-title">
    <h2 id="changes-title">Largest probability moves</h2>
    <p className={styles.muted}>{reference ? `${utc(reference.observed_at)} → ${utc(current.observed_at)} · Same contract and model` : 'Choose an available earlier observation above to compare this contract.'}</p>
    {!!moves.length && <><div className={styles.tableScroll}><table><caption className={styles.srOnly}>Largest changes in probability of finishing above a fixed price</caption><thead><tr><th>Finish above</th><th>Earlier</th><th>Selected</th><th>Change</th></tr></thead><tbody>{moves.slice(0, 5).map((m) => <tr key={m.threshold}><th scope="row">{price(m.threshold)}</th><td>{percent(m.before)}</td><td>{percent(m.now)}</td><td>{delta(m.change)}</td></tr>)}</tbody></table></div><p className={styles.muted}>Top 5 of {moves.length} sampled prices across the earlier central 90% range. Changes are percentage points, not returns.</p></>}
    <details className={styles.secondary}><summary>Quality behind these changes</summary>{[current, ...(reference ? [reference] : [])].map((r) => <div key={r.id}><h3>{utc(r.observed_at)}</h3><p>{r.quality.flags.length ? r.quality.flags.map(flagLabel).join(' · ') : 'No reported quality flags.'}</p></div>)}<p>Probabilities come from the saved fitted models. Tails depend on the model; confidence intervals are unavailable. These shifts do not establish their cause or predict real-world outcomes.</p></details>
    <details><summary>Browser-saved questions</summary><SavedQuestions key={questionScope(current)} current={current} earlier={reference} observations={observations} /></details>
  </section>;
}

function SavedQuestions({ current, earlier, observations }: { current: DistributionRecord; earlier?: DistributionRecord; observations: DistributionRecord[] }) {
  const key = `implied:questions:v1:${questionScope(current)}`;
  const [questions, setQuestions] = useState<SavedQuestion[]>([]), [ready, setReady] = useState(false), [error, setError] = useState('');
  const [threshold, setThreshold] = useState(String(Math.round(current.spot))), [operator, setOperator] = useState<'gt' | 'lte'>('gt');
  useEffect(() => { try { setQuestions(readSavedQuestions(localStorage.getItem(key))); } catch { setError('Browser storage is unavailable. Questions cannot be saved.'); } setReady(true); }, [key]);
  const save = (next: SavedQuestion[]) => {
    try { localStorage.setItem(key, JSON.stringify(next)); setQuestions(next); setError(''); }
    catch { setError('Could not save changes in this browser. Check storage permissions and retry.'); }
  };
  return <div className={styles.savedQuestions}><h3>Questions you follow</h3><p className={styles.muted}>Saved in this browser for this source, expiry, model and settlement. No notifications are sent.</p>
    <form onSubmit={(e) => { e.preventDefault(); const value = Number(threshold); if (!Number.isFinite(value) || value <= 0) { setError('Enter a price greater than zero.'); return; } if (questions.some((q) => q.threshold === value && q.operator === operator)) { setError('This question is already saved.'); return; } save([...questions, { threshold: value, operator }]); }}>
      <label>BTC finishes<select value={operator} onChange={(e) => setOperator(e.target.value as 'gt' | 'lte')}><option value="gt">Above</option><option value="lte">At or below</option></select></label><label>Price (USD)<input type="number" min="0.01" step="any" required value={threshold} onChange={(e) => setThreshold(e.target.value)} /></label><button disabled={!ready || questions.length >= 20}>Save question</button>
    </form>{error && <p role="alert">{error}</p>}{ready && !questions.length && <p className={styles.muted}>Save a threshold to follow its probability across recorded observations.</p>}{questions.length >= 20 && <p>20 questions saved. Remove one to add another.</p>}
    {questions.map((q) => {
      const now = savedProbability(current, q), before = earlier ? savedProbability(earlier, q) : null;
      const history = questionHistory(current, observations, q);
      return <div key={`${q.operator}:${q.threshold}`} className={styles.savedQuestion}><div className={styles.sectionTitle}><h4>{label(q)} at settlement</h4><button onClick={() => save(questions.filter((r) => r !== q))} aria-label={`Remove question: ${label(q)}`}>Remove</button></div><p><strong>{now == null ? 'Unavailable' : percent(now)}</strong>{now != null && before != null ? ` · ${delta(now - before)} from ${percent(before)} at the reference` : ' · No comparable reference'}</p><details><summary>Probability history · {history.length} observations</summary><p className={styles.muted}>Latest 20 compatible loaded observations up to the selected snapshot. Load older observations below for more coverage. Quality flags here are evaluated at the workspace cutoff.</p><div className={styles.tableScroll}><table><thead><tr><th>Observed (UTC)</th><th>Probability</th><th>Quality at cutoff</th></tr></thead><tbody>{history.map((r) => <tr key={r.id}><td>{utc(r.observed_at)}</td><td>{r.probability == null ? 'Unavailable' : percent(r.probability)}</td><td>{r.flags.map(flagLabel).join(' · ') || 'No reported flags'}</td></tr>)}</tbody></table></div></details></div>;
    })}
  </div>;
}
