// Pure HTML-string renderers for each panel, ported from the static dashboard.
// They take already-fetched data and return markup injected via dangerouslySetInnerHTML.
import { num, usd, pct, cls, sigClass, hz, band } from './format';

const EMPTY = '<div class="empty">No data yet</div>';

// Colour helper for a bullish/bearish label.
const leanColor = (l: any) => (sigClass(l) === 'up' ? 'green' : sigClass(l) === 'down' ? 'red' : '');

// The v2 (fitted-distribution) volatility for the headline bucket — the SINGLE flow
// source, so the snapshot strip and the Flow panel never disagree (Part 0 / item 2).
// Returns null when v2 hasn't produced a bucket yet → callers fall back to classic.
function v2Flow(v2: any): { score: number; label: string; state: string } | null {
  const vols = v2?.volatility;
  if (!Array.isArray(vols)) return null;
  const hb = v2?.headline?.bucket;
  const p = vols.find((b: any) => b.bucket === hb && b.flow_score != null) ?? vols.find((b: any) => b.flow_score != null);
  return p ? { score: p.flow_score, label: p.flow_label, state: p.flow_state } : null;
}
const flowStateColor = (st: string) => (st === 'Expansion' ? 'gold' : st === 'Compression' ? 'blue' : 'green');

export function renderSnapshotChips(a: string, d: any, ds?: any, dsm?: any, v2?: any): string {
  if (!d) return '<span class="chip muted">no data — run the worker</span>';
  // Volatility from the v2 flow engine (same source as the Flow panel); classic only as fallback.
  const vf = v2Flow(v2);
  const volC = vf ? flowStateColor(vf.state) : d.volatility.regime === 'HIGH' || d.volatility.regime === 'EXTREME' ? 'red' : d.volatility.signal === 'EXPANSION' ? 'gold' : 'green';
  const volTxt = vf ? `${hz(vf.label)}${vf.state !== 'Stable' ? ' · ' + vf.state : ''}` : `${hz(d.volatility.regime)}${d.volatility.signal && d.volatility.signal !== 'STABLE' ? ' · ' + hz(d.volatility.signal) : ''}`;
  // Overview leads with the daily-timeframe sentiment (falls back to overall).
  const sLabel = ds ? ds.sentimentLabel : d.sentiment.label, sTag = ds ? 'daily' : 'overall';
  const smLean = dsm ? dsm.lean : null;
  return (
    `<span class="chip">Sentiment (${sTag}): <b class="${leanColor(sLabel) || 'muted'}">${hz(sLabel)}</b></span>` +
    `<span class="chip">Smart money (daily): <b class="${smLean ? leanColor(smLean) || 'muted' : 'muted'}">${smLean ? hz(smLean) : '—'}</b></span>` +
    `<span class="chip">Volatility flow: <b class="${volC}">${volTxt}</b></span>` +
    `<span class="chip">Spot: <b class="mono">${usd(d.spot_reference)}</b></span>` +
    `<span class="chip muted">horizon ${d.horizon} · ${d.market_count} markets</span>`
  );
}

export function renderSnapshotStats(d: any, ds?: any, dsm?: any, v2?: any): string {
  if (!d) return '';
  const vf = v2Flow(v2);
  const volC = vf ? flowStateColor(vf.state) : d.volatility.regime === 'HIGH' || d.volatility.regime === 'EXTREME' ? 'red' : d.volatility.signal === 'EXPANSION' ? 'gold' : 'green';
  const volVal = vf ? num(vf.score, 0) + ' / 100' : num(d.volatility.score, 0) + ' / 100';
  const volSub = vf ? hz(vf.label) + (vf.state !== 'Stable' ? ' · ' + vf.state : '') + ' · fitted' : hz(d.volatility.regime) + (d.volatility.signal && d.volatility.signal !== 'STABLE' ? ' · ' + hz(d.volatility.signal) : '');
  const sLabel = ds ? ds.sentimentLabel : d.sentiment.label, sScore = ds ? ds.score : d.sentiment.score, sTag = ds ? 'daily' : 'overall';
  const stat = (k: string, v: string, s: string, c = '') => `<div class="stat"><div class="k">${k}</div><div class="v ${c}">${v}</div><div class="s">${s || ''}</div></div>`;
  return (
    stat('Sentiment · ' + sTag, num(sScore), hz(sLabel), leanColor(sLabel)) +
    stat('Smart money · daily', dsm ? hz(dsm.lean) : '—', dsm ? 'lean ' + num(dsm.smartMoneySentiment) : 'insufficient', dsm ? leanColor(dsm.lean) : '') +
    stat('Volatility (flow)', volVal, volSub, volC) +
    stat('Confidence', num(d.confidence_score, 0) + ' / 100', 'read reliability') +
    stat('Tail risk', num(d.tail_risk_score, 0) + ' / 100', 'crash-risk score', d.tail_risk_score > 50 ? 'red' : '')
  );
}

export function renderMetrics(d: any, ds?: any, dsm?: any): string {
  if (!d) return EMPTY;
  const card = (k: string, v: string, s: string, c = '') => `<div class="card"><div class="k">${k}</div><div class="v ${c}">${v}</div><div class="s">${s || ''}</div></div>`;
  const sLabel = ds ? ds.sentimentLabel : d.sentiment.label, sScore = ds ? ds.score : d.sentiment.score, sTag = ds ? 'daily' : 'overall';
  return (
    card('Spot price', usd(d.spot_reference), 'reference') +
    card('Sentiment · ' + sTag, hz(sLabel), 'score ' + num(sScore), leanColor(sLabel)) +
    card('Smart money · daily', dsm ? hz(dsm.lean) : '—', dsm ? 'lean ' + num(dsm.smartMoneySentiment) : 'insufficient', dsm ? leanColor(dsm.lean) : '') +
    card('Confidence', num(d.confidence_score, 0) + ' / 100', 'read reliability') +
    card('Volatility', hz(d.volatility.regime), num(d.volatility.score, 0) + ' / 100', d.volatility.regime === 'HIGH' || d.volatility.regime === 'EXTREME' ? 'red' : d.volatility.signal === 'EXPANSION' ? 'gold' : '') +
    card('Outcome uncertainty', d.outcome_uncertainty && d.outcome_uncertainty.regime ? hz(d.outcome_uncertainty.regime) : '—', d.outcome_uncertainty && d.outcome_uncertainty.score != null ? num(d.outcome_uncertainty.score * 100, 0) + ' / 100' : '') +
    card('Trend', band(d.sentiment.trend_strength == null ? null : d.sentiment.trend_strength * 100), '24h change ' + (d.sentiment.change_24h == null ? '—' : (d.sentiment.change_24h >= 0 ? '+' : '') + num(d.sentiment.change_24h, 2)), cls(d.sentiment.change_24h)) +
    card('Consensus', num(d.market_consensus_strength, 0) + ' / 100', hz(d.conviction_label)) +
    card('Breakout odds', num(d.breakout_probability * 100, 0) + '%', 'chance of an upside break') +
    card('Tail risk', num(d.tail_risk_score, 0) + ' / 100', 'crash-risk score', d.tail_risk_score > 50 ? 'red' : '')
  );
}

export function renderSentimentDetail(d: any): string {
  if (!d) return EMPTY;
  const s = d.sentiment;
  const c = sigClass(s.label) === 'up' ? 'green' : sigClass(s.label) === 'down' ? 'red' : 'gold';
  const chg = (v: any) => (v == null ? '—' : `<span class="${cls(v)}">${(v >= 0 ? '+' : '') + num(v, 3)}</span>`);
  return (
    `<div style="font-size:26px;font-weight:800" class="${c}">${hz(s.label)} <span class="sticker">Headline · score ${num(s.score)}</span></div>
     <div class="sticker muted" style="margin-top:4px">Headline = blended across all expiries. Per-horizon values (e.g. Daily) are in <b>Sentiment by Timeframe</b> and can differ from the headline.</div>
     <div class="scalerow" style="margin-top:10px"><div class="lbl">Trend strength</div><div class="track"><span style="width:${(s.trend_strength || 0) * 100}%;background:var(--${c})"></span></div><div class="val mono">${num((s.trend_strength || 0) * 100, 0)}</div></div>
     <div class="scalerow"><div class="lbl">Conviction</div><div class="track"><span style="width:${(s.conviction || 0) * 100}%;background:var(--blue)"></span></div><div class="val mono">${num(s.conviction)}</div></div>
     <div class="legend" style="margin-top:10px">
       <span>Δ1h ${chg(s.change_1h)}</span><span>Δ4h ${chg(s.change_4h)}</span><span>Δ24h ${chg(s.change_24h)}</span>
       <span>Momentum <span class="${cls(s.momentum)}">${num(s.momentum, 4)}</span></span>
       <span>Accel <span class="${cls(s.acceleration)}">${num(s.acceleration, 4)}</span></span></div>
     <div class="sticker" style="margin-top:8px">Breakout odds <b>${num(d.breakout_probability * 100, 0)}%</b> · chance of an upside break</div>`
  );
}

export function renderSentimentTimeframes(s: any): string {
  if (!s) return EMPTY;
  const clr = (l: string) => (sigClass(l) === 'up' ? 'green' : sigClass(l) === 'down' ? 'red' : 'gold');
  const head = s.label
    ? `<div style="font-size:22px;font-weight:800" class="${clr(s.label)}">${hz(s.label)}<span class="sticker"> · overall · score ${num(s.score)}</span></div>`
    : '';
  const rows = (s.timeframes || [])
    .map((t: any) => {
      if (t.score == null)
        return `<tr><td style="text-align:left">${t.label}</td><td colspan="2" class="muted">insufficient data</td></tr>`;
      return `<tr>
        <td style="text-align:left">${t.label} <span class="muted" style="font-size:10px">${t.marketCount} mkts</span></td>
        <td><span class="pill ${sigClass(t.sentimentLabel)}">${hz(t.sentimentLabel)}</span> <span class="mono">${num(t.score)}</span></td>
        <td class="mono ${cls(t.momentum)}">${t.momentum == null ? '—' : num(t.momentum, 4)}</td></tr>`;
    })
    .join('');
  return `${head}
    <div class="sticker" style="margin:12px 0 4px">SENTIMENT BY TIMEFRAME — −1 bearish · +1 bullish</div>
    <table><tr><th>Timeframe</th><th>Sentiment</th><th>Momentum</th></tr><tbody>${rows}</tbody></table>`;
}

// Distribution-fitted sentiment (v2, experimental). Shows the headline fit, the
// per-bucket breakdown (drift/skew/momentum) and any dislocations the fit found.
export function renderSentimentV2(v: any): string {
  if (!v) return EMPTY;
  const h = v.headline;
  const clr = (l: string) => (l && /bull/i.test(l) ? 'green' : l && /bear/i.test(l) ? 'red' : 'gold');
  const pill = (l: string) => (l && /bull/i.test(l) ? 'up' : l && /bear/i.test(l) ? 'down' : '');
  const head = h
    ? `<div style="font-size:22px;font-weight:800" class="${clr(h.label)}">${h.label}<span class="sticker"> · ${h.bucket} · score ${num(h.score)}</span></div>
       <div class="legend" style="margin-top:8px">
         <span>Bias <span class="${cls(h.bias)}">${num(h.bias, 3)}</span></span>
         <span>Drift <span class="${cls(h.drift)}">${num(h.drift, 3)}</span></span>
         <span>Skew <span class="${cls(h.skew5)}">${num(h.skew5, 3)}</span></span>
         <span>Momentum z <span class="${cls(h.momentum_z)}">${num(h.momentum_z, 2)}</span></span>
         <span>Conviction <b>${num(h.conviction)}</b></span>
         <span>Fit RMSE <b class="mono">${num(h.fit_rmse, 3)}</b></span>
         <span>Coverage <b class="mono ${h.coverage != null && h.coverage < 0.15 ? 'red' : ''}">${h.coverage == null ? '—' : num(h.coverage, 2)}</b>${h.coverage != null && h.coverage < 0.15 ? ' <span class="muted">· drift damped</span>' : ''}</span>
       </div>`
    : `<div class="muted">No fitted bucket yet — run the worker</div>`;

  const rows = (v.buckets || [])
    .map((b: any) => {
      if (b.score == null)
        return `<tr><td style="text-align:left">${b.bucket}</td><td colspan="4" class="muted">${b.n_markets} mkts · insufficient</td></tr>`;
      return `<tr>
        <td style="text-align:left">${b.bucket} <span class="muted" style="font-size:10px">${b.n_markets} mkts</span></td>
        <td><span class="pill ${pill(b.label)}">${b.label}</span> <span class="mono">${num(b.score)}</span></td>
        <td class="mono ${cls(b.drift)}">${num(b.drift, 3)}</td>
        <td class="mono ${cls(b.skew5)}">${num(b.skew5, 3)}</td>
        <td class="mono ${cls(b.momentum_z)}">${num(b.momentum_z, 2)}</td></tr>`;
    })
    .join('');
  const table = `<div class="sticker" style="margin:12px 0 4px">BY TIMEFRAME — drift (center) · skew · momentum z</div>
    <table><tr><th>Bucket</th><th>Score</th><th>Drift</th><th>Skew</th><th>Mom z</th></tr><tbody>${rows}</tbody></table>`;

  const dis = ((h && h.dislocations) || []).slice(0, 6);
  const disTable = dis.length
    ? `<div class="sticker" style="margin:12px 0 4px">DISLOCATIONS — model vs market (headline bucket)</div>
       <table><tr><th>Market</th><th>Model</th><th>Market</th><th>Resid</th></tr><tbody>${dis
         .map(
           (x: any) =>
             `<tr><td style="text-align:left" class="mono" title="${x.marketId}">${String(x.marketId).slice(0, 10)}…</td><td class="mono">${num(x.modelP)}</td><td class="mono">${num(x.marketP)}</td><td class="mono ${cls(x.residual)}">${num(x.residual, 3)}</td></tr>`,
         )
         .join('')}</tbody></table>`
    : '';

  const divg =
    h && h.deribit_divergence != null
      ? `<div class="sticker" style="margin-top:8px">Options-vol divergence <b class="mono">${num(h.deribit_divergence, 3)}</b> · PM vol − options vol</div>`
      : '';
  const src = v.source ? `<div class="sticker muted" style="margin-top:6px">source: ${v.source} · experimental, alongside the classic engine</div>` : '';
  return head + table + disTable + divg + src;
}

// Volatility (v2) — bound to the fitted-distribution engine's ACTUAL current outputs.
// The classic ingredients (Density / Drift / Capital) are deprecated and removed:
// Density merged into repricing intensity, Drift left volatility, Capital became the
// separate flow_confidence field below. `v2` is the sentiment-core snapshot; `meta`
// is the classic asset payload, used only as a last-resort fallback header.
export function renderVolDetail(v2: any, meta?: any): string {
  const vols = v2?.volatility;
  const hb = v2?.headline?.bucket;
  const pick = Array.isArray(vols)
    ? vols.find((b: any) => b.bucket === hb && b.flow_score != null) ?? vols.find((b: any) => b.flow_score != null)
    : null;
  if (!pick) {
    // v2 engine hasn't produced a fitted bucket yet — show nothing deprecated.
    const s = meta?.volatility?.score;
    return `<div class="empty">Flow engine warming up — no fitted volatility yet${s != null ? ` (classic flow ${num(s, 0)}/100)` : ''}</div>`;
  }
  const sc = (lbl: string, val: string, frac: number, color: string) =>
    `<div class="scalerow"><div class="lbl">${lbl}</div><div class="track"><span style="width:${Math.max(0, Math.min(100, frac * 100))}%;background:var(--${color})"></span></div><div class="val mono">${val}</div></div>`;
  const stateC = pick.flow_state === 'Expansion' ? 'gold' : pick.flow_state === 'Compression' ? 'blue' : 'green';
  const uB = pick.uncertainty_band;
  const uC = uB === 'High' || uB === 'Extreme' ? 'red' : uB === 'Elevated' ? 'gold' : 'purple';
  const residFrac = pick.repricing_total ? pick.repricing_residual / pick.repricing_total : 0;
  const ingredients = (pick.active_ingredients || []).map((x: string) => hz(x)).join(' · ') || '—';
  return (
    `<div style="font-size:26px;font-weight:800" class="${stateC}">${num(pick.flow_score, 0)}<span class="sticker"> / 100 · ${pick.flow_label ?? '—'} · ${pick.flow_state}${pick.warming_up ? ' · warming up' : ''}</span></div>
     <div class="sticker muted" style="margin-top:2px">repricing flow · ${pick.bucket} bucket · from fitted distribution</div>
     <div style="margin-top:10px">
       ${sc('Residual intensity', num(pick.repricing_residual, 4) + ' / ' + num(pick.repricing_total, 4), Math.min(1, residFrac), 'gold')}
       ${pick.acceleration != null ? sc('Acceleration', num(pick.acceleration, 4), Math.min(1, Math.abs(pick.acceleration) / (Math.abs(pick.repricing_residual) || 0.01)), 'gold') : ''}
       ${pick.term_disagreement != null ? sc('Term disagreement', num(pick.term_disagreement, 3), Math.min(1, pick.term_disagreement / 0.3), 'purple') : ''}
     </div>
     <div class="sticker" style="margin:12px 0 4px">OUTCOME UNCERTAINTY — implied width vs options (σ<sub>mix</sub> / σ<sub>ref</sub>√τ)</div>
     ${pick.uncertainty != null
       ? sc('Uncertainty', num(pick.uncertainty, 2) + (uB ? ' · ' + uB : ''), Math.min(1, (pick.uncertainty || 0) / 2.2), uC)
       : '<div class="muted">no fit for this bucket</div>'}
     ${pick.options_divergence != null ? `<div class="sticker" style="margin-top:6px">Options divergence <b class="mono ${cls(pick.options_divergence)}">${num(pick.options_divergence, 3)}</b> · PM churn − options</div>` : ''}
     <div class="sticker" style="margin-top:8px">Flow confidence <b class="mono">${num(pick.flow_confidence, 2)}</b> · capital / participation — <span class="muted">separate from the score, not an ingredient</span></div>
     <div class="legend" style="margin-top:6px"><span class="muted">active ingredients: ${ingredients}</span></div>`
  );
}

export function renderRegime(r: any): string {
  if (!r) return EMPTY;
  const ax = r.axes || { risk: r.riskOnScore, liquidity: 50, regulatory: 50 };
  const axisRow = (lbl: string, score: number, hi: string, lo: string) => {
    const dev = score - 50;
    const c = Math.abs(dev) < 10 ? 'muted' : dev > 0 ? 'green' : 'red';
    return `<div class="scalerow"><div class="lbl">${lbl}</div>
      <div class="track"><span style="width:${score}%;background:var(--${c === 'muted' ? 'muted' : c})"></span></div>
      <div class="val mono ${c}">${score >= 50 ? hi : lo}</div></div>`;
  };
  const headColor = r.state && (r.state.includes('ON') || r.state.includes('EXPANSION') || r.state.includes('OPTIMISM')) ? 'green'
    : r.state && (r.state.includes('OFF') || r.state.includes('CONTRACTION') || r.state.includes('FEAR')) ? 'red' : 'gold';
  return `
    <div style="font-size:22px;font-weight:800" class="${headColor}">${hz(r.state || r.regime)}</div>
    ${axisRow('Risk', ax.risk, 'Risk-On', 'Risk-Off')}
    ${axisRow('Liquidity', ax.liquidity, 'Expanding', 'Contracting')}
    ${axisRow('Regulatory', ax.regulatory, 'Optimism', 'Fear')}
    <div class="legend" style="margin-top:10px">
      <span>Sentiment ${num(r.components?.cryptoSentiment)}</span><span>Fed ${num(r.components?.fedEasing)}</span>
      <span>ETF ${num(r.components?.etfApproval)}</span><span>Crackdown ${num(r.components?.crackdown)}</span></div>`;
}

export function renderOverview(rows: any[]): string {
  if (!rows || !rows.length) return '<div class="empty">No assets yet — run the worker</div>';
  const head = '<tr><th>Asset</th><th>Spot</th><th>Sentiment</th><th>Δ24h</th><th>Smart$</th><th>Flow</th><th>Conf</th><th>Tail</th></tr>';
  const smIcon = (d: any) => d.smart_money.accumulation ? '<span class="green" title="accumulation">▲ accum</span>'
    : d.smart_money.gap == null ? '—' : (d.smart_money.gap > 0.05 ? '<span class="green">lead+</span>' : d.smart_money.gap < -0.05 ? '<span class="red">lead−</span>' : '<span class="muted">flat</span>');
  const body = rows.map((d) => `<tr class="click" data-a="${d.asset}">
    <td><b>${d.asset}</b></td><td class="mono">${usd(d.spot_reference)}</td>
    <td><span class="pill ${sigClass(d.sentiment.label)}">${hz(d.sentiment.label)}</span></td>
    <td class="mono ${cls(d.sentiment.change_24h)}">${d.sentiment.change_24h == null ? '—' : (d.sentiment.change_24h >= 0 ? '+' : '') + num(d.sentiment.change_24h, 2)}</td>
    <td>${smIcon(d)}</td>
    <td class="mono ${cls(d.flow && d.flow.belief_flow)}">${d.flow && d.flow.belief_flow != null ? num(d.flow.belief_flow, 1) : '—'}</td>
    <td class="mono">${num(d.confidence_score, 0)}</td>
    <td class="mono ${d.tail_risk_score > 50 ? 'red' : ''}">${num(d.tail_risk_score, 0)}</td></tr>`).join('');
  return `<table>${head}<tbody>${body}</tbody></table>`;
}

export function renderSkew(s: any): string {
  if (!s || s.skew == null) return '<div class="empty">No spot/markets</div>';
  return `
    <div style="font-size:24px;font-weight:800" class="${s.bias === 'UPSIDE' ? 'green' : s.bias === 'DOWNSIDE' ? 'red' : 'gold'}">${hz(s.bias)} ${num(s.skew)}×</div>
    <div class="scalerow"><div class="lbl green">Upside</div><div class="track"><span style="width:${Math.min(100, s.upsideTail)}%;background:var(--green)"></span></div><div class="val mono">${num(s.upsideTail, 1)}%</div></div>
    <div class="scalerow"><div class="lbl red">Downside</div><div class="track"><span style="width:${Math.min(100, s.downsideTail)}%;background:var(--red)"></span></div><div class="val mono">${num(s.downsideTail, 1)}%</div></div>
    <div class="sticker" style="margin-top:6px">tail mass beyond ±10% of spot</div>`;
}

export function renderPositioning(p: any): string {
  if (!p) return EMPTY;
  return `
    <div class="bar" style="height:16px;margin:8px 0">
      <span style="width:${p.bullish}%;background:var(--green)"></span>
      <span style="width:${p.neutral}%;background:var(--muted)"></span>
      <span style="width:${p.bearish}%;background:var(--red)"></span></div>
    <div class="legend">
      <span><i style="background:var(--green)"></i>Bullish ${num(p.bullish, 1)}%</span>
      <span><i style="background:var(--muted)"></i>Neutral ${num(p.neutral, 1)}%</span>
      <span><i style="background:var(--red)"></i>Bearish ${num(p.bearish, 1)}%</span></div>
    <div class="sticker" style="margin-top:8px">${p.marketCount} directional markets · volume-weighted</div>
    <div class="sticker muted" style="margin-top:4px">Volume-weighted crowd count; headline sentiment is distribution-weighted — the two diverge when many small bearish bets offset fewer large bullish ones.</div>`;
}

export function renderSmart(s: any): string {
  if (!s || s.smartMoneySentiment == null) return '<div class="empty">Too few markets</div>';
  const leanClr = (l: string) => (sigClass(l) === 'up' ? 'green' : sigClass(l) === 'down' ? 'red' : 'gold');
  // Headline directional verdict — is smart money bullish or bearish on the asset?
  const head = s.verdict
    ? `<div style="font-size:24px;font-weight:800" class="${leanClr(s.verdict)}">${hz(s.verdict)}<span class="sticker"> · smart money on ${s.asset || ''} · ${num(s.smartMoneySentiment)}</span></div>`
    : '';
  // Smart-money lean per timeframe, retail alongside as context.
  const tfRows = (s.timeframes || [])
    .map((t: any) => {
      if (t.smartMoneySentiment == null)
        return `<tr><td style="text-align:left">${t.label}</td><td colspan="3" class="muted">insufficient data</td></tr>`;
      const div =
        t.signal && t.signal !== 'ALIGNED'
          ? `<span class="pill ${sigClass(t.signal)}" title="smart vs retail divergence">${hz(t.signal)}</span>`
          : '<span class="muted">aligned</span>';
      return `<tr>
        <td style="text-align:left">${t.label} <span class="muted" style="font-size:10px">${t.marketCount} mkts</span></td>
        <td><span class="pill ${sigClass(t.lean)}">${hz(t.lean)}</span> <span class="mono">${num(t.smartMoneySentiment)}</span></td>
        <td class="mono muted">${t.retailSentiment == null ? '—' : num(t.retailSentiment)}</td>
        <td>${div}</td></tr>`;
    })
    .join('');
  return `
    ${head}
    <div style="margin-top:8px"><span class="pill ${sigClass(s.signal)}">${hz(s.signal)}</span> <span class="sticker">overall gap ${num(s.gap)}</span></div>
    <div class="sticker" style="margin:12px 0 4px">SMART-MONEY LEAN BY TIMEFRAME — 0.50 = neutral</div>
    <table><tr><th>Timeframe</th><th>Smart money</th><th>Retail</th><th>Divergence</th></tr><tbody>${tfRows}</tbody></table>
    <div class="legend" style="margin-top:8px">
      <span>Momentum <span class="${cls(s.momentum)}">${s.momentum == null ? '—' : num(s.momentum, 3)}</span></span>
      ${s.accumulation ? '<span class="green">▲ accumulation</span>' : ''}</div>
    <div class="sticker" style="margin-top:4px">${s.smartMarketCount} smart / ${s.retailMarketCount} retail · ${s.proxy === 'holders' ? 'real holder AUM' : 'depth proxy'}</div>`;
}

export function renderHolders(h: any): string {
  if (!h || !h.outcomes || !h.outcomes.length) return '<div class="empty">No holder data for this market</div>';
  const outs = h.outcomes;
  // yes/no up-or-down markets → Up/Down; otherwise show the raw outcome label.
  const side = (l: string) => { const s = String(l).toLowerCase(); return s === 'yes' ? 'Up' : s === 'no' ? 'Down' : hz(l); };
  const segColor = (nm: string) => (nm === 'Up' ? 'green' : nm === 'Down' ? 'red' : 'blue');
  const total = outs.reduce((a: number, o: any) => a + (o.aum_usd || 0), 0) || 1;
  const ws = outs.map((o: any) => ({ ...o, name: side(o.label), share: ((o.aum_usd || 0) / total) * 100 }));
  const sorted = [...ws].sort((a, b) => (b.aum_usd || 0) - (a.aum_usd || 0));
  const top = sorted[0], second = sorted[1];
  // Lean = which side holds more capital; near-even reads Balanced.
  const diff = top && second ? top.share - second.share : 0;
  const leanLabel = diff < 6 ? 'Balanced' : `${top.name} leads`;
  const pillCls = diff < 6 ? 'flat' : top.name === 'Up' ? 'up' : top.name === 'Down' ? 'down' : 'flat';

  const bar = ws.map((o: any) => `<span style="width:${o.share}%;background:var(--${segColor(o.name)})" title="${o.name} ${num(o.share, 1)}%"></span>`).join('');
  const legend = ws.map((o: any) => `<span><i style="background:var(--${segColor(o.name)})"></i>${o.name} ${num(o.share, 1)}% · ${usd(o.aum_usd)}</span>`).join('');

  // "Big money" = whale + dolphin share of each side's holders (informed-capital tilt).
  const bigPct = (o: any) => { const c = o.composition || {}; return ((c.whales?.pct) || 0) + ((c.dolphins?.pct) || 0); };
  const comp = ws.map((o: any) => `<div class="scalerow"><div class="lbl ${segColor(o.name)}" style="min-width:52px">${o.name}</div>
      <div class="track"><span style="width:${Math.min(100, bigPct(o))}%;background:var(--${segColor(o.name)})"></span></div>
      <div class="val mono">${num(bigPct(o), 0)}% big$</div></div>`).join('');

  const holders = ws
    .flatMap((o: any) => (o.top_holders || []).map((t: any) => ({ ...t, sd: o.name })))
    .sort((a: any, b: any) => (b.aum_usd || 0) - (a.aum_usd || 0))
    .slice(0, 6);
  const rows = holders.map((t: any) => `<tr><td style="text-align:left">${t.name || (t.wallet_address ? t.wallet_address.slice(0, 8) + '…' : '—')}</td>
    <td><span class="pill ${t.sd === 'Up' ? 'up' : t.sd === 'Down' ? 'down' : 'flat'}">${t.sd}</span></td>
    <td class="mono muted">${hz(t.holder_class)}</td>
    <td class="mono">${usd(t.aum_usd)}</td>
    <td class="mono ${cls(t.pnl_usd)}">${t.pnl_usd == null ? '—' : usd(t.pnl_usd)}</td></tr>`).join('');

  const totalHolders = outs.reduce((a: number, o: any) => a + (o.holders || 0), 0);
  return `
    <div><span class="pill ${pillCls}">${leanLabel}</span> <span class="sticker">${usd(top?.aum_usd)} vs ${usd(second?.aum_usd)} AUM</span></div>
    <div class="bar" style="height:16px;margin:10px 0">${bar}</div>
    <div class="legend">${legend}</div>
    <div class="sticker" style="margin:12px 0 4px">BIG MONEY SHARE — whales + dolphins by side</div>
    ${comp}
    <div class="sticker" style="margin:12px 0 4px">TOP HOLDERS</div>
    <table><tr><th>Holder</th><th>Side</th><th>Class</th><th>AUM</th><th>PnL</th></tr><tbody>${rows}</tbody></table>
    <div class="sticker" style="margin-top:6px">${totalHolders} holders · real per-wallet AUM${h.market?.question ? ' · ' + h.market.question : ''}</div>`;
}

export function renderTail(t: any): string {
  if (!t || !t.downsideLevels || !t.downsideLevels.length) return '<div class="empty">No spot/markets</div>';
  const rows = t.downsideLevels.map((l: any) => `<div class="scalerow"><div class="lbl">-${l.dropPct}% </div>
    <div class="track"><span style="width:${l.probability * 100}%;background:var(--red)"></span></div>
    <div class="val mono">${num(l.probability * 100, 1)}%</div></div>`).join('');
  // Severity metrics (return-space). Null until the distribution has tail mass.
  const sev = (lbl: string, v: any) => (v == null ? '' : `<span>${lbl} <b class="red">${num(v, 1)}%</b></span>`);
  const conc = t.tailConcentration == null ? '' : `<span>tail conc <b class="${t.tailConcentration >= 0.4 ? 'red' : 'muted'}">${num(t.tailConcentration, 2)}</b></span>`;
  return `<div style="font-size:24px;font-weight:800" class="${t.tailRiskScore > 50 ? 'red' : 'gold'}">${num(t.tailRiskScore, 0)}<span class="sticker"> / 100 crash score</span></div>
    <div style="margin-top:8px">${rows}</div>
    <div class="legend" style="margin-top:8px">${sev('Severity (worst 10%)', t.tailSeverity)} ${sev('VaR95', t.var95)} ${sev('ES95', t.expectedShortfall95)} ${conc}</div>
    <div class="sticker" style="margin-top:4px">P(price ≤ spot − x) · severity = avg loss if the tail hits</div>`;
}

export function renderLevels(lv: any): string {
  if (!lv) return EMPTY;
  const row = (l: any, color: string, tag: string) => `<div class="scalerow"><div class="lbl ${l.strength === 'decent' ? 'muted' : color}" style="width:auto;min-width:60px">${tag}</div>
      <div class="val mono" style="width:auto;flex:1;text-align:left">${usd(l.price)}</div>
      <div class="sticker" style="width:auto">${hz(l.strength)} · ${num(l.certainty * 100, 1)}%</div></div>`;
  const bandRow = (b: any, tier: string) => b ? `<div class="scalerow"><div class="lbl gold" style="width:auto;min-width:60px">RANGE</div>
      <div class="val mono" style="width:auto;flex:1;text-align:left">${usd(b.low)}–${usd(b.high)}</div>
      <div class="sticker" style="width:auto">${hz(tier)}</div></div>` : '';
  const rangeRows = (rg: any) => rg ? bandRow(rg.decent, 'decent') + bandRow(rg.strong, 'strong') + bandRow(rg.very_strong, 'very_strong') : '';
  const block = (w: any, title: string) => {
    if (!w) return '';
    const rg = rangeRows(w.range);
    const r = (w.resistance || []).slice(0, 5).map((l: any) => row(l, 'red', 'R')).join('');
    const s = (w.support || []).slice(0, 5).map((l: any) => row(l, 'green', 'S')).join('');
    const body = rg || r || s ? rg + r + s : `<div class="empty">no qualifying strikes (${w.market_count} mkts)</div>`;
    return `<div style="margin-bottom:12px"><div class="muted" style="font-size:11px;margin-bottom:4px">${title} <span class="sticker">${w.window}</span></div>${body}</div>`;
  };
  return block(lv.hourly, 'HOURLY') + block(lv.daily, 'DAILY (intraday)') + block(lv.weekly, 'WEEKLY (swing)') + block(lv.monthly, 'MONTHLY (position)') +
    `<div class="sticker">levels tiered decent / strong / very strong by how sure the market is</div>`;
}

export function renderFlow(f: any): string {
  const rows = f?.markets || [];
  if (!rows.length) return '<div class="empty">Awaiting 24h history</div>';
  const body = rows.map((r: any) => `<tr><td style="text-align:left;white-space:normal;max-width:300px">${r.title}</td>
    <td>${r.asset || '—'}</td>
    <td class="mono ${cls(r.beliefFlow)}">${r.beliefFlow >= 0 ? '+' : ''}${num(r.beliefFlow, 1)}</td>
    <td class="mono ${cls(r.change24h)}">${r.change24h == null ? '—' : (r.change24h >= 0 ? '+' : '') + num(r.change24h * 100, 1) + 'pt'}</td>
    <td class="mono muted">${num(r.informationVelocity * 100, 2)}</td></tr>`).join('');
  // by_asset is scoped to the selected asset → show its net / gross / breadth.
  const a = (f.by_asset || [])[0];
  const breadth = a
    ? `<span class="${cls(a.netBeliefFlow)}">net ${a.netBeliefFlow >= 0 ? '+' : ''}${num(a.netBeliefFlow, 1)}</span>` +
      ` · <span class="muted">gross ${num(a.grossBeliefFlow, 1)}</span>` +
      (a.flowConcentration != null
        ? ` · <span class="muted">breadth HHI ${num(a.flowConcentration, 2)}${a.flowConcentration >= 0.4 ? ' (concentrated)' : a.flowConcentration <= 0.15 ? ' (broad)' : ''}, top-3 ${num(a.top3FlowShare * 100, 0)}%</span>`
        : '')
    : '';
  return `<table><tr><th>Market</th><th>Asset</th><th>Belief Flow</th><th>24h Δ</th><th>Velocity/h</th></tr><tbody>${body}</tbody></table>
    <div class="legend" style="margin-top:8px">${breadth}</div>`;
}

export function renderDivergences(rows: any[]): string {
  if (!rows || !rows.length) return '<div class="empty">No divergences right now</div>';
  const body = rows.map((c) => `<tr>
    <td><span class="pill ${c.direction === 'LONG' ? 'up' : 'down'}">${c.direction}</span></td>
    <td>${c.asset}</td><td style="text-align:left">${hz(c.case)}</td>
    <td class="mono">${num(c.confidence * 100, 0)}</td>
    <td style="text-align:left;white-space:normal;max-width:360px;color:var(--muted)">${c.rationale}</td></tr>`).join('');
  return `<table><tr><th>Dir</th><th>Asset</th><th>Case</th><th>Conf</th><th>Rationale</th></tr><tbody>${body}</tbody></table>`;
}

export function renderSignals(rows: any[]): string {
  if (!rows || !rows.length) return '<div class="empty">No active signals</div>';
  const head = '<tr><th>Signal</th><th>Asset</th><th>Conf</th><th>Strength</th><th>Rarity</th><th>Hit%</th><th>n</th><th>Reason</th></tr>';
  const body = rows.map((s) => `<tr>
    <td><span class="pill ${sigClass(s.signal)}">${hz(s.signal)}</span></td>
    <td>${s.asset || '—'}</td><td class="mono">${num(s.confidence * 100, 0)}</td>
    <td class="mono">${s.quality ? s.quality.strength : '—'}</td>
    <td class="mono">${s.quality && s.quality.rarity != null ? s.quality.rarity : '—'}</td>
    <td class="mono">${s.performance && s.performance.historical_hit_rate != null ? num(s.performance.historical_hit_rate, 0) : '—'}</td>
    <td class="mono muted">${s.performance ? s.performance.sample_size : 0}</td>
    <td style="text-align:left;white-space:normal;max-width:520px;color:var(--muted)">${s.reason || ''}</td></tr>`).join('');
  return `<table>${head}<tbody>${body}</tbody></table>`;
}

export function renderSurprises(rows: any[]): string {
  if (!rows || !rows.length) return '<div class="empty">Awaiting 24h history</div>';
  const body = rows.map((r) => `<tr><td style="text-align:left;white-space:normal;max-width:300px">${r.title}</td>
    <td>${r.asset || '—'}</td><td class="mono">${num(r.probability * 100, 0)}%</td>
    <td class="mono ${cls(r.change24h)}">${r.change24h == null ? '—' : (r.change24h >= 0 ? '+' : '') + num(r.change24h * 100, 1) + 'pt'}</td>
    <td class="mono ${cls(r.surprise)}">${r.surprise == null ? '—' : (r.surprise >= 0 ? '+' : '') + num(r.surprise * 100, 1) + 'pt'}</td></tr>`).join('');
  return `<table><tr><th>Market</th><th>Asset</th><th>Prob</th><th>24h Δ</th><th>Surprise</th></tr><tbody>${body}</tbody></table>`;
}

export function renderNarratives(rows: any[]): string {
  if (!rows || !rows.length) return '<div class="empty">No narratives</div>';
  rows = [...rows].sort((a, b) => Math.abs(b.velocity_48h_pct || 0) - Math.abs(a.velocity_48h_pct || 0));
  const body = rows.map((n) => `<tr><td style="text-align:left">${n.label}</td>
    <td class="mono">${num(n.aggregate_probability * 100, 0)}%</td>
    <td class="mono ${cls(n.velocity_48h_pct)}">${pct(n.velocity_48h_pct, 1)}</td>
    <td class="mono ${cls(n.capital_flow)}">${n.capital_flow == null ? '—' : num(n.capital_flow, 1)}</td>
    <td class="mono">${num(n.conviction, 2)}</td></tr>`).join('');
  return `<table><tr><th>Narrative</th><th>Prob</th><th>Vel 48h</th><th>Cap Flow</th><th>Conv</th></tr><tbody>${body}</tbody></table>`;
}
