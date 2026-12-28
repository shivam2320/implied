'use client';
import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/intelligence';
import type { ChartDistribution } from '@/lib/researchChart';
import type { ResearchInput, ResearchComparison, ResearchFinding } from '../../../src/intelligence/research.schema';
import { DistributionExplorer } from './ComparisonChart';
import { HistoryPanel, EventPanel } from './ResearchExploration';
import { FindingResult } from '../ResearchDesk';
import MarketInputs from './MarketInputs';
import UtcDateTimeField from './UtcDateTimeField';
import s from './ResearchExploration.module.css';

const tabs = ['Distribution', 'Probability history', 'Repricing', 'Event study', 'Market inputs'] as const;
type Tab = typeof tabs[number];
type Scope = Pick<ResearchInput, 'expires_at' | 'model_version' | 'settlement_reference'>;
export default function PredictionResearch({ scope, at, record, inputs }: {
  scope: Scope; at: string; record: ChartDistribution | null; inputs: unknown;
}) {
  const [tab, setTab] = useState<Tab>('Distribution');
  const [price, setPrice] = useState(String(Number((record?.spot ?? 100000).toFixed(2))));
  const [operator, setOperator] = useState<'lte' | 'gt'>('lte');
  const [question, setQuestion] = useState({ threshold: Number(price), operator });
  const [handoff, setHandoff] = useState<ResearchInput>();
  const request: ResearchInput = { ...scope, source: 'polymarket', ...question,
    reference_cutoff: new Date(Date.parse(at) - 86400000).toISOString(), current_cutoff: at };
  const exploration = { ...scope, source: 'polymarket' as const, ...question, as_of: at };
  const inspect = (input: ResearchInput) => { setHandoff(input); setTab('Repricing'); };
  return <div>
    <div className={s.tabs} role="group" aria-label="Polymarket research views">{tabs.map(label => <button key={label} aria-pressed={tab === label} onClick={() => { if (label === 'Repricing' && tab !== 'Repricing') setHandoff(undefined); setTab(label); }}>{label}</button>)}</div>
    {tab !== 'Distribution' && tab !== 'Market inputs' && <form className={s.question} onSubmit={event => {
      event.preventDefault(); setQuestion({ threshold: Number(price), operator });
      setHandoff(old => old ? { ...old, threshold: Number(price), operator } : undefined);
    }}>
      <label>BTC at settlement<select aria-label="Polymarket research outcome" value={operator} onChange={e => setOperator(e.target.value as 'lte' | 'gt')}><option value="lte">At or below</option><option value="gt">Above</option></select></label>
      <label>Fixed price · USD<input aria-label="Polymarket research price" type="number" min=".01" step="any" required value={price} onChange={e => setPrice(e.target.value)} /></label>
      <button type="submit" className="secondary-button">Apply outcome</button>
    </form>}
    {tab === 'Distribution' && (record ? <DistributionExplorer current={record} threshold={question.threshold} operator={question.operator} comparisonMode={false} onResearch={(threshold, op) => {
      setPrice(String(threshold)); setOperator(op); setQuestion({ threshold, operator: op }); setTab('Probability history');
    }} /> : <p role="status">No eligible current curve. You can still inspect historical cutoffs for this contract set.</p>)}
    {tab === 'Probability history' && <HistoryPanel input={exploration} onInspect={inspect} />}
    {tab === 'Event study' && <EventPanel input={exploration} onInspect={inspect} />}
    {tab === 'Repricing' && <PredictionComparison key={JSON.stringify(handoff ?? request)} request={handoff ?? request} />}
    {tab === 'Market inputs' && <MarketInputs inputs={inputs} prediction />}
    {tab !== 'Distribution' && <p className={s.note}>The dollar threshold, expiry, model and quoted contract set stay fixed. A changed contract set, missing history or stale quotes produce gaps—not zero change. Cross-venue equivalence is not inferred.</p>}
  </div>;
}

function PredictionComparison({ request }: { request: ResearchInput }) {
  const [reference, setReference] = useState(request.reference_cutoff.slice(0, -1));
  const [current, setCurrent] = useState(request.current_cutoff.slice(0, -1));
  const [comparison, setComparison] = useState<ResearchComparison>();
  const [finding, setFinding] = useState<ResearchFinding>();
  const [error, setError] = useState(''), [busy, setBusy] = useState(false);
  const controller = useRef<AbortController | null>(null);
  async function evaluate(save = false) {
    controller.current?.abort();
    const abort = new AbortController(); controller.current = abort; setBusy(true); setError('');
    try {
      const input = save && comparison ? comparison.request : { ...request,
        reference_cutoff: new Date(`${reference}Z`).toISOString(), current_cutoff: new Date(`${current}Z`).toISOString() };
      if (save) {
        const packet = await api<ResearchFinding>('/intelligence/BTC/research/findings', { method: 'POST', body: input, signal: abort.signal });
        if (!abort.signal.aborted) { setFinding(packet); setComparison(packet.comparison); }
      } else {
        const result = await api<ResearchComparison>('/intelligence/BTC/research/comparisons', { method: 'POST', body: input, signal: abort.signal });
        if (!abort.signal.aborted) { setComparison(result); setFinding(undefined); }
      }
    } catch (e) { if (!abort.signal.aborted) setError(errorMessage(e)); }
    finally { if (!abort.signal.aborted) setBusy(false); }
  }
  useEffect(() => { void evaluate(); return () => controller.current?.abort(); }, []);
  return <div>
    <details className={s.details} open={!comparison}><summary>Edit reporting cutoffs · UTC</summary><form onSubmit={e => { e.preventDefault(); void evaluate(); }}>
      <div className={s.eventForm}><UtcDateTimeField label="Reference cutoff" name="prediction-reference" value={reference} onChange={setReference} />
        <UtcDateTimeField label="Current cutoff" name="prediction-current" value={current} onChange={setCurrent} max={request.current_cutoff} /></div>
      <div className={s.controls}><button className="secondary-button" type="submit" disabled={busy}>Compare cutoffs</button></div>
    </form></details>
    {comparison && !finding && <div className={s.controls}><button className="primary-button" type="button" disabled={busy} onClick={() => void evaluate(true)}>Save finding</button></div>}
    {busy && <p role="status">Evaluating recorded evidence…</p>}
    {error && <p className="feedback" role="alert">{error}</p>}
    {comparison && <FindingResult comparison={comparison} finding={finding} />}
  </div>;
}
