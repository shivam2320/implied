// Pure HTML-string renderers for each panel, ported from the static dashboard.
// They take already-fetched data and return markup injected via dangerouslySetInnerHTML.
import { num, usd, pct, cls, hz } from './format';

const EMPTY = '<div class="empty">No data yet</div>';

export function renderSnapshotChips(s: any): string {
  if (s) {
    const p = (s.probability_above_spot ?? 0.5) * 100;
    const move = s.spot > 0 ? ((s.crowd_implied_median / s.spot) - 1) * 100 : null;
    return (
      `<span class="chip"><span class="provenance derived">derived</span>P(finish &gt; spot): <b class="mono">${num(p, 1)}%</b></span>` +
      `<span class="chip">Crowd median: <b class="mono ${cls(move)}">${usd(s.crowd_implied_median)} · ${move == null ? '—' : (move >= 0 ? '+' : '') + num(move, 2) + '%'}</b></span>` +
      `<span class="chip"><span class="provenance observed">observed</span>Spot: <b class="mono">${usd(s.spot)}</b></span>` +
      `<span class="chip muted"><span class="provenance fitted">fitted</span>${s.bucket} · ${s.quality?.market_count ?? 0} markets · ${s.model_version}</span>`
    );
  }
  return '<span class="chip muted">canonical exact-settlement distribution unavailable</span>';
}

export function renderSnapshotStats(s: any): string {
  const stat = (k: string, v: string, sub: string, c = '') => `<div class="stat"><div class="k">${k}</div><div class="v ${c}">${v}</div><div class="s">${sub || ''}</div></div>`;
  if (s) {
    const p = (s.probability_above_spot ?? 0.5) * 100;
    const move = s.spot > 0 ? ((s.crowd_implied_median / s.spot) - 1) * 100 : null;
    const pColor = p > 52 ? 'green' : p < 48 ? 'red' : 'gold';
    return (
      stat('Crowd-implied median', usd(s.crowd_implied_median), `${move == null ? '—' : (move >= 0 ? '+' : '') + num(move, 2) + '%'} vs spot`, cls(move)) +
      stat('P(finish > spot)', num(p, 1) + '%', `${s.bucket} terminal distribution`, pColor) +
      stat('50% expected range', `${usd(s.expected_range_50?.low)}–${usd(s.expected_range_50?.high)}`, 'P25–P75') +
      stat('90% expected range', `${usd(s.expected_range_90?.low)}–${usd(s.expected_range_90?.high)}`, 'P05–P95') +
      stat('Implied dispersion', s.annualized_dispersion == null ? '—' : num(s.annualized_dispersion * 100, 1) + '%', 'annualized crowd width', 'purple') +
      stat('Fit diagnostics', `RMSE ${num(s.quality?.fit_rmse, 3)}`, `${s.quality?.market_count ?? 0} fitted markets · inspect residuals`)
    );
  }
  return stat('Canonical distribution', 'Unavailable', 'No quality-gated exact-settlement fit is currently available');
}

export function renderMarketState(s: any): string {
  if (!s) return '<div class="empty">No quality-gated exact-settlement distribution is currently available</div>';
  const card = (k: string, v: string, sub: string, c = '') => `<div class="card"><div class="k">${k}</div><div class="v ${c}">${v}</div><div class="s">${sub}</div></div>`;
  const drift = s.drift ?? 0;
  const skew = (s.skew_5pct ?? 0) * 100;
  const gap = (s.dispersion_gap ?? 0) * 100;
  const q = s.quality?.fit_diagnostics || {};
  const eu = s.quality?.estimator_uncertainty;
  return (
    card('Distribution drift', `${drift >= 0 ? '+' : ''}${num(drift, 2)}σ`, 'median displacement', cls(drift)) +
    card('5% tail skew', `${skew >= 0 ? '+' : ''}${num(skew, 1)}pp`, 'upside tail − downside tail', cls(skew)) +
    card('Dispersion gap', `${gap >= 0 ? '+' : ''}${num(gap, 1)}pt`, 'fitted width − realized-vol anchor', cls(gap)) +
    card('Strike coverage', num((s.quality?.coverage ?? 0) * 100, 0) + '%', 'usable ladder breadth', (s.quality?.coverage ?? 0) < 0.15 ? 'red' : 'green') +
    card('Fit error', num(s.quality?.fit_rmse, 4), 'probability RMSE · lower is better', (s.quality?.fit_rmse ?? 1) > 0.08 ? 'red' : '') +
    card('Effective markets', q.effectiveMarkets == null ? '—' : num(q.effectiveMarkets, 1), `${s.quality?.market_count ?? 0} quoted markets · weight-adjusted`) +
    card('Weight concentration', q.weightHhi == null ? '—' : num(q.weightHhi, 3), 'HHI · lower is broader', q.weightHhi > 0.3 ? 'red' : '') +
    card('Largest residual', q.maxAbsResidual == null ? '—' : num(q.maxAbsResidual * 100, 1) + 'pp', '|model − market|', q.maxAbsResidual > 0.08 ? 'red' : '') +
    card('Parameter bounds', q.boundaryFlags?.length ? q.boundaryFlags.length.toString() : '0', q.boundaryFlags?.length ? q.boundaryFlags.join(', ') : 'none hit', q.boundaryFlags?.length ? 'gold' : 'green') +
    card('Median estimator range', eu?.median ? `${usd(eu.median.low)}–${usd(eu.median.high)}` : '—', eu ? `${eu.successful}/${eu.attempts} gated bootstrap refits` : 'insufficient successful refits') +
    card('P(>spot) estimator range', eu?.probability_above_spot ? `${num(eu.probability_above_spot.low * 100, 1)}–${num(eu.probability_above_spot.high * 100, 1)}%` : '—', 'parameter / constraint-set uncertainty') +
    card('Observation', new Date(s.observed_at).toLocaleTimeString(), `${s.expires_at ? 'settles ' + new Date(s.expires_at).toLocaleString() : s.bucket} · ${s.quality?.market_count ?? 0} markets`)
  );
}

export function renderDistributionFeatures(s: any): string {
  if (!s) return '<div class="empty">No quality-gated exact-settlement distribution is currently available</div>';
  const card = (k: string, v: string, sub: string, c = '') => `<div class="card"><div class="k">${k}</div><div class="v ${c}">${v}</div><div class="s">${sub}</div></div>`;
  const drift = s.drift ?? 0;
  const skew = (s.skew_5pct ?? 0) * 100;
  const gap = (s.dispersion_gap ?? 0) * 100;
  const medianMove = s.spot > 0 ? (s.crowd_implied_median / s.spot - 1) * 100 : null;
  return (
    card('Median vs spot', medianMove == null ? '—' : `${medianMove >= 0 ? '+' : ''}${num(medianMove, 2)}%`, `${usd(s.crowd_implied_median)} median`, cls(medianMove)) +
    card('P(finish > spot)', `${num((s.probability_above_spot ?? 0) * 100, 1)}%`, 'fitted terminal probability') +
    card('Distribution drift', `${drift >= 0 ? '+' : ''}${num(drift, 2)}σ`, 'median displacement', cls(drift)) +
    card('5% tail skew', `${skew >= 0 ? '+' : ''}${num(skew, 1)}pp`, 'upside tail − downside tail', cls(skew)) +
    card('Annualized dispersion', s.annualized_dispersion == null ? '—' : `${num(s.annualized_dispersion * 100, 1)}%`, 'annualized fitted log-width') +
    card('Dispersion gap', `${gap >= 0 ? '+' : ''}${num(gap, 1)}pt`, 'fitted width − realized-vol anchor', cls(gap))
  );
}

export function renderFitCoverage(s: any): string {
  if (!s) return '<div class="empty">Fit unavailable because no exact-settlement series passed the quality gate</div>';
  const card = (k: string, v: string, sub: string, c = '') => `<div class="card"><div class="k">${k}</div><div class="v ${c}">${v}</div><div class="s">${sub}</div></div>`;
  const q = s.quality?.fit_diagnostics || {};
  const eu = s.quality?.estimator_uncertainty;
  return (
    card('Strike coverage', `${num((s.quality?.coverage ?? 0) * 100, 0)}%`, 'usable ladder breadth', (s.quality?.coverage ?? 0) < 0.15 ? 'red' : 'green') +
    card('Fit error', num(s.quality?.fit_rmse, 4), 'probability RMSE · lower is better', (s.quality?.fit_rmse ?? 1) > 0.08 ? 'red' : '') +
    card('Effective markets', q.effectiveMarkets == null ? '—' : num(q.effectiveMarkets, 1), `${s.quality?.market_count ?? 0} quoted markets · weight-adjusted`) +
    card('Weight concentration', q.weightHhi == null ? '—' : num(q.weightHhi, 3), 'HHI · lower is broader', q.weightHhi > 0.3 ? 'red' : '') +
    card('Largest residual', q.maxAbsResidual == null ? '—' : `${num(q.maxAbsResidual * 100, 1)}pp`, '|model − market|', q.maxAbsResidual > 0.08 ? 'red' : '') +
    card('Estimator refits', eu ? `${eu.successful}/${eu.attempts}` : '—', eu ? 'successful gated bootstrap refits' : 'insufficient successful refits')
  );
}

export function renderDebiasHealth(v: any): string {
  if (!v) return EMPTY;
  const o = v.out_of_sample || {};
  return `<div class="cards">
    <div class="card"><div class="k">Mode</div><div class="v">${hz(v.mode)}</div><div class="s">FLB ${v.flb?.source} · tenor ${v.tenor?.source}</div></div>
    <div class="card"><div class="k">Leakage-safe samples</div><div class="v">${v.flb?.samples ?? 0}</div><div class="s">minimum ${v.flb?.minimum ?? '—'}</div></div>
    <div class="card"><div class="k">OOS observations</div><div class="v">${o.n ?? 0}</div><div class="s">expanding window</div></div>
    <div class="card"><div class="k">OOS Brier improvement</div><div class="v ${cls(o.improvement)}">${o.improvement == null ? '—' : num(o.improvement, 5)}</div><div class="s">raw minus calibrated; positive is lower loss</div></div>
  </div><div class="chain-footnote">${v.methodology || ''}</div>`;
}

export function renderClassificationAudit(v: any): string {
  if (!v) return EMPTY;
  return `<div class="cards">
    <div class="card"><div class="k">Open markets audited</div><div class="v">${v.total ?? 0}</div><div class="s">every stored open market in scope</div></div>
    <div class="card"><div class="k">Fit candidates</div><div class="v green">${v.fit_candidates ?? 0}</div><div class="s">complete inputs</div></div>
    <div class="card"><div class="k">Rejected</div><div class="v ${v.rejected ? 'gold' : ''}">${v.rejected ?? 0}</div><div class="s">quality is not weakened to increase coverage</div></div>
    <div class="card"><div class="k">Needs review</div><div class="v ${v.mismatches ? 'red' : ''}">${v.mismatches ?? 0}</div><div class="s">stored vs current classifier mismatch</div></div>
  </div><div class="chain-footnote">${v.validation?.note || ''}</div>`;
}

export function renderProductionHealth(v: any, asset: string): string {
  const row = v?.assets?.find((item: any) => item.asset === asset);
  if (!row) return EMPTY;
  const age = (seconds: any) => seconds == null ? '—' : seconds < 60 ? `${seconds}s` : `${num(seconds / 60, 1)}m`;
  return `<div class="cards">
    <div class="card"><div class="k">Availability</div><div class="v ${row.availability === 'available' ? 'green' : 'gold'}">${hz(row.availability)}</div><div class="s">${row.current_fit_series?.passed ?? 0} passed · ${row.current_fit_series?.rejected ?? 0} rejected series</div></div>
    <div class="card"><div class="k">Canonical fit age</div><div class="v">${age(row.latest_canonical_fit_age_seconds)}</div><div class="s">spot ${age(row.latest_spot_age_seconds)} · ingest ${age(row.latest_ingestion_age_seconds)}</div></div>
    <div class="card"><div class="k">Executable books</div><div class="v">${row.executable_books}/${row.open_markets}</div><div class="s">missing settlement ${row.missing_settlement}</div></div>
    <div class="card"><div class="k">Input verification gaps</div><div class="v ${row.missing_up_down_reference + row.unverified_barriers ? 'gold' : 'green'}">${row.missing_up_down_reference + row.unverified_barriers}</div><div class="s">UP/DOWN refs ${row.missing_up_down_reference} · barriers ${row.unverified_barriers}</div></div>
  </div>`;
}

export function renderTermStructure(t: any): string {
  const rows = t?.series?.length ? t.series : t?.buckets || [];
  if (!rows.length) return '<div class="empty">No canonical term structure yet</div>';
  const body = rows.map((b: any) => `<tr>
    <td style="text-align:left"><b>${b.expires_at ? new Date(b.expires_at).toLocaleString() : hz(b.bucket)}</b><div class="muted">${hz(b.bucket)}</div></td>
    <td class="mono">${usd(b.median)}</td>
    <td class="mono">${usd(b.expected_range_50?.low)}–${usd(b.expected_range_50?.high)}</td>
    <td class="mono">${num((b.probability_above_spot ?? 0) * 100, 1)}%</td>
    <td class="mono">${b.annualized_dispersion == null ? '—' : num(b.annualized_dispersion * 100, 1) + '%'}</td>
    <td class="mono ${cls(b.skew_5pct)}">${num((b.skew_5pct ?? 0) * 100, 1)}pp</td>
    <td class="mono ${b.coverage != null && b.coverage < 0.15 ? 'red' : ''}">${num(b.coverage, 2)}</td>
    <td class="mono">${b.market_count}</td></tr>`).join('');
  return `<table><tr><th>Exact settlement</th><th>Median</th><th>50% Range</th><th>P(&gt; spot)</th><th>Dispersion</th><th>Skew</th><th>Coverage</th><th>Markets</th></tr><tbody>${body}</tbody></table>
    <div class="sticker" style="margin-top:7px">Each row is fitted independently from markets sharing one settlement timestamp. Dispersion is not options IV.</div>`;
}

export function renderCrossAssetImplied(aligned: any): string {
  const rows = aligned?.rows || [];
  if (!rows.length) return '<div class="empty">No exact-settlement cross-asset comparison is available</div>';
  const scope = aligned.scope || {};
  const meta = `<div style="grid-column:1/-1" class="sticker">Exact settlement ${scope.expires_at ? new Date(scope.expires_at).toLocaleString() : '—'} · common fit cycle ${scope.observed_at ? new Date(scope.observed_at).toLocaleString() : '—'} · model ${hz(scope.model_version)} · coverage ${aligned.coverage?.available ?? 0}/${aligned.coverage?.requested ?? rows.length} · no maturity substitution</div>`;
  return meta + rows.map((entry: any) => {
    if (entry.status !== 'available' || !entry.market_state) return `<div class="index-card">
      <div class="index-head"><b>${hz(entry.asset)}</b><span class="provenance derived">unavailable</span></div>
      <div class="index-value">—</div>
      <div class="index-sub">No quality-gated fit at the exact settlement and cycle</div>
      <div class="index-row"><span>reason</span><b>${hz(entry.reason_code)}</b></div>
    </div>`;
    const s = entry.market_state;
    const move = s.spot > 0 ? (s.crowd_implied_median / s.spot - 1) * 100 : null;
    const up = s.probability_above_spot == null ? null : s.probability_above_spot * 100;
    return `<div class="index-card">
      <div class="index-head"><b>${s.asset}</b><span class="provenance fitted">fitted</span></div>
      <div class="index-value ${cls(move)}">${move == null ? '—' : (move >= 0 ? '+' : '') + num(move, 2) + '%'}</div>
      <div class="index-sub">median ${usd(s.crowd_implied_median)}</div>
      <div class="index-row"><span>P(finish &gt; fit-time spot)</span><b>${up == null ? '—' : num(up, 1) + '%'}</b></div>
      <div class="index-row"><span>dispersion</span><b>${s.annualized_dispersion == null ? '—' : num(s.annualized_dispersion * 100, 1) + '%'}</b></div>
      <div class="index-row"><span>fit RMSE · markets</span><b>${num(s.quality?.fit_rmse, 3)} · ${s.quality?.market_count ?? 0}</b></div>
    </div>`;
  }).join('');
}

export function renderCanonicalCliffs(levels: any[]): string {
  if (!Array.isArray(levels)) return EMPTY;
  const rows = levels.flatMap((w: any) => [
    ...(w.cliffs || []).map((c: any) => ({ ...c, bucket: w.bucket })),
    ...(w.barrier_cliffs || []).map((c: any) => ({ ...c, bucket: w.bucket })),
  ]).sort((a: any, b: any) => (b.strength || 0) - (a.strength || 0));
  if (!rows.length) return '<div class="empty">No probability change clears the configured mass-and-density threshold</div>';
  return `<table><tr><th>Settlement</th><th>Basis / event</th><th>Side</th><th>Span</th><th>Δ probability</th><th>Density</th><th>Fit agreement</th></tr><tbody>${rows.slice(0, 16).map((c: any) => `<tr>
    <td style="text-align:left">${hz(c.bucket)}<div class="sticker">${new Date(c.expiry_date).toLocaleDateString()}</div></td>
    <td style="text-align:left"><span class="provenance ${c.basis === 'barrier' ? 'observed' : 'derived'}">${c.basis}</span><div class="sticker">${hz(c.event)}</div></td>
    <td><span class="pill ${c.type === 'SUPPORT' ? 'up' : 'down'}">${hz(c.type)}</span></td>
    <td class="mono">${usd(c.span?.[0])}–${usd(c.span?.[1])}</td><td class="mono">${num(c.magnitude * 100, 1)}pp</td><td class="mono">${num(c.strength, 1)}</td>
    <td class="mono">${c.fit_agreement == null ? '—' : num(c.fit_agreement * 100, 0) + '%'}</td></tr>`).join('')}</tbody></table>
    <div class="sticker" style="margin-top:8px">Terminal mass and path-min/path-max probability changes are never pooled. Descriptive concentration only.</div>`;
}

export function renderRepricing(rows: any[]): string {
  if (!rows?.length) return '<div class="empty">Awaiting enough history for repricing windows</div>';
  const ch = (v: any) => v == null ? '—' : `<span class="${cls(v)}">${v >= 0 ? '+' : ''}${num(v * 100, 1)}pt</span>`;
  return `<table><tr><th>Market</th><th>Prob</th><th>1h</th><th>4h</th><th>24h</th><th>7d</th><th>Score</th></tr><tbody>${rows.map((r: any) => `<tr>
    <td style="text-align:left;white-space:normal;max-width:260px">${r.title}</td><td class="mono">${num(r.probability * 100, 1)}%</td>
    <td class="mono">${ch(r.change1h)}</td><td class="mono">${ch(r.change4h)}</td><td class="mono">${ch(r.change24h)}</td><td class="mono">${ch(r.change7d)}</td><td class="mono">${num(r.repricingScore, 2)}</td></tr>`).join('')}</tbody></table>`;
}

export function renderModelHealth(v: any): string {
  const rows = v?.buckets || [];
  if (!rows.length || rows.every((r: any) => !r.n)) return '<div class="empty">No expired fitted horizons yet — calibration appears after outcomes resolve</div>';
  const badge = (gate: any) => `<span class="gate-badge ${gate?.status || 'insufficient_sample'}">${hz(gate?.status || 'insufficient_sample')}</span>`;
  const p = (gate: any) => gate?.p_value == null ? 'p —' : gate.p_value < 0.001 ? 'p&lt;.001' : `p=${num(gate.p_value, 3)}`;
  const ci = (gate: any) => gate?.confidence_interval ? `${num(gate.confidence_interval.low * 100, 0)}–${num(gate.confidence_interval.high * 100, 0)}% CI` : '';
  const cell = (value: string, gate: any) => `<div class="health-estimate mono">${value}</div>${badge(gate)}<div class="health-evidence">${[ci(gate), p(gate)].filter(Boolean).join(' · ')}</div>`;
  const policy = v.gate_policy || {};
  return `<div class="health-policy">
      <span><b>${num((policy.confidenceLevel ?? .99) * 100, 0)}% intervals</b> · α ${policy.alpha ?? .01}</span>
      <span><b>Independent unit</b> · one frozen forecast per settlement</span>
      <span><b>Failure rule</b> · material effect + statistical resolution</span>
    </div>
    <div class="table-scroll"><table class="health-table"><tr><th>Bucket</th><th>Settlements</th><th>PIT uniformity</th><th>50% coverage</th><th>90% coverage</th><th>Median centering</th><th>Tail symmetry</th><th>Overall</th></tr><tbody>${rows.map((r: any) => `<tr>
      <td style="text-align:left"><b>${hz(r.bucket)}</b><div class="health-evidence">direction match ${r.sentiment_hit_rate == null ? '—' : num(r.sentiment_hit_rate * 100, 0) + '%'} · diagnostic only</div></td>
      <td class="mono">${r.n}</td>
      <td>${cell(r.pit_calibration_error == null ? '—' : num(r.pit_calibration_error, 3), r.gates?.pit_uniformity)}</td>
      <td>${cell(r.in50 == null ? '—' : num(r.in50 * 100, 0) + '%', r.gates?.coverage_50)}</td>
      <td>${cell(r.in90 == null ? '—' : num(r.in90 * 100, 0) + '%', r.gates?.coverage_90)}</td>
      <td>${cell(r.median_calibration == null ? '—' : num(r.median_calibration * 100, 0) + '%', r.gates?.median_centering)}</td>
      <td>${cell(r.tail_left == null ? '—' : num(r.tail_left * 100, 0) + '/' + num(r.tail_right * 100, 0) + '%', r.gates?.tail_symmetry)}</td>
      <td style="text-align:left;white-space:normal">${badge({ status: r.gate_status })}<div class="health-evidence">${hz(r.verdict)}</div></td>
    </tr>`).join('')}</tbody></table></div>
    <div class="sticker" style="margin-top:9px">Passing means no practically material miscalibration was detected at the stated gate—not proof that the model is calibrated. PIT p-values use an independence approximation and are not a family-wise certification.</div>`;
}

export function renderLevelHealth(v: any): string {
  const rows = v?.tiers || [];
  if (!rows.length) return '<div class="empty">No expired level calls yet — hold rates appear after their horizons resolve</div>';
  const badge = (gate: any) => `<span class="gate-badge ${gate?.status || 'insufficient_sample'}">${hz(gate?.status || 'insufficient_sample')}</span>`;
  const p = (gate: any) => gate?.p_value == null ? 'p —' : gate.p_value < 0.001 ? 'p&lt;.001' : `p=${num(gate.p_value, 3)}`;
  return `<div class="health-policy"><span><b>Independent unit</b> · one declaration per exact settlement</span><span><b>Test</b> · exact Poisson-binomial vs each declared probability</span></div>
    <div class="table-scroll"><table class="health-table"><tr><th>Bucket</th><th>Basis / event</th><th>Side</th><th>Tier</th><th>Settlements</th><th>Declared</th><th>Held</th><th>99% held-rate CI</th><th>Gap</th><th>Gate</th></tr><tbody>${rows.map((r: any) => `<tr>
    <td>${hz(r.bucket)}</td><td>${hz(r.basis || 'terminal')}<div class="sticker">${hz(r.event || (r.side === 'SUPPORT' ? 'finish above' : 'finish below'))}</div></td><td><span class="pill ${r.side === 'SUPPORT' ? 'up' : 'down'}">${hz(r.side)}</span></td><td>${hz(r.tier)}</td><td>${r.n}</td>
    <td class="mono">${num(r.declared * 100, 0)}%</td><td class="mono">${num(r.held_rate * 100, 0)}%</td>
    <td class="mono">${r.gate?.confidence_interval ? `${num(r.gate.confidence_interval.low * 100, 0)}–${num(r.gate.confidence_interval.high * 100, 0)}%` : '—'}</td>
    <td class="mono ${cls(r.gap)}">${r.gap >= 0 ? '+' : ''}${num(r.gap * 100, 1)}pp</td>
    <td style="text-align:left;white-space:normal">${badge(r.gate)}<div class="health-evidence">${p(r.gate)} · ${hz(r.verdict)}</div></td></tr>`).join('')}</tbody></table></div>
    <div class="sticker" style="margin-top:9px">Repeated intraday declarations resolving to the same settlement are de-duplicated and do not inflate n.</div>`;
}

export function renderContagion(v: any): string {
  const rows = v?.links || [];
  if (!rows.length) return '<div class="empty">Cross-asset spot history is warming up</div>';
  return `<div class="sticker" style="margin-bottom:8px">base ${v.base} · ${v.window} · ${v.bucket} buckets · n=${v.sampleSize}</div>
    ${rows.map((r: any) => `<div class="scalerow"><div class="lbl"><b>${r.asset}</b></div><div class="track"><span style="width:${Math.min(100, Math.abs(r.correlation) * 100)}%;background:var(--${r.correlation < 0 ? 'red' : 'teal'})"></span></div><div class="val mono" style="width:130px">β ${num(r.beta, 2)} · ρ ${num(r.correlation, 2)}</div></div>`).join('')}`;
}

export function renderDistributionShift(v: any): string {
  const windows = v?.windows ? Object.values(v.windows) as any[] : [];
  if (!v || !windows.length) return '<div class="empty">Exact-series distribution history is unavailable</div>';
  const signed = (x: any, suffix = '') => x == null ? '—' : `${x >= 0 ? '+' : ''}${num(x, 2)}${suffix}`;
  const rows = windows.map((window) => `<tr>
    <td class="mono">${window.window}</td>
    <td class="mono">${window.baseline_at ? new Date(window.baseline_at).toLocaleString() : '—'}</td>
    <td class="mono">${window.median_then == null ? '—' : usd(window.median_then)}</td>
    <td class="mono ${cls(window.change_pct)}">${signed(window.change_pct, '%')}</td>
    <td class="mono ${cls(window.rate_pct_per_day)}">${signed(window.rate_pct_per_day, '%/d')}</td>
    <td>${window.status === 'available' ? '<span class="pill up">available</span>' : `<span class="pill flat">${hz(window.reason_code)}</span>`}</td>
  </tr>`).join('');
  return `<div style="margin-bottom:10px"><span class="provenance derived">derived</span><span class="sticker">${v.series_id} · settles ${new Date(v.expires_at).toLocaleString()}</span></div>
    <div class="metric-grid compact-grid"><div class="card"><div class="k">Median now</div><div class="v">${usd(windows[0]?.median_now)}</div><div class="s">observed ${new Date(v.observed_at).toLocaleString()}</div></div></div>
    <table><tr><th>Window</th><th>Baseline timestamp</th><th>Median then</th><th>Change</th><th>Daily rate</th><th>Availability</th></tr><tbody>${rows}</tbody></table>
    <div class="sticker muted" style="margin-top:8px">${v.provenance?.baseline_rule || ''}</div>`;
}

export function renderNarrativeHeatmap(v: any): string {
  const narratives = v?.narratives || [];
  const assets = v?.assets || [];
  if (!narratives.length || !assets.length) return '<div class="empty">No narrative exposures yet</div>';
  const head = assets.map((a: string) => `<th>${a}</th>`).join('');
  const body = narratives.map((n: any) => {
    const cells = new Map((n.cells || []).map((c: any) => [c.asset, c]));
    const matrix = assets.map((a: string) => {
      const c: any = cells.get(a);
      if (!c) return '<td class="muted">·</td>';
      const bearish = c.direction === 'bearish';
      return `<td><span class="pill ${bearish ? 'down' : 'up'}">${bearish ? '−' : '+'}${num(c.exposure * 100, 0)}</span></td>`;
    }).join('');
    return `<tr><td style="text-align:left;white-space:normal"><b>${n.label}</b></td><td class="mono ${cls(n.momentum)}">${n.momentum == null ? '—' : signedPct(n.momentum)}</td><td class="mono ${cls(n.capital_flow)}">${n.capital_flow == null ? '—' : num(n.capital_flow, 1)}</td>${matrix}</tr>`;
  }).join('');
  return `<table><tr><th style="text-align:left">Narrative</th><th>Momentum</th><th>Cap flow</th>${head}</tr><tbody>${body}</tbody></table>
    <div class="sticker" style="margin-top:8px">cell = signed conviction exposure · green bullish · red bearish</div>`;
}

export function renderNarrativeCorrelations(rows: any[]): string {
  if (!rows?.length) return '<div class="empty">Narrative correlation history is warming up</div>';
  const body = rows.flatMap((n: any) => (n.correlatedAssets || []).map((r: any) => ({ ...r, narrativeLabel: n.label || n.narrative })))
    .sort((a: any, b: any) => (b.impactStrength || 0) - (a.impactStrength || 0))
    .map((r: any) => `<tr><td style="text-align:left">${r.narrativeLabel}</td><td><b>${r.asset}</b></td><td class="mono ${cls(r.correlation)}">${r.correlation >= 0 ? '+' : ''}${num(r.correlation, 3)}</td><td class="mono">${num(r.impactStrength * 100, 1)}%</td><td class="mono muted">${r.sampleSize}</td></tr>`).join('');
  if (!body) return '<div class="empty">No narrative/asset links yet</div>';
  return `<table><tr><th style="text-align:left">Narrative</th><th>Asset</th><th>ρ</th><th>Impact</th><th>n</th></tr><tbody>${body}</tbody></table>
    <div class="sticker" style="margin-top:8px">ρ compares changes in narrative probability with changes in spot; impact = |ρ|</div>`;
}

function signedPct(v: number): string {
  return `${v >= 0 ? '+' : ''}${num(v * 100, 1)}%`;
}

// Distribution-fitted descriptive features. The headline and broad bucket rows
// point to one explicitly selected exact-settlement fit.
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
    : `<div class="muted">No exact-settlement series has enough usable markets yet</div>`;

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
    h && h.dispersion_gap != null
      ? `<div class="sticker" style="margin-top:8px">Dispersion gap <b class="mono ${cls(h.dispersion_gap)}">${num(h.dispersion_gap, 3)}</b> · fitted width − realized-vol anchor</div>`
      : '';
  const src = v.source ? `<div class="sticker muted" style="margin-top:6px">source: ${v.source} · canonical selected-settlement interpretation</div>` : '';
  return head + table + disTable + divg + src;
}

export function renderHolders(h: any): string {
  if (!h || !h.outcomes || !h.outcomes.length) return '<div class="empty">No holder data for this market</div>';
  const freshness = h.freshness || {};
  const isFresh = freshness.status === 'fresh';
  const freshnessLabel = isFresh ? 'FRESH' : freshness.status === 'stale' ? 'STALE' : 'INVALID AGE';
  const freshnessClass = isFresh ? 'green' : freshness.status === 'stale' ? 'gold' : 'red';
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

  // Size-cohort share comes from the API's explicit grouping: whales,
  // dolphins and insider-classified wallets versus shrimps.
  const bigPct = (o: any) => { const c = o.composition || {}; return c.large_wallets?.pct ?? (((c.whales?.pct) || 0) + ((c.dolphins?.pct) || 0)); };
  const comp = ws.map((o: any) => `<div class="scalerow"><div class="lbl ${segColor(o.name)}" style="min-width:52px">${o.name}</div>
      <div class="track"><span style="width:${Math.min(100, bigPct(o))}%;background:var(--${segColor(o.name)})"></span></div>
      <div class="val mono">${num(bigPct(o), 0)}% large</div></div>`).join('');

  const holders = ws
    .flatMap((o: any) => (o.top_holders || []).map((t: any) => ({ ...t, sd: o.name })))
    .sort((a: any, b: any) => (b.aum_usd || 0) - (a.aum_usd || 0))
    .slice(0, 6);
  const rows = holders.map((t: any) => `<tr><td style="text-align:left">${t.name || (t.wallet_address ? t.wallet_address.slice(0, 8) + '…' : '—')}</td>
    <td><span class="pill ${t.sd === 'Up' ? 'up' : t.sd === 'Down' ? 'down' : 'flat'}">${t.sd}</span></td>
    <td class="mono muted">${hz(t.holder_class)}</td>
    <td class="mono">${usd(t.aum_usd)}</td>
    <td class="mono ${cls(t.pnl_usd)}">${t.pnl_usd == null ? '—' : usd(t.pnl_usd)}</td></tr>`).join('');

  const outcomeHolderRows = outs.reduce((a: number, o: any) => a + (o.holders || 0), 0);
  return `
    <div><span class="pill ${pillCls}">${leanLabel}</span> <span class="sticker">${usd(top?.aum_usd)} vs ${usd(second?.aum_usd)} AUM</span> <span class="pill ${freshnessClass}">${freshnessLabel}</span></div>
    ${isFresh ? '' : `<div class="sticker ${freshnessClass}" style="margin-top:8px">Source snapshot is ${freshness.age_seconds == null ? 'missing a valid capture time' : num(freshness.age_seconds / 60, 1) + ' minutes old'}; displayed for inspection but excluded from derived holder metrics.</div>`}
    <div class="bar" style="height:16px;margin:10px 0">${bar}</div>
    <div class="legend">${legend}</div>
    <div class="sticker" style="margin:12px 0 4px"><span class="provenance observed">observed</span>SIZE-COHORT SHARE — whales + dolphins + insider-classified wallets by side</div>
    ${comp}
    <div class="sticker" style="margin:12px 0 4px">TOP HOLDERS</div>
    ${rows ? `<table><tr><th>Holder</th><th>Side</th><th>Class</th><th>AUM</th><th>PnL</th></tr><tbody>${rows}</tbody></table>` : '<div class="empty">Wallet-level rows will appear after the next full holder snapshot refresh</div>'}
    <div class="sticker" style="margin-top:6px">${outcomeHolderRows || '—'} outcome-holder records (not deduplicated wallets) · captured ${h.captured_at ? new Date(h.captured_at).toLocaleString() : '—'}${h.synced_at ? ' · synced ' + new Date(h.synced_at).toLocaleString() : ''}${freshness.upstream_lag_seconds != null ? ' · upstream lag ' + num(freshness.upstream_lag_seconds / 60, 1) + 'm' : ''}${h.market?.question ? ' · ' + h.market.question : ''}</div>
    <div class="sticker muted" style="margin-top:4px">Wallet-size and insider-candidate classifications describe source cohorts; they do not establish information advantage.</div>`;
}

export function renderTail(t: any): string {
  if (!t || !Array.isArray(t.thresholds) || !t.thresholds.length) return '<div class="empty">No canonical fitted tail for this asset yet</div>';
  const rows = t.thresholds.map((l: any) => `<div class="scalerow"><div class="lbl">−${l.drop_pct}%</div>
    <div class="track"><span style="width:${l.probability_finish_below * 100}%;background:var(--red)"></span></div>
    <div class="val mono">${num(l.probability_finish_below * 100, 1)}%</div></div>`).join('');
  const q = t.quantile_loss || {}, es = t.expected_shortfall || {}, bal = t.tail_balance_10pct || {};
  const metric = (label: string, value: any, detail: string) => `<div class="card"><div class="k">${label}</div><div class="v mono">${value == null ? '—' : `${value >= 0 ? '+' : ''}${num(value, 1)}%`}</div><div class="s">${detail}</div></div>`;
  return `<div><span class="provenance fitted">canonical</span><span class="sticker">settles ${t.expires_at ? new Date(t.expires_at).toLocaleString() : '—'} · ${t.model_version}</span></div>
    <div style="margin-top:8px">${rows}</div>
    <div class="metric-grid compact-grid" style="margin-top:10px">${metric('5% quantile loss', q.p05_return_pct, `P5 price ${usd(q.p05_price)}`)}${metric('ES 5%', es.p05_return_pct, `mean price in worst 5% ${usd(es.p05_mean_price)}`)}
      <div class="card"><div class="k">10% tail balance</div><div class="v mono">${bal.downside_to_upside_ratio == null ? '—' : num(bal.downside_to_upside_ratio, 2) + '×'}</div><div class="s">P(−10%) / P(+10%)</div></div></div>
    <div class="sticker" style="margin-top:6px">Terminal CDF measurements only. No composite risk score or trading recommendation.</div>`;
}

export function renderCanonicalLevels(levels: any[]): string {
  if (!Array.isArray(levels) || !levels.length) return EMPTY;
  const row = (l: any, tag: string, basis: string) => `<div class="scalerow"><div class="lbl ${l.strength === 'decent' ? 'muted' : basis === 'barrier' ? 'gold' : tag.includes('LOWER') ? 'green' : 'red'}" style="width:auto;min-width:110px">${tag}</div>
    <div class="val mono" style="width:auto;flex:1;text-align:left">${usd(l.price)}</div>
    <div class="sticker" style="width:auto"><span class="provenance ${basis === 'barrier' ? 'observed' : 'derived'}">${basis}</span>${hz(l.strength)} · ${num(l.certainty * 100, 1)}%</div></div>`;
  return levels.map((w: any) => {
    const rows = [
      ...(w.support || []).map((l: any) => row(l, 'FINISH ABOVE', 'terminal')),
      ...(w.resistance || []).map((l: any) => row(l, 'FINISH BELOW', 'terminal')),
      ...(w.barrier_support || []).map((l: any) => row(l, 'NO DIP TO', 'barrier')),
      ...(w.barrier_resistance || []).map((l: any) => row(l, 'NOT REACH', 'barrier')),
    ].join('');
    if (!rows) return '';
    const expiry = w.expiry_date ? new Date(w.expiry_date).toLocaleString() : 'unknown settlement';
    return `<div style="margin-bottom:12px"><div class="muted" style="font-size:11px;margin-bottom:4px">${hz(w.bucket)} <span class="sticker">settles ${expiry}</span></div>${rows}</div>`;
  }).join('') + `<div class="sticker"><span class="provenance derived">canonical</span>Terminal settlement and path-barrier events are separate. Certainty describes the named event, not a trading level.</div>`;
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

export function renderMarketDisagreements(v2: any, shift: any, holders: any): string {
  const h = v2?.headline;
  const dis = Array.isArray(h?.dislocations) ? [...h.dislocations].sort((a: any, b: any) => Math.abs(b.residual || 0) - Math.abs(a.residual || 0)) : [];
  const outcomes = holders?.freshness?.status === 'fresh' && Array.isArray(holders?.outcomes) ? holders.outcomes : [];
  const yes = outcomes.find((outcome: any) => String(outcome.label).toLowerCase() === 'yes');
  const no = outcomes.find((outcome: any) => String(outcome.label).toLowerCase() === 'no');
  const large = (outcome: any) => outcome?.composition?.large_wallets?.aum_usd ?? ((outcome?.composition?.whales?.aum_usd ?? 0) + (outcome?.composition?.dolphins?.aum_usd ?? 0) + (outcome?.composition?.insiders?.aum_usd ?? 0));
  const small = (outcome: any) => outcome?.composition?.small_wallets?.aum_usd ?? outcome?.composition?.shrimps?.aum_usd ?? 0;
  const largeTotal = large(yes) + large(no);
  const smallTotal = small(yes) + small(no);
  const holderGap = largeTotal > 0 && smallTotal > 0 ? large(yes) / largeTotal - small(yes) / smallTotal : null;
  const medianChange24h = shift?.windows?.['24h']?.change_pct ?? null;
  const cards = [
    `<div class="card"><div class="k">Fit vs quote</div><div class="v">${dis.length}</div><div class="s">residuals above the model threshold</div></div>`,
    `<div class="card"><div class="k">Largest residual</div><div class="v mono ${cls(dis[0]?.residual)}">${dis.length ? `${dis[0].residual >= 0 ? '+' : ''}${num(dis[0].residual * 100, 1)}pp` : '—'}</div><div class="s">model probability − market probability</div></div>`,
    `<div class="card"><div class="k">Median change · 24h</div><div class="v mono ${cls(medianChange24h)}">${medianChange24h == null ? '—' : `${medianChange24h >= 0 ? '+' : ''}${num(medianChange24h, 2)}%`}</div><div class="s">selected exact-series fitted median</div></div>`,
    `<div class="card"><div class="k">Holder-cohort difference</div><div class="v mono ${cls(holderGap)}">${holderGap == null ? '—' : `${holderGap >= 0 ? '+' : ''}${num(holderGap * 100, 1)}pp`}</div><div class="s">large-holder minus small-holder YES allocation</div></div>`,
  ].join('');
  const table = dis.length ? `<table><tr><th>Market</th><th>Fitted P</th><th>Market P</th><th>Residual</th><th>Weight</th></tr><tbody>${dis.slice(0, 12).map((x: any) => `<tr>
    <td style="text-align:left" class="mono" title="${x.marketId}">${String(x.marketId).slice(0, 14)}…</td>
    <td class="mono">${num(x.modelP * 100, 1)}%</td><td class="mono">${num(x.marketP * 100, 1)}%</td>
    <td class="mono ${cls(x.residual)}">${x.residual >= 0 ? '+' : ''}${num(x.residual * 100, 1)}pp</td><td class="mono">${num(x.weight, 2)}</td></tr>`).join('')}</tbody></table>` : '<div class="empty">No fitted-versus-market residuals above the configured threshold</div>';
  return `<div class="metric-grid">${cards}</div><div class="sticker" style="margin:14px 0 6px"><span class="provenance fitted">fitted</span>MODEL–MARKET RESIDUALS</div>${table}
    <div class="sticker muted" style="margin-top:8px">These measurements identify differences between inputs; they do not prescribe how the differences will close.</div>`;
}

export function renderFeaturedMetrics(ad: any): string {
  const apiItems = Array.isArray(ad?.featuredMetrics?.items) ? ad.featuredMetrics.items : [];
  if (apiItems.length) {
    const showValue = (m: any) => {
      if (m.value == null) return '—';
      if (m.unit === 'usd') return usd(m.value);
      if (m.unit === 'probability') return `${num(m.value * 100, 1)}%`;
      if (m.unit === 'probability_points') return `${m.value >= 0 ? '+' : ''}${num(m.value * 100, 1)}pp`;
      if (m.unit === 'percent') return `${m.value >= 0 ? '+' : ''}${num(m.value, 2)}%`;
      if (m.unit === 'percentile_score') return `${num(m.value, 0)}/100`;
      return num(m.value);
    };
    return apiItems.map((m: any) => `<div class="feature-row">
      <span class="provenance ${m.provenance}">${m.provenance}</span>
      <div class="feature-copy"><b>${m.label}</b><span>${m.methodology}${m.window ? ` · ${m.window}` : ''}${m.status !== 'available' ? ` · ${String(m.status).replace('_', ' ')}` : ''}</span></div>
      <strong class="mono">${showValue(m)}</strong></div>`).join('') +
      '<div class="sticker muted" style="margin-top:8px">Featured by magnitude and availability only. The API explicitly returns recommendation: null.</div>';
  }
  return '<div class="empty">No canonical selected-settlement featured metrics are available</div>';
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
