'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { usd, num } from '@/lib/format';
import DistributionCurve, { type ExpiryChoice } from './DistributionCurve';
import styles from './OptionsDistributionPanel.module.css';

type Source = 'polymarket' | 'deribit' | 'delta';
type Point = { price: number; density: number; cumulative: number };
type Fit = {
  source: string; series_id: string; expires_at: string; observed_at: string; settlement_reference: string;
  availability: 'available' | 'stale'; spot: number; forward: number;
  distribution: { components: Array<{ mu: number; sigma: number; weight: number }>; points: Point[]; median: number; p05: number; p95: number; probability_above_spot: number };
  quality: { strike_count: number; rmse_usd: number; extrapolated_probability: number; oldest_quote_at: string };
};
type Response = { sources: Array<{ source: string; status: string }>; distributions: Fit[] };
const name = (source: string) => source === 'deribit' ? 'Deribit' : source === 'polymarket' ? 'Prediction market' : source === 'delta-global' ? 'Delta Global' : 'Delta India';
const settlement = (date: string) => new Date(date).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' }) + ' UTC';
const sameExpiry = (a?: string, b?: string) => !!a && !!b && Date.parse(a) === Date.parse(b);

export default function OptionsDistributionPanel({ asset, v2, snapshot, source, onSourceChange, refreshTick, predictionExpiries = [], selectedPredictionExpiry, onPredictionExpiryChange }: { asset: string; v2: any; snapshot: any; source: Source; onSourceChange: (source: Source) => void; refreshTick: number; predictionExpiries?: ExpiryChoice[]; selectedPredictionExpiry?: string; onPredictionExpiryChange?: (id: string) => void }) {
  const [data, setData] = useState<Response | null>(null);
  const [error, setError] = useState('');
  const [expiry, setExpiry] = useState('');
  const [overlay, setOverlay] = useState(false);
  const [retry, setRetry] = useState(0);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (source === 'polymarket') return;
    const controller = new AbortController();
    let inFlight = false;
    const load = async () => {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await api<Response>(`/assets/${asset}/options-distributions`, { signal: controller.signal });
        if (!controller.signal.aborted) { setData(result); setError(''); }
      } catch {
        if (!controller.signal.aborted) setError('Options data could not be loaded. Retry to reconnect.');
      } finally { inFlight = false; if (!controller.signal.aborted) setNow(Date.now()); }
    };
    void load();
    const timer = setInterval(load, 60_000);
    return () => { controller.abort(); clearInterval(timer); };
  }, [asset, retry, source, refreshTick]);

  const fits = (data?.distributions ?? []).filter((d) => source === 'deribit' ? d.source === 'deribit' : d.source.startsWith('delta-'));
  const selected = fits.find((d) => d.series_id === expiry) ?? fits[0];
  const fresh = (d: Fit) => d.availability === 'available' && now - Date.parse(d.observed_at) <= 180_000 && now - Date.parse(d.quality.oldest_quote_at) <= 180_000;
  const others = selected ? (data?.distributions ?? []).filter((d) => d.source !== selected.source && fresh(d) && sameExpiry(d.expires_at, selected.expires_at)) : [];
  const predictionMatches = selected && snapshot?.distribution?.params && sameExpiry(snapshot.expires_at, selected.expires_at);
  const canOverlay = !!selected && fresh(selected) && (others.length > 0 || predictionMatches);
  const curves: Array<{ label: string; points: Point[]; color: string }> = selected ? [{ label: name(selected.source), points: selected.distribution.points, color: 'var(--teal)' }] : [];
  if (overlay && selected && canOverlay) {
    others.forEach((d) => curves.push({ label: name(d.source), points: d.distribution.points, color: 'var(--blue)' }));
    if (predictionMatches) {
      const p = snapshot.distribution.params;
      const reference = selected.distribution.points;
      curves.push({ label: 'Prediction market', color: 'var(--gold)', points: reference.map(({ price }) => {
        const pdf = (mu: number, sigma: number) => Math.exp(-0.5 * ((Math.log(price) - mu) / sigma) ** 2) / (price * sigma * Math.sqrt(2 * Math.PI));
        return { price, density: p.lambda * pdf(p.mu1, p.sigma1) + (1 - p.lambda) * pdf(p.mu2, p.sigma2), cumulative: 0 };
      }) });
    }
  }

  return <div className={styles.root}>
    {source !== 'polymarket' ? <div className={styles.controls}>
      <label>Exchange<select value={source} onChange={(e) => { onSourceChange(e.target.value as Source); setExpiry(''); setOverlay(false); }}>
        <option value="deribit">Deribit</option><option value="delta">Delta Exchange</option>
      </select></label>
    </div> : null}
    {source === 'polymarket' ? <DistributionCurve v2={v2} snapshot={snapshot} expiryChoices={predictionExpiries} selectedExpiry={selectedPredictionExpiry} onExpiryChange={onPredictionExpiryChange} editorial showDiagnostics={false} /> : <>
      {error ? <div role="alert" className={styles.notice}>{error} <button type="button" onClick={() => setRetry((v) => v + 1)}>Retry</button></div> : null}
      {!data && !error ? <p role="status">Loading options distributions…</p> : null}
      {data && !selected ? <p className="empty chart-empty">No usable {source === 'deribit' ? 'Deribit' : 'Delta Exchange'} distribution for {asset}. A fresh chain with sufficient strikes and a passing fit is required.</p> : null}
      {selected ? <>
        <p className={styles.note}>Options-implied, risk-neutral probabilities include the price of risk. They are not real-world forecasts.</p>
        {!fresh(selected) ? <p className={styles.notice} role="status">Stale snapshot — quotes last observed {settlement(selected.quality.oldest_quote_at)}. These are not current probabilities.</p> : null}
        <DistributionCurve v2={null} density={{ components: selected.distribution.components, median: selected.distribution.median, spot: selected.spot, strikeCount: selected.quality.strike_count }} overlays={curves.slice(1)} expiryChoices={fits.map((d) => ({ id: d.series_id, expiresAt: d.expires_at, label: settlement(d.expires_at) + (fresh(d) ? '' : ' · stale') }))} selectedExpiry={selected.series_id} onExpiryChange={(id) => { setExpiry(id); setOverlay(false); }} editorial showDiagnostics={false} />
        <div className={styles.legend}>{curves.map((c) => <span key={c.label}><i style={{ background: c.color }} />{c.label}</span>)}</div>
        <label className={styles.compare}><input type="checkbox" checked={overlay && !!canOverlay} disabled={!canOverlay} onChange={(e) => setOverlay(e.target.checked)} />Overlay other sources at this exact expiry</label>
        <p className={styles.note}>{canOverlay ? 'Expiry aligned; settlement indices and averaging windows may differ. These curves do not represent equivalent contracts.' : 'No other source has a matching expiry. Different settlement times are not overlaid.'}</p>
        <p className={styles.note}>{selected.quality.strike_count} strikes · Repricing RMSE {usd(selected.quality.rmse_usd)} · {num(selected.quality.extrapolated_probability * 100, 1)}% probability outside quoted strikes (model-dependent tails).</p>
        <p className={styles.note}>Observed {settlement(selected.observed_at)} · Settlement reference: {selected.settlement_reference}</p>
      </> : null}
    </>}
  </div>;
}

