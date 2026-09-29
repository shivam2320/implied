'use client';
import { useMemo, useState } from 'react';
import { num, usd } from '@/lib/format';

type Mode = 'terminal' | 'barrier' | 'ranges' | 'directional' | 'all';
type Pair = { strike: number; terminalAbove?: any; terminalBelow?: any; touchUp?: any; touchDown?: any; rawTerminalAbove?: number; rawTerminalBelow?: number; fittedTerminalAbove?: number; fittedTerminalBelow?: number; snapshotInput?: any };

const exactExpiryLabel = (v: string) => new Date(v).toLocaleString(undefined, {
  month: 'short', day: 'numeric', year: '2-digit', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
});
const shortMoney = (v = 0) => v >= 1e6 ? '$' + num(v / 1e6, 1) + 'm' : v >= 1e3 ? '$' + num(v / 1e3, 0) + 'k' : usd(v);
const marketProbability = (m: any): number | undefined => m?.executable_quote?.midpoint ?? m?.probability;
const marketDepth = (m: any): number => m?.executable_quote?.depth_within_1c_usd ?? 0;
const quality = (m: any) => marketDepth(m) + Math.sqrt(m?.volume_usd || 0);
const best = (rows: any[]) => [...rows].sort((a, b) => quality(b) - quality(a))[0];
const basis = (m: any): 'terminal' | 'touch' | null => {
  if (m?.structure?.basis === 'terminal' || m?.structure?.basis === 'touch') return m.structure.basis;
  return null;
};
const timeLabel = (v?: string | null) => v ? new Date(v).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
const ageLabel = (v?: string | null) => {
  if (!v) return 'unknown age';
  const seconds = Math.max(0, Math.round((Date.now() - new Date(v).getTime()) / 1000));
  if (seconds < 120) return `${seconds}s old`;
  if (seconds < 7200) return `${Math.round(seconds / 60)}m old`;
  return `${num(seconds / 3600, 1)}h old`;
};
function erf(x: number) { const t = 1 / (1 + .3275911 * Math.abs(x)); const y = 1 - (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - .284496736) * t + .254829592) * t * Math.exp(-x * x); return x >= 0 ? y : -y; }
const normalCdf = (z: number) => .5 * (1 + erf(z / Math.SQRT2));
function fittedAbove(strike: number, distribution: any): number | undefined {
  const p = distribution?.distribution?.params;
  if (!p || !['mu1', 'sigma1', 'mu2', 'sigma2', 'lambda'].every((key) => Number.isFinite(p[key]))) return undefined;
  const cdf = p.lambda * normalCdf((Math.log(strike) - p.mu1) / p.sigma1) + (1 - p.lambda) * normalCdf((Math.log(strike) - p.mu2) / p.sigma2);
  return 1 - cdf;
}

// Pool-adjacent-violators fit constrained so P(close above strike) cannot rise
// as the strike rises. Raw market prices stay visible alongside this fit.
function monotonicFit(values: number[], weights: number[]): number[] {
  const blocks = values.map((value, i) => ({ from: i, to: i, weight: weights[i] || 1, sum: value * (weights[i] || 1) }));
  for (let i = 1; i < blocks.length;) {
    const prev = blocks[i - 1]!, cur = blocks[i]!;
    if (prev.sum / prev.weight >= cur.sum / cur.weight) { i += 1; continue; }
    prev.to = cur.to; prev.sum += cur.sum; prev.weight += cur.weight; blocks.splice(i, 1);
    if (i > 1) i -= 1;
  }
  const out = new Array(values.length).fill(0);
  for (const b of blocks) for (let i = b.from; i <= b.to; i += 1) out[i] = b.sum / b.weight;
  return out;
}

export default function PredictionMarketChain({ markets, spot, expiresAt, provenance, distribution }: { markets: any[]; spot?: number | null; expiresAt?: string | null; provenance?: any; distribution?: any }) {
  const [mode, setMode] = useState<Mode>('terminal');
  const [detail, setDetail] = useState<any>(null);
  const typed = useMemo(() => (markets || []).filter((m) => {
    if (mode === 'terminal') return m.market_type === 'HIT_PRICE' && m.structure?.basis === 'terminal' && Number.isFinite(m.structure?.strike);
    if (mode === 'barrier') return m.market_type === 'HIT_PRICE' && m.structure?.basis === 'touch' && Number.isFinite(m.structure?.strike);
    if (mode === 'ranges') return m.market_type === 'PRICE_RANGE';
    if (mode === 'directional') return m.market_type === 'UP_DOWN';
    return true;
  }), [markets, mode]);
  const series = useMemo(() => {
    const grouped = new Map<string, any[]>();
    for (const m of typed) if (m.expires_at) grouped.set(m.expires_at, [...(grouped.get(m.expires_at) || []), m]);
    return [...grouped].map(([key, rows]) => ({
      key, rows, count: rows.length,
      liquidity: rows.reduce((sum, m) => sum + marketDepth(m), 0),
      volume: rows.reduce((sum, m) => sum + (m.volume_usd || 0), 0),
    })).sort((a, b) => new Date(a.key).getTime() - new Date(b.key).getTime());
  }, [typed]);
  const selected = series.find((s) => expiresAt && new Date(s.key).getTime() === new Date(expiresAt).getTime());
  const scoped = selected?.rows || [];
  const pairs = useMemo(() => {
    if (mode !== 'terminal' && mode !== 'barrier') return [] as Pair[];
    const strikes = [...new Set(scoped.map((m) => Number(m.structure.strike)))].sort((a, b) => a - b);
    const out = strikes.map((strike) => {
      const atStrike = scoped.filter((m) => Number(m.structure.strike) === strike);
      const terminalAbove = best(atStrike.filter((m) => basis(m) === 'terminal' && m.structure.comparator === 'gte'));
      const terminalBelow = best(atStrike.filter((m) => basis(m) === 'terminal' && m.structure.comparator === 'lte'));
      const touchUp = best(atStrike.filter((m) => basis(m) === 'touch' && m.structure.comparator === 'gte'));
      const touchDown = best(atStrike.filter((m) => basis(m) === 'touch' && m.structure.comparator === 'lte'));
      const snapshotInput = [...atStrike]
        .filter((m) => m.selected_fit_input)
        .sort((a, b) => (b.selected_fit_input.weight || 0) - (a.selected_fit_input.weight || 0))[0]?.selected_fit_input;
      const aboveP = marketProbability(terminalAbove);
      const belowP = marketProbability(terminalBelow);
      const rawTerminalAbove = aboveP ?? (belowP == null ? undefined : 1 - belowP);
      const rawTerminalBelow = belowP ?? (aboveP == null ? undefined : 1 - aboveP);
      return { strike, terminalAbove, terminalBelow, touchUp, touchDown, rawTerminalAbove, rawTerminalBelow, snapshotInput };
    });
    const terminal = out.filter((p) => Number.isFinite(p.rawTerminalAbove));
    const fitted = monotonicFit(terminal.map((p) => p.rawTerminalAbove!), terminal.map((p) => Math.max(1, Math.log1p((p.terminalAbove || p.terminalBelow)?.liquidity_usd || 0))));
    const fittedByStrike = new Map(terminal.map((p, i) => [p.strike, fitted[i]]));
    return out.map((p) => {
      const fittedTerminalAbove = fittedAbove(p.strike, distribution) ?? fittedByStrike.get(p.strike);
      return {
        ...p,
        fittedTerminalAbove,
        fittedTerminalBelow: fittedTerminalAbove == null ? undefined : 1 - fittedTerminalAbove,
      };
    });
  }, [scoped, mode, distribution]);

  const rows = [...scoped].sort((a, b) => quality(b) - quality(a));
  const prob = (value: number, kind: 'market' | 'derived' | 'canonical fit', side: 'up' | 'down') => <td className={`mono chain-prob ${side}`}>
    <b>{num(value * 100, 1)}%</b><small>{kind}</small>
  </td>;
  const optionalProb = (value: number | undefined, kind: 'market' | 'derived' | 'canonical fit', side: 'up' | 'down') => value == null ? <td className="mono muted">—</td> : prob(value, kind, side);
  const terminalCount = pairs.filter((p) => p.rawTerminalAbove != null).length;
  const touchCount = pairs.filter((p) => p.touchUp || p.touchDown).length;

  return <div>
    <div className="chain-controls">
      <div className="segmented">{(['terminal', 'barrier', 'ranges', 'directional', 'all'] as Mode[]).map((m) => <button key={m} className={mode === m ? 'on' : ''} onClick={() => { setMode(m); setDetail(null); }}>{m}</button>)}</div>
      <span className="sticker">{expiresAt ? exactExpiryLabel(expiresAt) : 'choose a global exact settlement above'}</span>
      <span className="sticker">{mode === 'terminal' || mode === 'barrier' ? `${pairs.length} thresholds` : `${scoped.length} contracts`} · spot {usd(spot)}</span>
    </div>
    {selected && <div className="chain-series-note">Exact settlement series: <b>{exactExpiryLabel(selected.key)}</b> · depth within ±1¢ {shortMoney(selected.liquidity)} · volume {shortMoney(selected.volume)}{mode === 'terminal' || mode === 'barrier' ? ` · ${terminalCount} terminal thresholds · ${touchCount} barrier thresholds` : ''}</div>}
    {selected && <div className="chain-series-note">
      <span className="provenance observed">current books</span> Each quote carries its own CLOB timestamp and is not silently treated as the fitted snapshot input.
      {' '}<span className="provenance fitted">fit snapshot</span> {provenance?.fit_observed_at ? timeLabel(provenance.fit_observed_at) : 'provenance unavailable'} · {provenance?.fit_input_provenance?.constraint_count ?? 0} persisted constraints.
    </div>}
    {!selected ? <div className="empty">No {mode} contracts share the globally selected exact settlement</div> : <div className="chain-scroll">
      {mode === 'terminal' || mode === 'barrier' ? <table className="chain-table"><thead><tr><th className="down">P(touch ≤ K)</th><th colSpan={2} className="down">Terminal P(≤ K)</th><th>Threshold</th><th colSpan={2} className="green">Terminal P(&gt; K)</th><th className="green">P(touch ≥ K)</th><th colSpan={4}>Quote provenance &amp; quality</th></tr><tr><th>Raw barrier</th><th>Raw / complement</th><th>Canonical fit</th><th>Price / spot</th><th>Canonical fit</th><th>Raw / complement</th><th>Raw barrier</th><th>Liquidity</th><th>Volume</th><th>Current quote</th><th>Fit snapshot input</th></tr></thead><tbody>{pairs.map((p) => {
        const source = best([p.terminalAbove, p.terminalBelow, p.touchUp, p.touchDown].filter(Boolean));
        const dist = spot ? (p.strike / spot - 1) * 100 : null;
        const thin = marketDepth(source) < 1_000;
        const inactive = (source?.volume_usd || 0) <= 0;
        return <tr key={p.strike} className={(thin ? 'chain-thin ' : '') + 'click'} onClick={() => setDetail(source)}>
          {optionalProb(marketProbability(p.touchDown), 'market', 'down')}
          {optionalProb(p.rawTerminalBelow, p.terminalBelow ? 'market' : 'derived', 'down')}
          {optionalProb(p.fittedTerminalBelow, 'canonical fit', 'down')}
          <td className="strike"><b>{usd(p.strike)}</b><small className={dist != null && dist >= 0 ? 'green' : 'red'}>{dist == null ? '' : `${dist >= 0 ? '+' : ''}${num(dist, 1)}%`}</small></td>
          {optionalProb(p.fittedTerminalAbove, 'canonical fit', 'up')}
          {optionalProb(p.rawTerminalAbove, p.terminalAbove ? 'market' : 'derived', 'up')}
          {optionalProb(marketProbability(p.touchUp), 'market', 'up')}
          <td className="mono muted">{source?.executable_quote ? shortMoney(marketDepth(source)) : '—'}{thin && <small className="quality-warn">no/thin book</small>}</td>
          <td className="mono muted">{shortMoney(source?.volume_usd)}{inactive && <small className="quality-warn">inactive</small>}</td>
          <td className="mono muted">{timeLabel(source?.executable_quote?.observed_at)}<small>{ageLabel(source?.executable_quote?.observed_at)}</small></td>
          <td className="mono muted">{p.snapshotInput ? `${num(p.snapshotInput.fit_probability_debiased * 100, 1)}%` : '—'}<small>{p.snapshotInput ? `${p.snapshotInput.kind} · w ${num(p.snapshotInput.weight, 3)}` : 'not used / unavailable'}</small></td>
        </tr>;
      })}</tbody></table>
      : <table><thead><tr><th>Market</th><th>Type</th><th>CLOB mid</th><th>Bid / ask</th><th>Depth ±1¢</th><th>Current quote</th><th>Fit input</th><th>Volume</th><th>Exact settlement</th></tr></thead><tbody>{rows.map((m) => {
        const q = m.executable_quote;
        const fit = m.selected_fit_input;
        return <tr key={m.id} className="click" onClick={() => setDetail(m)}><td style={{ textAlign: 'left', whiteSpace: 'normal', minWidth: 260 }}>{m.title}</td><td>{m.market_type}<small>{m.structure?.basis || 'semantics unavailable'}</small></td><td className="mono">{q ? num(q.midpoint * 100, 1) + '%' : '—'}</td><td className="mono">{q ? `${num(q.best_bid * 100, 1)} / ${num(q.best_ask * 100, 1)}` : '—'}</td><td className="mono">{q ? shortMoney(q.depth_within_1c_usd) : '—'}</td><td className="mono">{timeLabel(q?.observed_at)}<small>{ageLabel(q?.observed_at)}</small></td><td className="mono">{fit ? `${num(fit.fit_probability_debiased * 100, 1)}%` : '—'}<small>{fit ? `${fit.kind} · ${timeLabel(fit.quote_observed_at)}` : 'not used / unavailable'}</small></td><td className="mono">{shortMoney(m.volume_usd)}</td><td>{m.expires_at ? exactExpiryLabel(m.expires_at) : '—'}</td></tr>;
      })}</tbody></table>}
    </div>}
    {(mode === 'terminal' || mode === 'barrier') && <div className="chain-footnote"><b>Barrier</b> means the price touches a threshold at any time before expiry. <b>Terminal</b> means the settlement price finishes beyond it. Only terminal binary outcomes are complemented. The canonical fit is read from the selected fitted CDF; touch odds are never presented as terminal odds.</div>}
    {detail ? <aside className="contract-drawer" aria-label="Contract details">
      <button className="drawer-close" onClick={() => setDetail(null)} aria-label="Close contract details">×</button>
      <div className="section-label">CONTRACT DETAIL</div><h4>{detail.question || detail.title}</h4>
      <dl>
        <div><dt>Semantics</dt><dd>{detail.structure?.basis || detail.market_type || 'unavailable'} · {detail.structure?.comparator || '—'} {Number.isFinite(detail.structure?.strike) ? usd(detail.structure.strike) : ''}</dd></div>
        <div><dt>Resolution rules</dt><dd>Full rule text is unavailable in the canonical dashboard bundle; no rule is inferred.</dd></div>
        <div><dt>Exact settlement</dt><dd>{detail.expires_at ? exactExpiryLabel(detail.expires_at) : 'unavailable'}</dd></div>
        <div><dt>Reference source</dt><dd>{detail.provenance?.resolution_reference?.source || 'unavailable'}</dd></div>
        <div><dt>Current book</dt><dd>{detail.executable_quote ? `${num(detail.executable_quote.best_bid * 100, 1)} / ${num(detail.executable_quote.best_ask * 100, 1)} · ${ageLabel(detail.executable_quote.observed_at)}` : 'No executable two-sided book'}</dd></div>
        <div><dt>Fit input</dt><dd>{detail.selected_fit_input ? `${num(detail.selected_fit_input.fit_probability_debiased * 100, 1)}% · weight ${num(detail.selected_fit_input.weight, 3)} · ${timeLabel(detail.selected_fit_input.quote_observed_at)}` : 'Excluded or no persisted fit input'}</dd></div>
        <div><dt>Fit status</dt><dd>{detail.selected_fit_input ? 'Included in selected snapshot' : 'Not included in selected snapshot'}</dd></div>
      </dl>
      <div className="chain-footnote">Current quotes and historical fit inputs are displayed separately. Historical probability series are not included in the canonical dashboard bundle.</div>
    </aside> : null}
  </div>;
}
