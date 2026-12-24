'use client';
import { useEffect, useRef, useState } from 'react';
import { LineStyle, type AutoscaleInfoProvider, type ISeriesApi } from 'lightweight-charts';
import { overlayResponse, intervalProbability, type OverlayContract } from '../../src/intelligence/overlay';
import { DensityPrimitive } from '@/lib/densityPrimitive';
import { percent, utc, type DistributionRecord } from '@/lib/intelligence';

export type DensitySnapshot = Pick<DistributionRecord, 'id' | 'source' | 'expires_at' | 'model_version'>;

/** Attach to the existing candle series; selection belongs to the dashboard. */
export function useChartDensity(series: ISeriesApi<'Candlestick'> | undefined,
  snapshot: DensitySnapshot | undefined, asOf: string | undefined, low: number, high: number, ranged: boolean) {
  const [result, setResult] = useState<{ key: string; overlay?: OverlayContract; error?: string }>();
  const [now, setNow] = useState(Date.now()), [mass, setMass] = useState<number>();
  const primitive = useRef<DensityPrimitive | undefined>(undefined);
  const supported = snapshot?.source === 'deribit';
  const key = supported ? JSON.stringify([snapshot.id, snapshot.expires_at, snapshot.model_version, asOf]) : '';
  useEffect(() => {
    if (!key || !snapshot) return;
    const abort = new AbortController();
    const params = new URLSearchParams({ mode: 'overlay', id: snapshot.id, as_of: asOf ?? new Date().toISOString() });
    fetch(`/api/terminal?${params}`, { signal: abort.signal, cache: 'no-store' })
      .then(async response => {
        const body = await response.json();
        if (!response.ok) throw new Error(body.error || 'Density unavailable');
        const overlay = overlayResponse.parse(body.data);
        if (overlay.snapshot.id !== snapshot.id || overlay.snapshot.expires_at !== snapshot.expires_at ||
          overlay.snapshot.model_version !== snapshot.model_version) throw new Error('Snapshot identity mismatch');
        if (!abort.signal.aborted) setResult({ key, overlay });
      }).catch(error => { if (!abort.signal.aborted) setResult({ key, error: error.message }); });
    return () => abort.abort();
    // The serialized key includes every snapshot field used by this request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  useEffect(() => { const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, []);
  const current = result?.key === key ? result : undefined;
  const overlay = current?.overlay;
  const status = !series ? 'Density withheld until candles are available' :
    !supported ? 'Density available for Deribit snapshots only' : current?.error ? current.error :
    !overlay ? 'Loading density…' : Date.parse(overlay.snapshot.expires_at!) <= now ? 'Expired' :
    now >= Date.parse(overlay.valid_until) ? 'Stale — refresh the selected snapshot' : overlay.availability;
  const plot = status === 'available' ? overlay?.plot : undefined;
  useEffect(() => {
    setMass(undefined);
    if (!series || !plot) return;
    const p = new DensityPrimitive(plot, [0, 0], setMass);
    primitive.current = p;
    series.attachPrimitive(p);
    const autoscaleInfoProvider: AutoscaleInfoProvider = original => {
      const info = original();
      return info ? { ...info, priceRange: { minValue: Math.min(info.priceRange.minValue, plot.quantiles.p05),
        maxValue: Math.max(info.priceRange.maxValue, plot.quantiles.p95) } } : null;
    };
    series.applyOptions({ autoscaleInfoProvider });
    const lines = [plot.quantiles.p05, plot.quantiles.median, plot.quantiles.p95].map((price, i) =>
      series.createPriceLine({ price, color: '#6b958a', lineWidth: 1, lineStyle: LineStyle.Dashed,
        axisLabelVisible: true, title: ['5%', '50%', '95%'][i] }));
    return () => {
      series.detachPrimitive(p); primitive.current = undefined;
      lines.forEach(line => series.removePriceLine(line));
      series.applyOptions({ autoscaleInfoProvider: undefined });
    };
  }, [series, plot]);
  const valid = ranged && Number.isFinite(low) && Number.isFinite(high) && low > 0 && high > low;
  useEffect(() => { primitive.current?.setInterval(valid ? [low, high] : [0, 0]); }, [low, high, valid, plot, series]);
  return <div aria-label="Selected snapshot density">
    <p role="status">{plot ? `Risk-neutral density · ${mass === undefined ? '—' : percent(mass)} displayed mass` : status}</p>
    {plot && valid && <p>{percent(intervalProbability(low, high, plot.components))} inside selected interval</p>}
    {overlay && <details><summary>Density evidence</summary>
      <p>{overlay.snapshot.source} · {overlay.snapshot.model_version} · {overlay.snapshot.id}</p>
      <p>Expiry: {utc(overlay.snapshot.expires_at)} · Observed: {utc(overlay.snapshot.observed_at)} · Recorded: {utc(overlay.snapshot.recorded_at)}</p>
      <p>Settlement: {overlay.snapshot.settlement_reference} · {overlay.snapshot.quality.flags.join(' · ')}</p>
      <p>Reference: {overlay.snapshot.spot_reference ? `${overlay.snapshot.spot_reference.source} · ${overlay.snapshot.spot_reference.reference} · ${overlay.snapshot.spot_reference.timestamp_basis} · observed ${utc(overlay.snapshot.spot_reference.observed_at)} · received ${utc(overlay.snapshot.spot_reference.received_at)}` : 'Unknown'}</p>
      <p>Width is density per USD/BTC, including on a log axis. Cropped tails are not renormalized. Candles are perpetual context, not the settlement path.</p>
    </details>}
  </div>;
}
