'use client';
import { useEffect, useMemo, useState } from 'react';
import { ASSETS, hz, num, sigClass } from '@/lib/format';
import { api, tryApi, ENV_API_KEY } from '@/lib/api';
import * as P from '@/lib/panels';
import dynamic from 'next/dynamic';
const LevelsHeatmap = dynamic(() => import('./LevelsHeatmap'), { ssr: false });
const DistributionCurve = dynamic(() => import('./DistributionCurve'), { ssr: false });
const TermStructureChart = dynamic(() => import('./TermStructureChart'), { ssr: false });
const DistributionHistoryChart = dynamic(() => import('./DistributionHistoryChart'), { ssr: false });
const PredictionMarketChain = dynamic(() => import('./PredictionMarketChain'), { ssr: false });
const ProbabilitySurface = dynamic(() => import('./ProbabilitySurface'), { ssr: false });
const RepricingWorkspace = dynamic(() => import('./RepricingWorkspace'), { ssr: false });
const ScenarioLab = dynamic(() => import('./ScenarioLab'), { ssr: false });

type NavItem = { v: string; label: string; ic: string; badge?: string };
type Group = { group: string; items: NavItem[] };
const NAV: Group[] = [
  { group: 'DASHBOARD', items: [
    { v: 'overview', label: 'Overview', ic: '◎' },
    { v: 'surface', label: 'Probability Surface', ic: '⌁' },
    { v: 'ladder', label: 'Market Ladder', ic: '☷' },
    { v: 'repricing', label: 'Repricing', ic: '⇄' },
    { v: 'holders', label: 'Holder Positioning', ic: '◆' },
    { v: 'quality', label: 'Data Quality', ic: '✓' },
  ] },
];

const LABS: NavItem[] = [
  { v: 'scenario', label: 'Scenario Lab', ic: '◇', badge: 'LAB' },
  { v: 'featured', label: 'Featured Metrics', ic: '✦' },
  { v: 'narratives', label: 'Narratives', ic: '❝' },
  { v: 'live', label: 'Live Measurements', ic: '≈', badge: 'LIVE' },
  { v: 'disagreements', label: 'Disagreements', ic: '⤬' },
];

const VIEW_META: Record<string, { title: string; description: string; scope: string }> = {
  overview: { title: 'Market Overview', description: 'A compact read of the selected Polymarket-implied terminal distribution.', scope: 'selected exact settlement' },
  surface: { title: 'Probability Surface', description: 'The fitted BTC terminal-price distribution, its history, term structure, levels and tails.', scope: 'selected settlement + exact-series term structure' },
  ladder: { title: 'Market Ladder', description: 'Raw contracts, executable quotes and fitted-input provenance kept distinct.', scope: 'selected exact settlement' },
  repricing: { title: 'Repricing', description: 'How the selected distribution and the wider open BTC market universe are changing.', scope: 'selected settlement + all open BTC markets' },
  holders: { title: 'Holder Positioning', description: 'Freshness-gated wallet-cohort allocation without claims of information advantage.', scope: 'holder-covered market at selected settlement' },
  quality: { title: 'Data Quality', description: 'Freshness, coverage, identification and realized calibration diagnostics.', scope: 'quality and operations' },
  featured: { title: 'Featured Metrics', description: 'Notable observed, derived and fitted measurements—never recommendations.', scope: 'selected exact settlement' },
  scenario: { title: 'Scenario Lab', description: 'Build a BTC settlement scenario and see what binary contracts would cost and pay.', scope: 'selected exact settlement · simulated' },
  disagreements: { title: 'Measurement Disagreements', description: 'Descriptive differences between quotes, fitted probabilities and holder cohorts.', scope: 'selected exact settlement' },
  narratives: { title: 'Narratives', description: 'Theme-level aggregates across their own explicitly separate market universe.', scope: 'narrative market universe' },
  live: { title: 'Live Measurements', description: 'Realtime market and distribution measurements with recommendations excluded.', scope: 'event stream' },
  settings: { title: 'Settings', description: 'Local dashboard connection preferences.', scope: 'browser-local configuration' },
};

const VALID_VIEWS = new Set([...NAV.flatMap((group) => group.items.map((item) => item.v)), ...LABS.map((item) => item.v), 'settings']);
const LEGACY_VIEW_MAP: Record<string, string> = {
  distribution: 'surface', levels: 'surface', sentiment: 'surface',
  chain: 'ladder', flow: 'repricing', health: 'quality', cross: 'overview',
};

const H = ({ html, className }: { html: string; className?: string }) => (
  <div className={className} dangerouslySetInnerHTML={{ __html: html }} />
);

type Ev = { id: string; ts: string; event: string; who: string; extra: string };
type RequestSpec = [key: string, path: string];

const STREAM_CHANNELS = [
  'measurements.updated', 'market.updated', 'volatility.changed',
  'narrative.shifted', 'regime.changed', 'surprise.detected', 'distribution.shifted',
] as const;

async function fetchNamed(specs: RequestSpec[], signal: AbortSignal): Promise<Record<string, any>> {
  const values = await Promise.all(specs.map(([, path]) => tryApi(path, { signal })));
  return Object.fromEntries(specs.map(([key], index) => [key, values[index]]));
}

export default function Dashboard() {
  const [asset, setAsset] = useState('BTC');
  const [view, setView] = useState('overview');
  const [seriesId, setSeriesId] = useState('');
  const [apiKey, setApiKey] = useState(ENV_API_KEY);
  const [keyDraft, setKeyDraft] = useState(ENV_API_KEY);
  const [updated, setUpdated] = useState('—');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ status?: number; message: string } | null>(null);
  const [live, setLive] = useState(false);
  const [events, setEvents] = useState<Ev[]>([]);
  const [gd, setGd] = useState<any>({});
  const [ad, setAd] = useState<any>({});
  const [refreshTick, setRefreshTick] = useState(0);
  const [navOpen, setNavOpen] = useState(false);
  const [labsOpen, setLabsOpen] = useState(false);
  const [timeWindow, setTimeWindow] = useState<'1h' | '4h' | '24h' | '7d'>('4h');

  // hydrate persisted prefs after mount (avoids SSR mismatch)
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const requestedViewRaw = params.get('view') || localStorage.getItem('imp_view') || 'overview';
    const requestedView = LEGACY_VIEW_MAP[requestedViewRaw] || requestedViewRaw;
    const requestedSeries = params.get('series') || '';
    const requestedWindow = params.get('window');
    setAsset('BTC');
    setView(VALID_VIEWS.has(requestedView) ? requestedView : 'overview');
    setSeriesId(requestedSeries.startsWith('BTC:') ? requestedSeries : '');
    if (requestedWindow === '1h' || requestedWindow === '4h' || requestedWindow === '24h' || requestedWindow === '7d') setTimeWindow(requestedWindow);
    setLabsOpen(LABS.some((item) => item.v === requestedView));
    localStorage.setItem('imp_asset', 'BTC');
    const k = localStorage.getItem('imp_key') || ENV_API_KEY;
    setApiKey(k);
    setKeyDraft(k);
  }, []);

  const sq = useMemo(() => (seriesId ? `?series_id=${encodeURIComponent(seriesId)}` : ''), [seriesId]);

  // Fetch the canonical bundle plus only the endpoints consumed by the visible
  // page. Polling aligns with the 60-second fit cycle and aborts stale requests
  // when asset, settlement, view, or API key changes.
  useEffect(() => {
    const controller = new AbortController();
    let alive = true;
    let running = false;
    const run = async () => {
      if (running) return;
      running = true;
      setLoading(true);
      try {
        const a = asset;
        const adSpecs: RequestSpec[] = [];
        const gdSpecs: RequestSpec[] = [];
        if (view === 'repricing') adSpecs.push(
          ['flow', `/flow?asset=${a}&limit=12`], ['surprises', `/top-surprises?asset=${a}&limit=10`],
          ['repricing', `/repricing?asset=${a}&limit=200`],
        );
        else if (view === 'narratives') gdSpecs.push(['narratives', '/narratives'], ['narrativeHeatmap', '/narratives/heatmap']);
        else if (view === 'quality') adSpecs.push(
          ['modelHealth', `/assets/${a}/model-health`], ['levelHealth', `/assets/${a}/level-health`],
          ['productionHealth', '/model/production-health'], ['classificationAudit', `/model/classification-audit?asset=${a}`],
          ['debiasHealth', '/model/debias-health'],
        );
        const bundlePath = `/assets/${a}/dashboard${sq ? `${sq}&limit=120` : '?limit=120'}`;
        const [dashboardBundle, nextAd, nextGd] = await Promise.all([
          api(bundlePath, { signal: controller.signal }),
          fetchNamed(adSpecs, controller.signal),
          fetchNamed(gdSpecs, controller.signal),
        ]);
        if (!alive || controller.signal.aborted) return;

        if (view === 'narratives' && Array.isArray(nextGd.narratives)) {
          const correlations = await Promise.all(nextGd.narratives.map((n: any) =>
            tryApi(`/narratives/${encodeURIComponent(n.key)}/correlation`, { signal: controller.signal })));
          nextGd.narrativeCorrelations = correlations.filter(Boolean);
        }
        const canonical = {
          dashboardBundle,
          distribution: dashboardBundle?.distribution ?? null,
          tail: dashboardBundle?.tail_surface ?? null,
          sentimentV2: dashboardBundle?.sentiment_core ?? null,
          marketState: dashboardBundle?.market_state ?? null,
          termStructure: dashboardBundle?.term_structure ?? null,
          distributionHistory: dashboardBundle?.distribution_history ?? null,
          allMarkets: dashboardBundle?.raw_markets ?? [],
          rawChainProvenance: dashboardBundle?.raw_chain_provenance ?? null,
          holders: dashboardBundle?.holder_snapshot ?? null,
          distributionShift: dashboardBundle?.distribution_shift ?? null,
          featuredMetrics: dashboardBundle?.featured_metrics ?? null,
          repricing: Array.isArray(nextAd.repricing) ? nextAd.repricing : nextAd.repricing?.data ?? [],
          surprises: Array.isArray(nextAd.surprises) ? nextAd.surprises : nextAd.surprises?.data ?? [],
        };
        setAd((previous: any) => ({ ...previous, ...nextAd, ...canonical }));
        setGd((previous: any) => ({ ...previous, ...nextGd }));
        if (alive) {
          setLoadError(null);
          setUpdated('updated ' + new Date().toLocaleTimeString());
        }
      } catch (error: any) {
        if (!alive || controller.signal.aborted || error?.name === 'AbortError') return;
        const status = typeof error?.status === 'number' ? error.status : undefined;
        const message = status === 401 || status === 403
          ? 'The dashboard API key is missing or invalid. Update it in Settings.'
          : status === 404 && seriesId
            ? 'This settlement is no longer available. Switch to the latest canonical settlement.'
            : status === 429
              ? 'The API rate limit was reached. The dashboard will retry automatically.'
              : status && status >= 500
                ? 'The measurement API is temporarily unavailable. The dashboard will retry automatically.'
                : 'The dashboard could not reach the measurement API. Check the API origin and network connection.';
        setLoadError({ status, message });
      } finally {
        if (alive) setLoading(false);
        running = false;
      }
    };
    void run();
    const id = setInterval(() => void run(), 60_000);
    return () => { alive = false; controller.abort(); clearInterval(id); };
  }, [asset, view, sq, apiKey, refreshTick]);

  // Realtime events are invalidation hints and a descriptive event tape. Metric
  // values always come from the canonical HTTP bundle above.
  useEffect(() => {
    setLive(false);
    const url = process.env.NEXT_PUBLIC_WS_URL || `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws/stream`;
    let ws: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    let refreshDebounce: ReturnType<typeof setTimeout> | null = null;
    let attempts = 0;
    let stopped = false;
    const seen = new Set<string>();
    const remember = (id: string) => {
      if (seen.has(id)) return false;
      seen.add(id);
      if (seen.size > 500) seen.delete(seen.values().next().value!);
      return true;
    };
    const scheduleReconnect = () => {
      if (stopped || retry) return;
      const delay = Math.min(30_000, 1_000 * 2 ** Math.min(attempts++, 5)) + Math.floor(Math.random() * 500);
      retry = setTimeout(() => { retry = null; connect(); }, delay);
    };
    const connect = () => {
      if (stopped || ws?.readyState === WebSocket.OPEN || ws?.readyState === WebSocket.CONNECTING) return;
      try {
        ws = new WebSocket(url);
        ws.onopen = () => ws?.send(JSON.stringify({ action: 'subscribe', channels: STREAM_CHANNELS, assets: [asset] }));
        ws.onclose = () => { ws = null; setLive(false); scheduleReconnect(); };
        ws.onerror = () => ws?.close();
        ws.onmessage = (e) => {
          let m: any; try { m = JSON.parse(e.data); } catch { return; }
          if (m.event === 'welcome') return;
          if (m.event === 'subscribed') { attempts = 0; setLive(true); return; }
          if (m.event === 'error') { setLive(false); return; }
          if (m.version !== 1 || typeof m.id !== 'string' || !STREAM_CHANNELS.includes(m.event) || !remember(m.id)) return;
          const d = m.data || {};
          if (m.event === 'measurements.updated' && d.asset === asset) {
            if (refreshDebounce) clearTimeout(refreshDebounce);
            refreshDebounce = setTimeout(() => setRefreshTick((value) => value + 1), 750);
          }
          const who = d.asset || (d.assets && d.assets[0]) || d.regime || d.label || '';
          const extra = [d.probability != null ? num(d.probability * 100, 0) + '%' : '', d.delta != null ? 'Δ' + num(d.delta * 100, 1) + 'pt' : '', d.signal ? hz(d.signal) : d.to ? hz(d.to) : ''].filter(Boolean).join(' ');
          setEvents((prev) => [{ id: m.id, ts: m.ts, event: m.event, who, extra }, ...prev].slice(0, 80));
        };
      } catch { setLive(false); scheduleReconnect(); }
    };
    const reconnectNow = () => {
      if (retry) { clearTimeout(retry); retry = null; }
      connect();
    };
    window.addEventListener('online', reconnectNow);
    connect();
    return () => {
      stopped = true;
      window.removeEventListener('online', reconnectNow);
      if (retry) clearTimeout(retry);
      if (refreshDebounce) clearTimeout(refreshDebounce);
      const current = ws;
      ws = null;
      if (current) { current.onclose = null; current.close(); }
    };
  }, [asset]);

  const syncLocation = (nextAsset: string, nextView: string, nextSeries: string, nextWindow = timeWindow) => {
    const params = new URLSearchParams();
    params.set('asset', nextAsset);
    params.set('view', nextView);
    if (nextSeries) params.set('series', nextSeries);
    if (nextView === 'repricing') params.set('window', nextWindow);
    history.replaceState(null, '', `?${params.toString()}`);
  };
  const pickView = (v: string) => {
    setView(v); setNavOpen(false); localStorage.setItem('imp_view', v);
    syncLocation(asset, v, seriesId);
  };
  const pickSeries = (nextSeries: string) => {
    setSeriesId(nextSeries);
    syncLocation(asset, view, nextSeries);
  };
  const pickTimeWindow = (nextWindow: '1h' | '4h' | '24h' | '7d') => {
    setTimeWindow(nextWindow);
    syncLocation(asset, view, seriesId, nextWindow);
  };
  const saveKey = () => { setApiKey(keyDraft.trim()); localStorage.setItem('imp_key', keyDraft.trim()); };

  const exactSeries = Array.isArray(ad.dashboardBundle?.series_options) ? ad.dashboardBundle.series_options : [];
  const selectedSeries = seriesId || ad.dashboardBundle?.scope?.series_id || '';
  const page = VIEW_META[view] || VIEW_META.overview;
  const scope = ad.dashboardBundle?.scope;
  const availability = ad.dashboardBundle?.availability?.status || 'unavailable';

  const Panel = ({ title, tag, html, onClick, className }: { title: string; tag?: string; html: string; onClick?: any; className?: string }) => (
    <div className="panel">
      <h3>{title}{tag ? <span className="tag">{tag}</span> : null}</h3>
      <div className={['panel-content', className].filter(Boolean).join(' ')} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );

  return (
    <>
      {navOpen ? <button className="nav-scrim" aria-label="Close navigation" onClick={() => setNavOpen(false)} /> : null}
      <nav className={'sidebar' + (navOpen ? ' open' : '')} aria-label="Analytics navigation">
        <div className="side-brand"><span className="brand-word">IMPLIED<span>.</span></span></div>
        <div className="side-product">What prediction markets imply.</div>
        {NAV.map((g) => (
          <div className="nav-group" key={g.group}>
            <div className="side-group-label">{g.group}</div>
            {g.items.map((it) => (
              <button key={it.v} className={'navitem' + (view === it.v ? ' active' : '')} onClick={() => pickView(it.v)} aria-current={view === it.v ? 'page' : undefined}>
                <span className="ic">{it.ic}</span> {it.label}
                {it.badge ? <span className="badge">{it.badge}</span> : null}
              </button>
            ))}
          </div>
        ))}
        <div className="nav-group labs-group">
          <button className="side-group-toggle" onClick={() => setLabsOpen((open) => !open)} aria-expanded={labsOpen} aria-controls="labs-navigation">
            <span>LABS</span><span aria-hidden="true">{labsOpen ? '−' : '+'}</span>
          </button>
          {labsOpen ? <div id="labs-navigation">
            {LABS.map((it) => (
              <button key={it.v} className={'navitem' + (view === it.v ? ' active' : '')} onClick={() => pickView(it.v)} aria-current={view === it.v ? 'page' : undefined}>
                <span className="ic">{it.ic}</span> {it.label}
                {it.badge ? <span className="badge">{it.badge}</span> : null}
              </button>
            ))}
          </div> : null}
        </div>
        <div className="side-foot">
          <div className="side-contract">Measurements only<br />No trade recommendations</div>
        </div>
      </nav>

      <div className="content">
        <header className="topbar">
          <button className="mobile-nav" onClick={() => setNavOpen(true)} aria-label="Open navigation">☰</button>
          <div className="asset-tabs" aria-label="Asset selector">
            {ASSETS.map((a) => (
              <button key={a} className={'asset-tab' + (a === 'BTC' ? ' active' : ' coming-soon')} disabled={a !== 'BTC'} aria-pressed={a === 'BTC'} title={a === 'BTC' ? 'Bitcoin' : `${a} coming soon`}>
                {a}{a === 'BTC' ? null : <span>soon</span>}
              </button>
            ))}
          </div>
          <div className="spacer" />
          <div className="connection-state"><span className={'dot' + (live ? ' on' : '')} />{live ? 'live updates' : '60s refresh'}</div>
          <div className="updated-at">{updated}</div>
          <button className="refresh-button" onClick={() => setRefreshTick((value) => value + 1)} aria-label="Refresh measurements">↻ <span>Refresh</span></button>
          <button className={'settings-button' + (view === 'settings' ? ' active' : '')} onClick={() => pickView('settings')} aria-label="Open settings" aria-pressed={view === 'settings'}>⚙</button>
        </header>

        <div className="context-bar">
          <div className="context-asset"><span>Asset</span><strong>{asset}</strong></div>
          <label className="context-series">
            <span>Exact settlement</span>
            <select value={selectedSeries} onChange={(e) => pickSeries(e.target.value)} disabled={!exactSeries.length}>
              {!exactSeries.length ? <option value="">No canonical series</option> : null}
              {exactSeries.map((row: any) => <option key={row.series_id} value={row.series_id}>{new Date(row.expires_at).toLocaleString()} · {row.bucket} · {row.market_count} markets</option>)}
            </select>
          </label>
          <div className="context-fact"><span>Fit observed</span><strong>{ad.dashboardBundle?.as_of ? new Date(ad.dashboardBundle.as_of).toLocaleString() : '—'}</strong></div>
          <div className="context-fact"><span>Model</span><strong className="mono">{scope?.model_version || '—'}</strong></div>
          <div className={'context-status ' + availability}><span>Canonical fit</span><strong>{availability}</strong></div>
        </div>

        {loadError ? <div className="system-banner error" role="alert">
          <div><strong>Data connection problem</strong><span>{loadError.message}</span></div>
          {loadError.status === 404 && seriesId ? <button onClick={() => pickSeries('')}>Use latest settlement</button> : null}
          <button onClick={() => setRefreshTick((value) => value + 1)}>Retry now</button>
        </div> : null}
        {loading && !ad.dashboardBundle ? <div className="system-banner loading" role="status"><div><strong>Loading measurements</strong><span>Connecting to the canonical dashboard API…</span></div></div> : null}

        <main>
          <div className="page-heading">
            <div><div className="page-kicker">{asset} · {page.scope}</div><h1>{page.title}</h1><p>{page.description}</p></div>
            <div className="provenance-key" aria-label="Metric provenance">
              <span className="provenance observed">observed</span><span className="provenance derived">derived</span><span className="provenance fitted">fitted</span>
            </div>
          </div>

          {/* views */}
          <section className={'view' + (view === 'overview' ? ' active' : '')}>
            <section className="overview-snapshot">
              <div className="snapshot-title"><span>Exact-settlement snapshot</span><strong>{asset} market-implied state</strong></div>
              <H className="chips" html={P.renderSnapshotChips(ad.marketState)} />
              <H className="stats" html={P.renderSnapshotStats(ad.marketState)} />
            </section>

            <div className="section-label">MARKET READ <span>descriptive summary · no recommendation</span></div>
            <Panel title="What Polymarket Implies" tag="selected exact settlement" html={P.renderOverviewNarrative(ad.marketState, ad.distributionShift, ad.tail)} className="market-read" />

            <div className="section-label">CHANGE &amp; POSITIONING <span>timestamped measurements only</span></div>
            <div className="grid cols-2">
              <Panel title="What Changed" tag="1h · 4h · 24h · 7d" html={P.renderDistributionShift(ad.distributionShift)} />
              <Panel title="Holder Snapshot" tag="freshness gated" html={P.renderHolderSummary(ad.holders)} />
            </div>

            <div className="section-label">RELIABILITY <span>evidence behind the selected fit</span></div>
            <div className="panel"><h3>Fit &amp; Coverage <span className="tag">quality diagnostics</span></h3><H className="cards compact-cards" html={P.renderFitCoverage(ad.marketState)} /></div>

            <div className="section-label">PROBABILITY SURFACE PREVIEW <span>fitted terminal-price density</span></div>
            <div className="panel">
              <h3>Current Distribution <span className="tag">open Probability Surface for full detail</span></h3>
              <DistributionCurve v2={ad.sentimentV2} snapshot={ad.distribution} />
            </div>
          </section>

          <section className={'view' + (view === 'surface' ? ' active' : '')}>
            <div className="panel"><h3>Survival Probability <span className="tag">raw terminal quotes → canonical fitted CDF</span></h3><ProbabilitySurface snapshot={ad.distribution} history={ad.distributionHistory} markets={ad.allMarkets || []} /></div>
            <div className="panel"><h3>Probability Density <span className="tag">same canonical fitted distribution</span></h3><DistributionCurve v2={ad.sentimentV2} snapshot={ad.distribution} /></div>
            <div className="grid cols-2">
              <div className="panel"><h3>Distribution History <span className="tag">selected exact settlement</span></h3><DistributionHistoryChart history={ad.distributionHistory} /></div>
              <div className="panel"><h3>Implied Term Structure <span className="tag">median · 50/90% ranges · P↑</span></h3><TermStructureChart term={ad.termStructure} spot={ad.marketState?.spot} /></div>
            </div>
            <Panel title="Term Structure Detail" tag="all fitted exact-settlement series" html={P.renderTermStructure(ad.termStructure)} />
            <div className="grid cols-2">
              <div className="panel"><h3>Distribution Diagnostics</h3><H className="cards" html={P.renderMarketState(ad.marketState)} /></div>
              <Panel title="Distribution Shift" tag="selected settlement · 1h / 4h / 24h / 7d" html={P.renderDistributionShift(ad.distributionShift)} />
            </div>
            <div className="section-label">LEVELS &amp; TAILS <span>terminal and barrier events remain separate</span></div>
            <div className="panel">
              <h3>Exact-Settlement Probability-Level Heatmap <span className="tag">terminal · barrier events separated</span></h3>
              <LevelsHeatmap lv={ad.sentimentV2?.levels} asset={asset} />
            </div>
            <div className="grid cols-2">
              <Panel title="Levels (detail)" html={P.renderCanonicalLevels(ad.sentimentV2?.levels)} />
              <Panel title="Outcome Dispersion" tag="selected settlement · fitted width" html={P.renderDistributionFeatures(ad.marketState)} />
              <Panel title="Probability Cliffs" tag="terminal · barrier events separated" html={P.renderCanonicalCliffs(ad.sentimentV2?.levels)} />
              <Panel title="Downside Distribution Tail" tag="exact settlement · fitted CDF" html={P.renderTail(ad.tail)} />
            </div>
          </section>

          <section className={'view' + (view === 'ladder' ? ' active' : '')}>
            <div className="panel"><h3>BTC Market Ladder <span className="tag">exact settlement · liquidity-aware</span></h3><PredictionMarketChain markets={ad.allMarkets || []} spot={ad.marketState?.spot} expiresAt={ad.marketState?.expires_at} provenance={ad.rawChainProvenance} distribution={ad.distribution} /></div>
          </section>

          <section className={'view' + (view === 'holders' ? ' active' : '')}>
            <Panel title="Holders · Selected Settlement" tag="persisted per-wallet AUM · freshness gated" html={P.renderHolders(ad.holders)} />
          </section>

          <section className={'view' + (view === 'repricing' ? ' active' : '')}>
            <RepricingWorkspace asset={asset} shift={ad.distributionShift} history={ad.distributionHistory} rows={ad.repricing || []} selectedWindow={timeWindow} onWindowChange={pickTimeWindow} />
            <div className="scope-notice"><strong>Universe boundary</strong><span>The heatmap and movers scan all open {asset} markets. The change summary and distribution history remain tied to the selected exact settlement.</span></div>
            <div className="grid cols-2"><Panel title={`Belief Flow · ${asset}`} tag="Δbelief × capital · 24h" html={P.renderFlow(ad.flow)} /><Panel title="Top Surprises" tag="move vs own trend" html={P.renderSurprises(ad.surprises)} /></div>
          </section>

          <section className={'view' + (view === 'disagreements' ? ' active' : '')}>
            <Panel title="Current Measurement Disagreements" tag="selected exact settlement · no recommendation" html={P.renderMarketDisagreements(ad.sentimentV2, ad.distributionShift, ad.holders)} />
          </section>

          <section className={'view' + (view === 'narratives' ? ' active' : '')}>
            <div className="scope-notice"><strong>Universe boundary</strong><span>Narrative aggregates use their own constituent markets and are not part of the selected exact-settlement fit.</span></div>
            <Panel title="Top Narrative Shifts" tag="by velocity" html={P.renderNarratives(gd.narratives)} />
            <Panel title="Narrative Exposure Matrix" tag="conviction × affected asset" html={P.renderNarrativeHeatmap(gd.narrativeHeatmap)} />
            <Panel title="Narrative / Asset Co-movement" tag="first differences · observed history" html={P.renderNarrativeCorrelations(gd.narrativeCorrelations)} />
          </section>

          <section className={'view' + (view === 'featured' ? ' active' : '')}>
            <Panel title={`Notable ${asset} Measurements`} tag="selected exact settlement · observed · derived · fitted" html={P.renderFeaturedMetrics(ad)} />
          </section>

          <section className={'view' + (view === 'scenario' ? ' active' : '')}>
            <ScenarioLab snapshot={ad.distribution} markets={ad.allMarkets || []} asset={asset} />
          </section>

          <section className={'view' + (view === 'quality' ? ' active' : '')}>
            <div className="section-label">CURRENT AVAILABILITY <span>component-level status and reason codes</span></div>
            <Panel title="Availability" tag="selected exact settlement" html={P.renderCurrentAvailability(ad.dashboardBundle)} />
            <div className="section-label">FIT DIAGNOSTICS <span>identification, coverage, residuals and estimator uncertainty</span></div>
            <div className="panel"><h3>Current Fit &amp; Coverage <span className="tag">selected exact settlement</span></h3><H className="cards" html={P.renderMarketState(ad.marketState)} /></div>
            <div className="section-label">INPUT AUDIT <span>current books remain separate from fitted snapshot inputs</span></div>
            <Panel title="Selected Input Coverage" tag="included · excluded · missing" html={P.renderInputAudit(ad.dashboardBundle)} />
            <Panel title="Classification Audit" tag="extraction · eligibility · rejected inputs" html={P.renderClassificationAudit(ad.classificationAudit)} />
            <Panel title="Production Health" tag="freshness · fit gates · realized-price lag" html={P.renderProductionHealth(ad.productionHealth, asset)} />
            <div className="section-label">HISTORICAL CALIBRATION <span>resolved outcomes only</span></div>
            <Panel title="Distribution Calibration" tag="PIT · interval coverage · median calibration" html={P.renderModelHealth(ad.modelHealth)} />
            <Panel title="Level Calibration" tag="declared certainty vs realized support/resistance hold rate" html={P.renderLevelHealth(ad.levelHealth)} />
            <div className="section-label">ACTIVE PROBABILITY TRANSFORM <span>runtime model and provenance by tenor</span></div>
            <Panel title="Debias Model" tag="active beta table · validation status by tenor" html={P.renderDebiasHealth(ad.debiasHealth)} />
            <div className="panel methodology"><h3>Methodology &amp; Limitations</h3><p>Implied derives descriptive measurements from Polymarket prices. Fitted distributions depend on market semantics, executable-book quality, model assumptions and exact-settlement coverage. They are not forecasts, expected values, price targets or trading recommendations.</p><p>Passing a statistical gate means the available resolved sample did not reveal a material failure under that gate. It is not proof of calibration. Thin, stale, unidentified or unmatched inputs remain unavailable rather than being filled with nearby contracts.</p></div>
          </section>

          <section className={'view' + (view === 'live' ? ' active' : '')}>
            <div className="panel"><h3>Event Stream</h3>
              <div className="ticker">
                {events.length === 0 ? <div className="empty">Waiting for live events… run the worker to stream updates</div> :
                  events.map((e) => (
                    <div key={e.id} className="ev">
                      <span className="t mono">{new Date(e.ts).toLocaleTimeString().slice(0, 8)}</span>
                      <span className={'n ' + sigClass(e.event)}>{hz(e.event)}</span>
                      <span className="muted">{e.who} {e.extra}</span>
                    </div>
                  ))}
              </div>
            </div>
          </section>

          <section className={'view' + (view === 'settings' ? ' active' : '')}>
            <div className="panel"><h3>API Key</h3>
              <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
                <input className="key" value={keyDraft} onChange={(e) => setKeyDraft(e.target.value)} placeholder="x-api-key" />
                <button className="primary" onClick={saveKey}>Save &amp; reconnect</button>
              </div>
              <div className="sticker" style={{ marginTop: 8 }}>The key defaults to <span className="mono">NEXT_PUBLIC_API_KEY</span> from the deploy env; a value entered here overrides it for this browser.</div>
              <div className="sticker" style={{ marginTop: 6 }}>API origin is set server-side via <span className="mono">API_ORIGIN</span> (proxied at <span className="mono">/v1</span>).</div>
            </div>
          </section>
        </main>
      </div>
    </>
  );
}
