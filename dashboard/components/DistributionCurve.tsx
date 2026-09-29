'use client';
import { useMemo, useRef, useState } from 'react';
import { usd, num } from '@/lib/format';

// The HERO — the fitted two-regime log-normal mixture as a quant instrument.
// Every marker and % is read off THIS fitted object (PDF + CDF client-side), so the
// chart never contradicts its own support/resistance. No charting dependency.

type Dist = { mu1: number; sigma1: number; mu2: number; sigma2: number; lambda: number; median: number; sigma_mix: number; sigma_ref_sqrt_tau: number };
type Bucket = { bucket: string; series_id?: string | null; expires_at?: string | null; ts?: string; n_markets?: number; input_provenance?: { source: string; observed_at: string; constraint_count: number; constraints: Array<{ quote_observed_at?: string | null }> }; fit_diagnostics?: { modelFamily?: string; effectiveMarkets: number; weightHhi: number; maxAbsResidual: number; boundaryFlags: string[]; constraintKinds?: Record<string, number> } | null; distribution: Dist & { model_family?: string; model_version?: string } | null; drift: number | null; skew5: number | null; label: string | null; conviction: number };
type KeyLevel = { price: number; certainty: number; strength: string };

const SQRT2PI = Math.sqrt(2 * Math.PI);
const lnPdf = (x: number, mu: number, s: number) => (x <= 0 ? 0 : Math.exp(-0.5 * ((Math.log(x) - mu) / s) ** 2) / (x * s * SQRT2PI));
const mixPdf = (x: number, d: Dist) => d.lambda * lnPdf(x, d.mu1, d.sigma1) + (1 - d.lambda) * lnPdf(x, d.mu2, d.sigma2);
function erf(x: number): number {
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x >= 0 ? y : -y;
}
const nCdf = (z: number) => 0.5 * (1 + erf(z / Math.SQRT2));
const mixCdf = (x: number, d: Dist) => (x <= 0 ? 0 : d.lambda * nCdf((Math.log(x) - d.mu1) / d.sigma1) + (1 - d.lambda) * nCdf((Math.log(x) - d.mu2) / d.sigma2));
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

const W = 760, HGT = 320, PADL = 16, PADR = 16, PADT = 48, PADB = 28;

export default function DistributionCurve({ v2, snapshot }: { v2: any; snapshot?: any }) {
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
  const spot: number | null = snapshot?.spot ?? v2?.spot ?? null;
  const headlineId: string = canonical?.series_id || v2?.headline?.series_id || '';
  const active = (series.some((s) => s.series_id === headlineId) ? headlineId : '') || series[0]?.series_id || '';
  const out = series.find((s) => s.series_id === active) || series[0];
  const levelsMatch = v2?.headline?.series_id === out?.series_id && v2?.ts === out?.ts;
  const lvl = levelsMatch ? levels.find((l) => l.bucket === out?.bucket) : null;
  const dist = out?.distribution || null;
  const settlement = out?.expires_at ? new Date(out.expires_at) : null;
  const settlementLabel = settlement ? settlement.toLocaleString([], { month: 'short', day: 'numeric', year: '2-digit', hour: '2-digit', minute: '2-digit' }) : 'unknown settlement';
  const inputQuotes = out?.input_provenance?.constraints?.map((constraint) => constraint.quote_observed_at).filter((value): value is string => !!value) ?? [];
  const quoteTimes = inputQuotes.map((value) => new Date(value).getTime()).filter(Number.isFinite);
  const quoteRange = quoteTimes.length
    ? `${new Date(Math.min(...quoteTimes)).toLocaleTimeString()}–${new Date(Math.max(...quoteTimes)).toLocaleTimeString()}`
    : 'quote timestamps unavailable';
  const fitObservedAt = out?.ts || out?.input_provenance?.observed_at || v2?.ts || null;
  const spotProvenance = snapshot?.provenance?.spot_reference ?? v2?.spot_provenance;

  const svgRef = useRef<SVGSVGElement>(null);
  const [hover, setHover] = useState<{ price: number; dens: number; surv: number } | null>(null);

  const g = useMemo(() => {
    if (!dist || !spot || spot <= 0) return null;
    const wideLo = Math.exp(Math.min(dist.mu1 - 6 * dist.sigma1, dist.mu2 - 6 * dist.sigma2));
    const wideHi = Math.exp(Math.max(dist.mu1 + 6 * dist.sigma1, dist.mu2 + 6 * dist.sigma2));
    const q = (p: number) => quantile(p, dist, wideLo, wideHi);
    const p01 = q(0.01), p99 = q(0.99), p025 = q(0.025), p975 = q(0.975), p05 = q(0.05), p95 = q(0.95), p25 = q(0.25), p75 = q(0.75);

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
    const pad = (hi - lo) * 0.05; lo -= pad; hi += pad;

    const N = 240;
    const pts: Array<{ x: number; y: number }> = [];
    let yMax = 0;
    for (let i = 0; i <= N; i++) { const x = lo + ((hi - lo) * i) / N; const y = mixPdf(x, dist); pts.push({ x, y }); if (y > yMax) yMax = y; }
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
      { key: 'sup', txt: `SUP ${kUsd(supPrice)}·${num(supCert * 100, 0)}%`, price: supPrice, color: 'var(--gold)', dashed: false },
      { key: 'res', txt: `RES ${kUsd(resPrice)}·${num(resCert * 100, 0)}%`, price: resPrice, color: 'var(--blue)', dashed: false },
    ];
    const markers = raw.map((m) => ({ ...m, px: sx(m.price) })).sort((a, b) => a.px - b.px) as any[];
    let lastPx = -Infinity, row = 0;
    for (const m of markers) { row = m.px - lastPx < 96 ? (row + 1) % 3 : 0; m.row = row; lastPx = m.px; }
    const ticks = niceTicks(lo, hi).map((t) => ({ t, px: sx(t) })).filter((t) => t.px > PADL + 8 && t.px < W - PADR - 8);

    return { lo, hi, sx, sy, base, line, markers, ticks, yMax, p05, p95, p25, p75, downsideX, downsideMovePct, downsideP, pAbove, secondary,
      area90: areaIn(p05, p95), area50: areaIn(p25, p75), areaDownside: downsideX == null ? '' : areaIn(lo, downsideX) };
  }, [dist, spot, lvl]);

  const onMove = (e: React.MouseEvent) => {
    if (!g || !dist || !svgRef.current) return;
    const r = svgRef.current.getBoundingClientRect();
    const frac = (((e.clientX - r.left) / r.width) * W - PADL) / (W - PADL - PADR);
    const price = g.lo + frac * (g.hi - g.lo);
    if (price <= g.lo || price >= g.hi) { setHover(null); return; }
    setHover({ price, dens: mixPdf(price, dist), surv: 1 - mixCdf(price, dist) });
  };

  const dim = (out?.conviction ?? 1) < 0.4;
  const medPct = dist && spot ? (dist.median / spot - 1) * 100 : null;

  const Cell = ({ k, v, c = 'var(--text)' }: { k: string; v: string; c?: string }) => (
    <div className="distribution-kpi">
      <div style={{ fontSize: 9.5, letterSpacing: 0.7, textTransform: 'uppercase', color: 'var(--muted)' }}>{k}</div>
      <div className="mono" style={{ fontSize: 14, fontWeight: 700, color: c, fontVariantNumeric: 'tabular-nums', marginTop: 1 }}>{v}</div>
    </div>
  );

  return (
    <div style={{ opacity: dim ? 0.55 : 1, transition: 'opacity .2s' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 10, flexWrap: 'wrap' }}>
        <span className="provenance fitted">exact series</span>
        <span className="series-select">{settlementLabel} · {out?.bucket} · {out?.n_markets ?? 0} markets</span>
        {dim ? <span style={{ fontSize: 10, fontWeight: 700, color: 'var(--gold)', border: '1px solid var(--gold)', borderRadius: 20, padding: '2px 9px' }}>LOW CONFIDENCE</span> : null}
        <div className="sticker mono" style={{ marginLeft: 'auto' }}>settles {settlementLabel} · {out?.bucket} · μσλ</div>
      </div>
      <div className="chain-series-note" style={{ marginBottom: 10 }}>
        <span className="provenance fitted">fitted snapshot</span> {fitObservedAt ? new Date(fitObservedAt).toLocaleString() : 'timestamp unavailable'} · {out?.input_provenance?.constraint_count ?? out?.n_markets ?? 0} persisted CLOB constraints · input quotes {quoteRange}
        {' '}<span className="provenance observed">spot</span> {spotProvenance?.source || 'source unavailable'}{spotProvenance?.observed_at ? ` at ${new Date(spotProvenance.observed_at).toLocaleString()}` : ''}
        {' '}<span className="provenance derived">model</span> {out?.distribution?.model_version || 'version unavailable'} · {out?.fit_diagnostics?.modelFamily || out?.distribution?.model_family || 'family unavailable'}
      </div>

      {!g || !dist ? (
        <div className="empty" style={{ height: 220, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>No exact-settlement distribution has at least five usable constraints yet</div>
      ) : (
        <>
          {/* Drift is labelled in σ; downside probability uses a horizon-scaled reference-volatility threshold. */}
          <div className="distribution-kpis">
            <Cell k="Spot" v={usd(spot)} />
            <Cell k="Median" v={`${usd(dist.median)} ${medPct! >= 0 ? '+' : ''}${num(medPct, 2)}%`} c="var(--teal)" />
            <Cell k="P(> spot)" v={`${num(g.pAbove * 100, 1)}%`} c={g.pAbove >= 0.5 ? 'var(--green)' : 'var(--red)'} />
            <Cell k="Drift" v={`${(out?.drift ?? 0) >= 0 ? '+' : ''}${num(out?.drift, 2)}σ`} c={(out?.drift ?? 0) > 0 ? 'var(--green)' : (out?.drift ?? 0) < 0 ? 'var(--red)' : 'var(--muted)'} />
            <Cell
              k={g.downsideMovePct == null ? '1σ downside P' : `1σ downside P (<-${num(g.downsideMovePct, 1)}%)`}
              v={g.downsideP == null ? '—' : g.downsideP > 0 && g.downsideP < 0.001 ? '<0.1%' : `${num(g.downsideP * 100, 1)}%`}
              c={(g.downsideP ?? 0) > 0.1 ? 'var(--red)' : 'var(--muted)'}
            />
          </div>

          <svg ref={svgRef} viewBox={`0 0 ${W} ${HGT}`} width="100%" style={{ display: 'block', height: 320, border: '1px solid var(--line)', borderRadius: '0 0 6px 6px' }}
            preserveAspectRatio="none" onMouseMove={onMove} onMouseLeave={() => setHover(null)}>
            {/* hairline horizontal grid (item 9); no y labels (item 10); no vertical grid */}
            {[0.33, 0.66, 1].map((f) => (<line key={f} x1={PADL} y1={g.sy(g.yMax * f)} x2={W - PADR} y2={g.sy(g.yMax * f)} stroke="var(--line)" strokeWidth="1" />))}

            {/* CORRECTNESS 4 — nested range fills UNDER the curve (flat, no gradient/glow) */}
            <path d={g.area90} fill="var(--teal)" fillOpacity="0.08" />
            <path d={g.area50} fill="var(--teal)" fillOpacity="0.20" />
            <path d={g.areaDownside} fill="var(--red)" fillOpacity="0.28" />
            {/* flat 2px stroke, no glow (item 5) */}
            <path d={g.line} fill="none" stroke="var(--teal)" strokeWidth="2" strokeLinejoin="round" />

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
            <span><span style={{ color: 'var(--teal)' }}>▉</span> 50% range {kUsd(g.p25)}–{kUsd(g.p75)}</span>
            <span style={{ opacity: 0.7 }}><span style={{ color: 'var(--teal)' }}>▂</span> 90% {kUsd(g.p05)}–{kUsd(g.p95)}</span>
            <span><span style={{ color: 'var(--red)' }}>▉</span> 1σ reference downside {g.downsideX == null ? 'unavailable' : <>&lt;{kUsd(g.downsideX)}</>}</span>
            <span style={{ marginLeft: 'auto' }}>skew {(out?.skew5 ?? 0) >= 0 ? '+' : ''}{num((out?.skew5 ?? 0) * 100, 1)}pp · hover for P(≥ price)</span>
          </div>
          {out?.fit_diagnostics ? <div className="fit-diagnostics">
            <span><b>Effective N</b> {num(out.fit_diagnostics.effectiveMarkets, 1)} / {out.n_markets ?? 0}</span>
            <span><b>Weight HHI</b> {num(out.fit_diagnostics.weightHhi, 3)}</span>
            <span><b>Max residual</b> {num(out.fit_diagnostics.maxAbsResidual * 100, 1)}pp</span>
            <span className={out.fit_diagnostics.boundaryFlags.length ? 'gold' : ''}><b>Parameter bounds</b> {out.fit_diagnostics.boundaryFlags.length ? out.fit_diagnostics.boundaryFlags.join(', ') : 'none'}</span>
            {out.fit_diagnostics.constraintKinds ? <span><b>Constraint mix</b> {Object.entries(out.fit_diagnostics.constraintKinds).map(([kind, count]) => `${kind.toLowerCase()}: ${count}`).join(' · ')}</span> : null}
          </div> : null}
          {g.secondary.length ? (
            <div className="sticker" style={{ marginTop: 4 }}>
              Out-of-mass levels (secondary, beyond 95% range): {g.secondary.map((l: any) => `${l.side} ${kUsd(l.price)}·${num(l.certainty * 100, 0)}%`).join(' · ')}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}
