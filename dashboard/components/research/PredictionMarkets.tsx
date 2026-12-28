'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { errorMessage } from '@/lib/intelligence';
import { DistributionExplorer } from './ComparisonChart';
import type { ChartDistribution } from '@/lib/researchChart';
import PredictionResearch from './PredictionResearch';
import s from './PredictionMarkets.module.css';

type Bundle = {
  as_of: string | null;
  scope: { series_id: string | null; expires_at: string | null; model_version?: string };
  checked_at?: string;
  research_identity?: string | null;
  availability: { status: string; message: string };
  series_options: { series_id: string; expires_at: string; market_count: number }[];
  distribution: {
    spot: number;
    distribution: { params: Extract<ChartDistribution['distribution'], { family: 'mixture_lognormal' }>['params'] };
    quality: { market_count: number };
    provenance?: { fit_inputs?: unknown };
  } | null;
};
const utc = (value: string) => new Date(value).toLocaleString('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC',
}) + ' UTC';

export default function PredictionMarkets({ revision }: { revision: number }) {
  const [series, setSeries] = useState('');
  const [data, setData] = useState<Bundle>();
  const [loading, setLoading] = useState(true), [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setError('');
    const query = new URLSearchParams({ limit: '1' });
    if (series) query.set('series_id', series);
    api<Bundle>(`/assets/BTC/dashboard?${query}`, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setData(result); })
      .catch(e => { if (!controller.signal.aborted) setError(errorMessage(e)); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [series, revision, retry]);
  const choices = [...(data?.series_options ?? [])].sort((a, b) => Date.parse(a.expires_at) - Date.parse(b.expires_at));
  return <section className={`research-card ${s.prediction}`} aria-label="Polymarket probability distribution" aria-busy={loading}>
    <div className={`card-heading ${s.heading}`}><h2 className="visually-hidden">Polymarket probability distribution</h2>
      <label>Settlement · UTC<select aria-label="Polymarket settlement" value={series || data?.scope.series_id || ''} disabled={loading || !choices.length} onChange={e => setSeries(e.target.value)}>
        {!choices.length && <option value="">{loading ? 'Loading settlements…' : 'No recorded settlements'}</option>}
        {choices.map(row => <option key={row.series_id} value={row.series_id}>{utc(row.expires_at)} · {row.market_count} markets</option>)}
      </select></label>
    </div>
    {loading ? <p role="status">Loading recorded Polymarket distribution…</p> : error ? <div className="feedback" role="alert"><span>{error}</span><button className="text-button" onClick={() => setRetry(n => n + 1)}>Retry</button>{series && <button className="text-button" onClick={() => setSeries('')}>Latest settlement</button>}</div> :
      data?.research_identity && data.checked_at && data.scope.expires_at && data.scope.model_version ? <PredictionResearch
        key={`${data.scope.series_id}:${data.research_identity}`}
        scope={{ expires_at: data.scope.expires_at, model_version: data.scope.model_version, settlement_reference: data.research_identity }}
        at={data.checked_at} inputs={data.distribution?.provenance?.fit_inputs}
        record={data.availability.status === 'available' && data.distribution ? { spot: data.distribution.spot, measure: 'prediction_market_implied',
          distribution: { family: 'mixture_lognormal', params: data.distribution.distribution.params } } : null} /> :
      data?.availability.status === 'available' && data.distribution ? <><DistributionExplorer key={`${data.scope.series_id}:${data.as_of}`}
        current={{ spot: data.distribution.spot, measure: 'prediction_market_implied',
          distribution: { family: 'mixture_lognormal', params: data.distribution.distribution.params } }}
        threshold={data.distribution.spot} comparisonMode={false} /><p className="field-note">Historical comparisons require complete contract rules in the recorded inputs. This reading has no verified contract-set identity.</p></> :
        <div className={s.empty} role="status"><h3>Distribution unavailable</h3><p>{data?.availability.message || 'No eligible recorded Polymarket distribution is available.'}</p></div>}
    <div className={s.notes}>
      {!loading && !error && data?.as_of && <p>Recorded reading · {utc(data.as_of)}{data.distribution && ` · ${data.distribution.quality.market_count} quoted markets`}</p>}
      <details><summary>Source and methodology</summary><p>Fitted from compatible finish-at-expiry contracts for one exact settlement. Touch and reach contracts are excluded. The chart shows density; the controls calculate probabilities.</p>
      <p>Prediction-market pricing is not an options-implied distribution or a forecast.</p></details>
    </div>
  </section>;
}
