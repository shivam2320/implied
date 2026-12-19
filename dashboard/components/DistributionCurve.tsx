'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import { usd, num } from '@/lib/format';
import { MetricHelpButton } from './MetricHelp';
import styles from './DistributionExplorer.module.css';

// The HERO — the fitted two-regime log-normal mixture as a quant instrument.
// Every marker and % is read off THIS fitted object (PDF + CDF client-side), so the
// chart never contradicts its own support/resistance. No charting dependency.

type Component = { mu: number; sigma: number; weight: number };
type Dist = ({ mu1: number; sigma1: number; mu2: number; sigma2: number; lambda: number; components?: never } | { components: Component[]; mu1?: never; sigma1?: never; mu2?: never; sigma2?: never; lambda?: never }) & { median: number; sigma_mix: number; sigma_ref_sqrt_tau: number };
type Density = { components: Component[]; median: number; spot: number; strikeCount: number };
type Overlay = { label: string; color: string; domain?: { min: number; max: number }; points: Array<{ price: number; density: number }> };
export type ExpiryChoice = { id: string; expiresAt: string; label: string };
export type DistributionQuestion = { kind: 'above' | 'below' | 'between' | 'outside' | 'percentile'; threshold: number | null; lower: number | null; upper: number | null; valid: boolean };
type TradeControl = { kind: 'above' | 'below' | 'between' | 'outside'; low: number; high: number; onPrice: (handle: 'target' | 'lower' | 'upper', price: number) => void };
type Scenario = 'above' | 'below' | 'between' | 'outside' | 'percentile';
const probeColor = '#ff714f';
const priceValue = (value: string) => value.trim() && Number(value) > 0 && Number(value) <= Number.MAX_SAFE_INTEGER ? Number(value) : null;
const priceInput = (value: number) => String(Number(value.toFixed(2)));
type Bucket = { bucket: string; series_id?: string | null; expires_at?: string | null; ts?: string; n_markets?: number; input_provenance?: { source: string; observed_at: string; constraint_count: number; constraints: Array<{ quote_observed_at?: string | null }> }; fit_diagnostics?: { modelFamily?: string; effectiveMarkets: number; weightHhi: number; maxAbsResidual: number; boundaryFlags: string[]; constraintKinds?: Record<string, number> } | null; distribution: Dist & { model_family?: string; model_version?: string } | null; drift: number | null; skew5: number | null; label: string | null; conviction: number };
type KeyLevel = { price: number; certainty: number; strength: string };

const SQRT2PI = Math.sqrt(2 * Math.PI);
const lnPdf = (x: number, mu: number, s: number) => (x <= 0 ? 0 : Math.exp(-0.5 * ((Math.log(x) - mu) / s) ** 2) / (x * s * SQRT2PI));
const mixPdf = (x: number, d: Dist): number => d.components ? d.components.reduce((sum, c) => sum + c.weight * lnPdf(x, c.mu, c.sigma), 0) : d.lambda * lnPdf(x, d.mu1, d.sigma1) + (1 - d.lambda) * lnPdf(x, d.mu2, d.sigma2);
function erf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}
const nCdf = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));
const mixCdf = (x: number, d: Dist): number => x <= 0 ? 0 : d.components ? d.components.reduce((sum, c) => sum + c.weight * nCdf((Math.log(x) - c.mu) / c.sigma), 0) : d.lambda * nCdf((Math.log(x) - d.mu1) / d.sigma1) + (1 - d.lambda) * nCdf((Math.log(x) - d.mu2) / d.sigma2);
function quantile(p: number, d: Dist, lo: number, hi: number): number {
  let a = lo, b = hi;
  for (let i = 0; i < 64; i++) { const m = (a + b) / 2; if (mixCdf(m, d) < p) a = m; else b = m; }
  return (a + b) / 2;
}
function niceTicks(lo: number, hi: number, n = 5): number[] {
  const raw = (hi - lo) / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((s) => s * mag).find((s) => s >= raw) ?? mag;
  const out: number[] = [];
  for (let t = Math.ceil(lo / step) * step; t <= hi; t += step) out.push(t);
  return out;
}
const kUsd = (x: number) => { const a = Math.abs(x); return a >= 1000 ? '$' + (x / 1000).toFixed(a >= 100000 ? 0 : 1) + 'k' : '$' + x.toFixed(0); };

const HGT = 320, PADL = 16, PADR = 16, PADT = 48, PADB = 28;

export default function DistributionCurve({ v2, snapshot, density, overlays = [], expiryChoices = [], selectedExpiry, onExpiryChange, editorial = false, showDiagnostics = true, densityLabel, onQuestionChange, tradeControl }: { v2: any; tradeControl?: TradeControl; snapshot?: any; density?: Density; overlays?: Overlay[]; expiryChoices?: ExpiryChoice[]; selectedExpiry?: string; onExpiryChange?: (id: string) => void; editorial?: boolean; showDiagnostics?: boolean; densityLabel?: string; onQuestionChange?: (question: DistributionQuestion) => void }) {
  const container=useRef<HTMLDivElement>(null),[plotWidth,setPlotWidth]=useState(760);
  const W=tradeControl?plotWidth:760;
  useEffect(()=>{if(!tradeControl||!container.current)return;const ro=new ResizeObserver(([entry])=>setPlotWidth(Math.max(280,entry!.contentRect.width)));ro.observe(container.current);return()=>ro.disconnect();},[!!tradeControl]);
  const buckets: Bucket[] = v2?.buckets || [];
  const canonical: Bucket | null = snapshot?.distribution?.params ? {
    bucket: snapshot.bucket,
    series_id: snapshot.provenance?.series_id,
    expires_at: snapshot.expires_at,
    ts: snapshot.observed_at,
    n_markets: snapshot.quality?.market_count,
    input_provenance: snapshot.provenance?.fit_inputs,
    fit_diagnostics: snapshot.quality?.fit_diagnostics,
    distribution: {
      ...snapshot.distribution.params,
      median: snapshot.distribution.median,
      sigma_mix: snapshot.distribution.sigma_mix,
      sigma_ref_sqrt_tau: snapshot.distribution.sigma_ref_sqrt_tau,
      model_family: snapshot.distribution.family,
      model_version: snapshot.model_version,
    },
    drift: snapshot.distribution.drift,
    skew5: snapshot.distribution.skew_5pct,
    label: snapshot.interpretation?.sentiment_label ?? null,
    conviction: snapshot.interpretation?.conviction ?? 0,
  } : null;
  const series: Bucket[] = canonical
    ? [canonical]
    : (Array.isArray(v2?.series) ? v2.series : buckets).filter((s: Bucket) => s.distribution);
  const levels: any[] = v2?.levels || [];
  const spot: number | null = density?.spot ?? snapshot?.spot ?? v2?.spot ?? null;
  const headlineId: string = canonical?.series_id || v2?.headline?.series_id || '';
  const active = (series.some((s) => s.series_id === headlineId) ? headlineId : '') || series[0]?.series_id || '';
  const out = series.find((s) => s.series_id === active) || series[0];
  const levelsMatch = v2?.headline?.series_id === out?.series_id && v2?.ts === out?.ts;
  const lvl = levelsMatch ? levels.find((l) => l.bucket === out?.bucket) : null;
  const dist: Dist | null = density ? { components: density.components, median: density.median, sigma_mix: 0, sigma_ref_sqrt_tau: 0 } : out?.distribution || null;
  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<{ price: number; dens: number; surv: number } | null>(null);
  const [localScenario, setScenario] = useState<Scenario>('above');
  const scenario = tradeControl?.kind ?? localScenario;
  const [targetInput, setTargetInput] = useState<string | null>(null);
  const [lowerInput, setLowerInput] = useState<string | null>(null);
  const [upperInput, setUpperInput] = useState<string | null>(null);
  const [percentileInput, setPercentileInput] = useState('50');
  const dragging = useRef<'target' | 'lower' | 'upper' | null>(null);
  const rangeMode = scenario === 'between' || scenario === 'outside';
  const expiryIndex = Math.max(0, expiryChoices.findIndex((choice) => choice.id === selectedExpiry));
  const expiresAt = expiryChoices[expiryIndex]?.expiresAt ?? out?.expires_at;

  const g = useMemo(() => {
    if (!dist || !spot || spot <= 0) return null;
    const components = dist.components ?? [{ mu: dist.mu1, sigma: dist.sigma1, weight: dist.lambda }, { mu: dist.mu2, sigma: dist.sigma2, weight: 1 - dist.lambda }];
    const wideLo = Math.exp(Math.min(...components.map((c) => c.mu - 6 * c.sigma)));
    const wideHi = Math.exp(Math.max(...components.map((c) => c.mu + 6 * c.sigma)));
    const q = (p: number) => quantile(p, dist, wideLo, wideHi);
    const p01 = q(0.01), p99 = q(0.99), p025 = q(0.025), p975 = q(0.975), p05 = q(0.05), p95 = q(0.95), p25 = q(0.25), p75 = q(0.75);
    const target = tradeControl ? priceValue(String(tradeControl.low)) : priceValue(targetInput ?? priceInput(spot));
    const lower = tradeControl ? priceValue(String(tradeControl.low)) : priceValue(lowerInput ?? priceInput(p25));
    const upper = tradeControl ? priceValue(String(tradeControl.high)) : priceValue(upperInput ?? priceInput(p75));
    const percentile = Number(percentileInput);
    const invalid = rangeMode ? lower == null || upper == null || lower >= upper
      : scenario === 'percentile' ? !percentileInput.trim() || !(percentile >= 0.1 && percentile <= 99.9) : target == null;
    const threshold = scenario === 'percentile' && !invalid ? q(percentile / 100) : target;
    const probes = invalid ? [] : rangeMode ? [{ key: 'lower', price: lower!, label: 'LOW' }, { key: 'upper', price: upper!, label: 'HIGH' }]
      : [{ key: 'target', price: threshold!, label: scenario === 'percentile' ? `P${num(percentile, 1)}` : 'TARGET' }];
    const inside = lower != null && upper != null ? Math.max(0, mixCdf(upper, dist) - mixCdf(lower, dist)) : 0;
    const probability = invalid ? null : scenario === 'between' ? inside : scenario === 'outside' ? 1 - inside
      : scenario === 'below' || scenario === 'percentile' ? mixCdf(threshold!, dist) : 1 - mixCdf(threshold!, dist);

    // CORRECTNESS 1 — S/R from the SAME fitted object. Prefer an engine level that
    // sits inside the 95% range (validated against the fit); otherwise fall back to
    // the distribution's own shoulder (P05/P95). % is read off the fitted CDF so the
    // marker can never disagree with the curve. Out-of-mass engine levels → secondary.
    const engSup = (lvl?.support || []) as KeyLevel[];
    const engRes = (lvl?.resistance || []) as KeyLevel[];
    const inSup = engSup.filter((l) => l.price >= p025 && l.price <= spot).sort((a, b) => b.price - a.price)[0];
    const inRes = engRes.filter((l) => l.price <= p975 && l.price >= spot).sort((a, b) => a.price - b.price)[0];
    const supPrice = inSup?.price ?? p05;
    const resPrice = inRes?.price ?? p95;
    const supCert = 1 - mixCdf(supPrice, dist); // P(≥ support)
    const resCert = mixCdf(resPrice, dist); // P(≤ resistance)
    const secondary = [...engSup.map((l) => ({ ...l, side: 'S' })), ...engRes.map((l) => ({ ...l, side: 'R' }))]
      .filter((l) => l.price < p025 || l.price > p975).sort((a, b) => a.price - b.price);

    let lo = p01, hi = p99;
    for (const p of [spot, dist.median, supPrice, resPrice]) lo = Math.min(lo, p), hi = Math.max(hi, p);
    const centralLo = lo, centralHi = hi;
    for (const overlay of overlays) if (overlay.domain) { lo = Math.min(lo, overlay.domain.min); hi = Math.max(hi, overlay.domain.max); }
    for (const probe of probes) { lo = Math.min(lo, probe.price); hi = Math.max(hi, probe.price); }
    const pad = (hi - lo) * 0.05; lo -= pad; hi += pad;
    lo = Math.max(0, lo);

    const N = 240;
    const pts: Array<{ x: number; y: number }> = [];
    let yMax = 0;
    // Keep the central curve resolved even when a custom target expands the axis.
    const samples = new Set([lo, hi, p05, p25, p75, p95, ...probes.map((p) => p.price)]);
    for (let i = 0; i <= N; i++) { samples.add(lo + (hi - lo) * i / N); samples.add(centralLo + (centralHi - centralLo) * i / N); }
    for (const x of [...samples].sort((a, b) => a - b)) { const y = mixPdf(x, dist); pts.push({ x, y }); yMax = Math.max(yMax, y); }
    for (const overlay of overlays) for (const p of overlay.points) if (p.price >= lo && p.price <= hi) yMax = Math.max(yMax, p.density);
    yMax *= 1.16;
    const sx = (p: number) => PADL + ((p - lo) / (hi - lo)) * (W - PADL - PADR);
    const sy = (d: number) => HGT - PADB - (d / yMax) * (HGT - PADT - PADB);
    const base = HGT - PADB;
    const line = pts.map((p, i) => `${i ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ');
    const areaIn = (a: number, b: number) => {
      const seg = pts.filter((p) => p.x >= a && p.x <= b);
      if (seg.length < 2) return '';
      return `M${sx(seg[0].x).toFixed(1)},${base} ` + seg.map((p) => `L${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ') + ` L${sx(seg[seg.length - 1].x).toFixed(1)},${base} Z`;
    };
    // One fit-time reference-volatility unit below spot in log-return space.
    // The backend currently sources this from trailing 30-day realized vol and
    // uses its configured fallback only when price history is insufficient.
    const referenceWidth = Number.isFinite(dist.sigma_ref_sqrt_tau) && dist.sigma_ref_sqrt_tau > 0
      ? dist.sigma_ref_sqrt_tau
      : null;
    const downsideX = referenceWidth == null ? null : spot * Math.exp(-referenceWidth);
    const downsideMovePct = downsideX == null ? null : (1 - downsideX / spot) * 100;
    const downsideP = downsideX == null ? null : mixCdf(downsideX, dist);
    const pAbove = 1 - mixCdf(spot, dist);

    const raw = [
      { key: 'spot', txt: `SPOT ${kUsd(spot)}`, price: spot, color: 'var(--muted)', dashed: true },
      { key: 'med', txt: `MED ${kUsd(dist.median)}`, price: dist.median, color: 'var(--teal)', dashed: false },
      { key: 'sup', txt: `${density ? 'P05' : 'SUP'} ${kUsd(supPrice)}·${num(supCert * 100, 0)}%`, price: supPrice, color: 'var(--gold)', dashed: false },
      { key: 'res', txt: `${density ? 'P95' : 'RES'} ${kUsd(resPrice)}·${num(resCert * 100, 0)}%`, price: resPrice, color: 'var(--blue)', dashed: false },
    ];
    const markers = raw.map((m) => ({ ...m, px: sx(m.price) })).sort((a, b) => a.px - b.px) as any[];
    let lastPx = -Infinity, row = 0;
    for (const m of markers) { row = m.px - lastPx < 96 ? (row + 1) % 3 : 0; m.row = row; lastPx = m.px; }
    const ticks = niceTicks(lo, hi).map((t) => ({ t, px: sx(t) })).filter((t) => t.px > PADL + 8 && t.px < W - PADR - 8);

    const scenarioArea = invalid ? '' : scenario === 'between' ? areaIn(lower!, upper!)
      : scenario === 'outside' ? `${areaIn(lo, lower!)} ${areaIn(upper!, hi)}`
        : scenario === 'below' || scenario === 'percentile' ? areaIn(lo, threshold!) : areaIn(threshold!, hi);
    return { lo, hi, sx, sy, base, line, markers, ticks, yMax, p05, p95, p25, p75, downsideX, downsideMovePct, downsideP, pAbove, secondary,
      target, lower, upper, threshold, probability, invalid, probes, scenarioArea,
      area90: areaIn(p05, p95), area50: areaIn(p25, p75), areaDownside: density ? areaIn(lo, p05) : downsideX == null ? '' : areaIn(lo, downsideX), areaUpside: areaIn(p75, hi) };
  }, [dist, spot, lvl, density, overlays, scenario, rangeMode, targetInput, lowerInput, upperInput, percentileInput, tradeControl?.low, tradeControl?.high, W]);

  const setChartPrice = (price: number, handle: 'target' | 'lower' | 'upper') => {
    if (!g) return;
    const value = Math.max(0.01, price);
    if (tradeControl) { tradeControl.onPrice(handle, value); return; }
    if (handle === 'lower') setLowerInput(priceInput(Math.min(value, (g.upper ?? value + 1) - 0.01)));
    else if (handle === 'upper') setUpperInput(priceInput(Math.max(value, (g.lower ?? 0) + 0.01)));
    else { setTargetInput(priceInput(value)); if (scenario === 'percentile') setScenario('above'); }
  };

  const onMove = (e: React.MouseEvent) => {
    if (!g || !dist || !svgRef.current) return;
    const r = svgRef.current.getBoundingClientRect();
    const frac = (((e.clientX - r.left) / r.width) * W - PADL) / (W - PADL - PADR);
    const price = g.lo + frac * (g.hi - g.lo);
    if (price <= g.lo || price >= g.hi) { setHover(null); return; }
    setHover({ price, dens: mixPdf(price, dist), surv: 1 - mixCdf(price, dist) });
    if (dragging.current) setChartPrice(price, dragging.current);
  };

  const startDrag = (e: React.PointerEvent<SVGSVGElement>) => {
    if (!g || e.button !== 0) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const price = g.lo + ((((e.clientX - rect.left) / rect.width) * W - PADL) / (W - PADL - PADR)) * (g.hi - g.lo);
    if (price <= g.lo || price >= g.hi) return;
    dragging.current = rangeMode && g.lower != null && g.upper != null ? Math.abs(price - g.lower) < Math.abs(price - g.upper) ? 'lower' : 'upper' : 'target';
    e.currentTarget.setPointerCapture(e.pointerId);
    setChartPrice(price, dragging.current);
  };
  const resetScenario = () => { setTargetInput(null); setLowerInput(null); setUpperInput(null); setPercentileInput('50'); setScenario('above'); };

  const dim = !density && (out?.conviction ?? 1) < 0.4;
  useEffect(() => {
    onQuestionChange?.({ kind: scenario, threshold: g?.threshold ?? null, lower: g?.lower ?? null, upper: g?.upper ?? null, valid: !!g && !g.invalid });
  }, [onQuestionChange, scenario, g?.threshold, g?.lower, g?.upper, g?.invalid]);

  const medPct = dist && spot ? (dist.median / spot - 1) * 100 : null;

  const Cell = ({ k, v, c = 'var(--text)', help }: { k: string; v: string; c?: string; help?: string }) => (
    <div className="distribution-kpi">
      <div style={{ fontSize: 9.5, letterSpacing: 0.7, textTransform: 'uppercase', color: 'var(--muted)' }}>{k}{help && !tradeControl ? <MetricHelpButton metric={help} /> : null}</div>
      <div className="mono" style={{ fontSize: 14, fontWeight: 700, color: c, fontVariantNumeric: 'tabular-nums', marginTop: 1 }}>{v}</div>
    </div>
  );

  return (
    <div ref={container} style={{ opacity: dim ? 0.55 : 1, transition: 'opacity .2s' }}>
      <div className="distribution-context">
        <span>{density ? densityLabel || `${density.strikeCount} strikes · options-implied` : `${out?.n_markets ?? 0} markets`}</span>
        {dim ? <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--gold)', border: '1px solid var(--gold)', borderRadius: 20, padding: '2px 9px' }}>LOW CONFIDENCE</span> : null}
      </div>

      {!g || !dist ? (
        <div className="empty" style={{ height: 220, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>Not enough market data to show this distribution yet</div>
      ) : (
        <>
          <div className={styles.workspace} style={tradeControl ? {display: 'block'} : undefined}>
          {!tradeControl && <fieldset className={styles.explorer}>
            <legend>Explore this distribution</legend>
            <div className={styles.controls}>
              <label>Question<select value={scenario} onChange={(e) => setScenario(e.target.value as Scenario)}>
                <option value="above">Finish above a price</option><option value="below">Finish below a price</option><option value="between">Finish inside a range</option><option value="outside">Finish outside a range</option><option value="percentile">Find a percentile price</option>
              </select></label>
              {rangeMode ? <>
                <label>Lower price (USD)<input type="number" min="0.01" max={Number.MAX_SAFE_INTEGER} step="any" value={lowerInput ?? priceInput(g.p25)} aria-invalid={g.invalid} onChange={(e) => setLowerInput(e.target.value)} /></label>
                <label>Upper price (USD)<input type="number" min="0.01" max={Number.MAX_SAFE_INTEGER} step="any" value={upperInput ?? priceInput(g.p75)} aria-invalid={g.invalid} onChange={(e) => setUpperInput(e.target.value)} /></label>
              </> : scenario === 'percentile' ? <label>Percentile (0.1–99.9)<input type="number" min="0.1" max="99.9" step="0.1" value={percentileInput} aria-invalid={g.invalid} onChange={(e) => setPercentileInput(e.target.value)} /></label>
                : <label>Target price (USD)<input type="number" min="0.01" max={Number.MAX_SAFE_INTEGER} step="any" value={targetInput ?? priceInput(spot!)} aria-invalid={g.invalid} onChange={(e) => setTargetInput(e.target.value)} /></label>}
              <button type="button" className={styles.reset} onClick={resetScenario}>Reset scenario</button>
            </div>
            {g.invalid ? <p role="status" className={styles.error}>{rangeMode ? 'Enter positive prices with the lower price below the upper price.' : scenario === 'percentile' ? 'Enter a percentile from 0.1 to 99.9.' : 'Enter a positive, finite target price.'}</p> : <>
              <div className={styles.sliders}>
                {scenario === 'percentile' ? <input aria-label="Percentile" type="range" min="0.1" max="99.9" step="0.1" value={percentileInput} onChange={(e) => setPercentileInput(e.target.value)} />
                  : (rangeMode ? ['lower', 'upper'] as const : ['target'] as const).map((handle) => <label key={handle}>{rangeMode ? `${handle === 'lower' ? 'Lower' : 'Upper'} bound` : 'Target price'}<input aria-label={`${handle} price slider`} type="range" min={Math.max(0.01, g.lo)} max={g.hi} step="any" value={handle === 'lower' ? g.lower! : handle === 'upper' ? g.upper! : g.threshold!} onChange={(e) => setChartPrice(Number(e.target.value), handle)} /></label>)}
              </div>
              <output className={styles.result} aria-live="polite"><strong>{scenario === 'percentile' ? usd(g.threshold) : `${num(g.probability! * 100, 2)}%`}</strong><span>{scenario === 'percentile' ? `Percentile ${num(Number(percentileInput), 1)} · ${num(g.probability! * 100, 1)}% below this price`
                : rangeMode ? `Probability of finishing ${scenario === 'between' ? 'inside' : 'outside'} ${usd(g.lower)}–${usd(g.upper)}` : `Probability of finishing ${scenario} ${usd(g.threshold)}`}</span></output>
              <p className={styles.hint}>{rangeMode ? `Below range ${num(mixCdf(g.lower!, dist) * 100, 1)}% · Inside ${num((mixCdf(g.upper!, dist) - mixCdf(g.lower!, dist)) * 100, 1)}% · Above range ${num((1 - mixCdf(g.upper!, dist)) * 100, 1)}%`
                : `Below target ${num(mixCdf(g.threshold!, dist) * 100, 1)}% · Above target ${num((1 - mixCdf(g.threshold!, dist)) * 100, 1)}% · ${num((g.threshold! / spot! - 1) * 100, 2)}% from spot`}</p>
            </>}
            <div className={styles.presets}>
              {rangeMode ? <>{[50, 80, 90].map((coverage) => <button type="button" key={coverage} onClick={() => {
                const components = dist.components ?? [{ mu: dist.mu1, sigma: dist.sigma1, weight: dist.lambda }, { mu: dist.mu2, sigma: dist.sigma2, weight: 1 - dist.lambda }];
                const lo = Math.exp(Math.min(...components.map((c) => c.mu - 8 * c.sigma))), hi = Math.exp(Math.max(...components.map((c) => c.mu + 8 * c.sigma)));
                setLowerInput(priceInput(quantile((1 - coverage / 100) / 2, dist, lo, hi))); setUpperInput(priceInput(quantile((1 + coverage / 100) / 2, dist, lo, hi)));
              }}>Central {coverage}%</button>)}</> : <>{[-10, -5, 0, 5, 10].map((move) => <button type="button" key={move} onClick={() => { if (scenario === 'percentile') setScenario('above'); setTargetInput(priceInput(spot! * (1 + move / 100))); }}>{move === 0 ? 'Spot' : `${move > 0 ? '+' : ''}${move}%`}</button>)}<button type="button" onClick={() => { if (scenario === 'percentile') setScenario('above'); setTargetInput(priceInput(dist.median)); }}>Median</button></>}
            </div>
            {expiryChoices.length > 0 && onExpiryChange ? <div className={styles.expiry}><label>Listed expiry<select value={expiryChoices[expiryIndex]?.id} onChange={(e) => onExpiryChange(e.target.value)}>{expiryChoices.map((choice) => <option key={choice.id} value={choice.id}>{choice.label}</option>)}</select></label><input aria-label="Listed expiry slider" type="range" min="0" max={expiryChoices.length - 1} step="1" value={expiryIndex} disabled={expiryChoices.length < 2} onChange={(e) => onExpiryChange(expiryChoices[Number(e.target.value)]!.id)} /></div> : null}
            <p className={styles.hint}>{expiresAt ? `Expiry: ${new Date(expiresAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}. ` : ''}Click the chart to set a target; drag to adjust a line. {onExpiryChange ? 'The time slider selects listed expiries only; targets stay fixed when expiry changes. ' : ''}These are finish-at-expiry probabilities, not touch probabilities.</p>
          </fieldset>}
          <div className={styles.plot}>
          {/* Drift is labelled in σ; downside probability uses a horizon-scaled reference-volatility threshold. */}
          <div className="distribution-kpis">
            <Cell k="Spot" v={usd(spot)} />
            <Cell k="Median" help="median" v={`${usd(dist.median)} ${medPct! >= 0 ? '+' : ''}${num(medPct, 2)}%`} c="var(--teal)" />
            <Cell k="P(> spot)" help="finishAboveSpot" v={`${num(g.pAbove * 100, 1)}%`} c={g.pAbove >= 0.5 ? 'var(--green)' : 'var(--red)'} />
            {tradeControl ? null : density ? <><Cell k="50% range" v={`${kUsd(g.p25)}–${kUsd(g.p75)}`} /><Cell k="90% range" v={`${kUsd(g.p05)}–${kUsd(g.p95)}`} /></> : <><Cell k="Drift" help="drift" v={`${(out?.drift ?? 0) >= 0 ? '+' : ''}${num(out?.drift, 2)}σ`} c={(out?.drift ?? 0) > 0 ? 'var(--green)' : (out?.drift ?? 0) < 0 ? 'var(--red)' : 'var(--muted)'} />
            <Cell
              k={g.downsideMovePct == null ? 'Realized-vol downside P' : `Realized-vol downside P (<-${num(g.downsideMovePct, 1)}%)`}
              help="downsideProbability"
              v={g.downsideP == null ? '—' : g.downsideP > 0 && g.downsideP < 0.001 ? '<0.1%' : `${num(g.downsideP * 100, 1)}%`}
              c={(g.downsideP ?? 0) > 0.1 ? 'var(--red)' : 'var(--muted)'}
            /></>}
          </div>

          <svg ref={svgRef} viewBox={`0 0 ${W} ${HGT}`} width="100%" style={{ display: 'block', height: 320, touchAction: tradeControl ? 'none' : undefined, border: '1px solid var(--line)', borderRadius: '0 0 6px 6px' }}
            preserveAspectRatio="none" role="img" aria-label="Interactive terminal-price probability density with scenario boundaries" onPointerMove={onMove} onPointerDown={startDrag} onPointerUp={() => { dragging.current = null; }} onPointerCancel={() => { dragging.current = null; }} onLostPointerCapture={() => { dragging.current = null; }} onPointerLeave={() => setHover(null)}>
            {/* hairline horizontal grid (item 9); no y labels (item 10); no vertical grid */}
            {[0.33, 0.66, 1].map((f) => (<line key={f} x1={PADL} y1={g.sy(g.yMax * f)} x2={W - PADR} y2={g.sy(g.yMax * f)} stroke="var(--line)" strokeWidth="1" />))}

            {/* CORRECTNESS 4 — nested range fills UNDER the curve (flat, no gradient/glow) */}
            <path d={g.area90} fill={editorial ? '#d8d8d4' : 'var(--teal)'} fillOpacity={editorial ? 0.1 : 0.08} />
            <path d={g.area50} fill={editorial ? '#d8d8d4' : 'var(--teal)'} fillOpacity={editorial ? 0.24 : 0.20} />
            <path d={g.areaDownside} fill="var(--red)" fillOpacity="0.28" />
            {editorial ? <path d={g.areaUpside} fill="var(--blue)" fillOpacity="0.16" /> : null}
            <path d={g.scenarioArea} fill={probeColor} fillOpacity="0.23" />
            {/* flat 2px stroke, no glow (item 5) */}
            <path d={g.line} fill="none" stroke={editorial ? '#f1f1ed' : 'var(--teal)'} strokeWidth="2" strokeLinejoin="round" />
            {overlays.map((overlay) => <path key={overlay.label} d={overlay.points.filter((p) => p.price >= g.lo && p.price <= g.hi).map((p, i) => `${i ? 'L' : 'M'}${g.sx(p.price).toFixed(1)},${g.sy(p.density).toFixed(1)}`).join(' ')} fill="none" stroke={overlay.color} strokeWidth="2" strokeDasharray="6 4" />)}

            {/* range caliper */}
            <g className="mono">
              <line x1={g.sx(g.p25)} y1={g.base + 7} x2={g.sx(g.p75)} y2={g.base + 7} stroke="var(--muted)" strokeWidth="1" />
              <text x={(g.sx(g.p25) + g.sx(g.p75)) / 2} y={g.base + 18} fill="var(--muted)" fontSize="8.5" textAnchor="middle">50%</text>
            </g>

            {/* markers — terse mono chips (item 8) */}
            {g.markers.map((m: any) => {
              const chipY = PADT - 14 - m.row * 15, half = (m.txt.length * 3.05) + 5;
              const cx = Math.max(PADL + half, Math.min(W - PADR - half, m.px));
              return (
                <g key={m.key} className="mono">
                  <line x1={m.px} y1={chipY + 11} x2={m.px} y2={g.base} stroke={m.color} strokeWidth="1.2" strokeDasharray={m.dashed ? '3 3' : undefined} opacity={0.85} />
                  <rect x={cx - half} y={chipY} width={half * 2} height="12.5" rx="2.5" fill="#0a0b0d" stroke={m.color} strokeOpacity="0.5" strokeWidth="0.8" />
                  <text x={cx} y={chipY + 9} fill={m.color} fontSize="8.5" fontWeight={700} textAnchor="middle">{m.txt}</text>
                </g>
              );
            })}
            {g.probes.map((probe) => {
              const px = g.sx(probe.price), label = `${probe.label} ${kUsd(probe.price)}`;
              const half = label.length * 3.05 + 6, cx = Math.max(PADL + half, Math.min(W - PADR - half, px));
              return <g key={probe.key} className="mono"><line x1={px} y1={PADT} x2={px} y2={g.base} stroke={probeColor} strokeWidth="2" strokeDasharray="5 3" /><circle cx={px} cy={g.sy(mixPdf(probe.price, dist))} r="4" fill={probeColor} /><rect x={cx - half} y={g.base - 17} width={half * 2} height="14" rx="2" fill="#0a0b0d" stroke={probeColor} /><text x={cx} y={g.base - 7} textAnchor="middle" fill={probeColor} fontSize="9">{label}</text></g>;
            })}

            {/* price axis (sparse x-ticks only) */}
            <line x1={PADL} y1={g.base} x2={W - PADR} y2={g.base} stroke="var(--line)" strokeWidth="1" />
            {g.ticks.map((t) => (<g key={t.t}><line x1={t.px} y1={g.base} x2={t.px} y2={g.base + 3} stroke="var(--muted)" strokeWidth="1" /><text x={t.px} y={HGT - 4} fill="var(--muted)" fontSize="9" textAnchor="middle" className="mono">{usd(t.t)}</text></g>))}

            {/* CORRECTNESS/INTERACT 11 — crosshair + P(≥ price) */}
            {hover ? (() => {
              const hx = g.sx(hover.price), hy = g.sy(hover.dens);
              const bw = 118, left = hx > W - bw - 18, bx = left ? hx - bw - 8 : hx + 8;
              return (
                <g className="mono">
                  <line x1={hx} y1={PADT - 4} x2={hx} y2={g.base} stroke="var(--text)" strokeWidth="1" strokeDasharray="2 3" opacity="0.45" />
                  <circle cx={hx} cy={hy} r="3" fill="var(--teal)" stroke="#000" strokeWidth="1" />
                  <g transform={`translate(${bx},${PADT + 4})`}>
                    <rect width={bw} height="38" rx="4" fill="#0a0b0def" stroke="var(--line)" />
                    <text x="8" y="16" fill="var(--text)" fontSize="11" fontWeight="700">{usd(hover.price)}</text>
                    <text x="8" y="30" fill="var(--green)" fontSize="10">P(≥) {num(hover.surv * 100, 1)}%</text>
                  </g>
                </g>
              );
            })() : null}
          </svg>

          <div className="sticker mono" style={{ marginTop: 6, display: 'flex', gap: 14, flexWrap: 'wrap' }}>
            <span><span style={{ color: editorial ? '#d8d8d4' : 'var(--teal)' }}>▉</span> 50% range {kUsd(g.p25)}–{kUsd(g.p75)}</span>
            <span style={{ opacity: 0.7 }}><span style={{ color: editorial ? '#d8d8d4' : 'var(--teal)' }}>▂</span> 90% {kUsd(g.p05)}–{kUsd(g.p95)}</span>
            <span><span style={{ color: 'var(--red)' }}>▉</span> {density ? <>Lower 5% tail &lt;{kUsd(g.p05)}</> : <>1σ realized-vol downside {g.downsideX == null ? 'unavailable' : <>&lt;{kUsd(g.downsideX)}</>}</>}</span>
            <span style={{ marginLeft: 'auto' }}>{!density ? <>skew {(out?.skew5 ?? 0) >= 0 ? '+' : ''}{num((out?.skew5 ?? 0) * 100, 1)}pp · </> : null}hover for P(≥ price)</span>
          </div>
          {showDiagnostics && out?.fit_diagnostics ? <div className="fit-diagnostics">
            <span><b>Effective N</b> {num(out.fit_diagnostics.effectiveMarkets, 1)} / {out.n_markets ?? 0}</span>
            <span><b>Weight HHI</b> {num(out.fit_diagnostics.weightHhi, 3)}</span>
            <span><b>Max residual</b> {num(out.fit_diagnostics.maxAbsResidual * 100, 1)}pp</span>
            <span className={out.fit_diagnostics.boundaryFlags.length ? 'gold' : ''}><b>Parameter bounds</b> {out.fit_diagnostics.boundaryFlags.length ? out.fit_diagnostics.boundaryFlags.join(', ') : 'none'}</span>
            {out.fit_diagnostics.constraintKinds ? <span><b>Constraint mix</b> {Object.entries(out.fit_diagnostics.constraintKinds).map(([kind, count]) => `${kind.toLowerCase()}: ${count}`).join(' · ')}</span> : null}
          </div> : null}
          {showDiagnostics && g.secondary.length ? (
            <div className="sticker" style={{ marginTop: 4 }}>
              Out-of-mass levels (secondary, beyond 95% range): {g.secondary.map((l: any) => `${l.side} ${kUsd(l.price)}·${num(l.certainty * 100, 0)}%`).join(' · ')}
            </div>
          ) : null}
          </div>
          </div>
        </>
      )}
    </div>
  );
}
