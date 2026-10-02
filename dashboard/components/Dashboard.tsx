'use client';
import { useEffect, useMemo, useState } from 'react';
import { ASSETS, hz, num, sigClass } from '@/lib/format';
import { api, tryApi, ENV_API_KEY } from '@/lib/api';
import { decorateMetricHelpHtml } from '@/lib/metricHelp';
import * as P from '@/lib/panels';
import dynamic from 'next/dynamic';
import MetricHelpDrawer from './MetricHelp';
const LevelsHeatmap = dynamic(() => import('./LevelsHeatmap'), { ssr: false });
const DistributionCurve = dynamic(() => import('./DistributionCurve'), { ssr: false });
const TermStructureChart = dynamic(() => import('./TermStructureChart'), { ssr: false });
const DistributionHistoryChart = dynamic(() => import('./DistributionHistoryChart'), { ssr: false });
const PredictionMarketChain = dynamic(() => import('./PredictionMarketChain'), { ssr: false });
const ProbabilitySurface = dynamic(() => import('./ProbabilitySurface'), { ssr: false });
const RepricingWorkspace = dynamic(() => import('./RepricingWorkspace'), { ssr: false });
const ScenarioLab = dynamic(() => import('./ScenarioLab'), { ssr: false });

type NavItem = { v: string; label: string; ic: string; badge?: string };
type Subsection = { id: string; label: string };
const NAV: NavItem[] = [
  { v: 'overview', label: 'Overview', ic: '◎' },
  { v: 'surface', label: 'Probability Surface', ic: '⌁' },
  { v: 'ladder', label: 'Market Ladder', ic: '☷' },
  { v: 'repricing', label: 'Repricing', ic: '⇄' },
  { v: 'holders', label: 'Holder Positioning', ic: '◆' },
  { v: 'quality', label: 'Data Quality', ic: '✓' },
];

const LABS: NavItem[] = [
  { v: 'scenario', label: 'Scenario Lab', ic: '◇', badge: 'LAB' },
  { v: 'featured', label: 'Featured Metrics', ic: '✦' },
  { v: 'narratives', label: 'Narratives', ic: '❝' },
  { v: 'live', label: 'Live Measurements', ic: '≈', badge: 'LIVE' },
  { v: 'disagreements', label: 'Disagreements', ic: '⤬' },
];

const SUBSECTIONS: Record<string, Subsection[]> = {
  overview: [
    { id: 'overview-state', label: 'Market state' },
    { id: 'overview-change', label: 'Change & positioning' },
    { id: 'overview-reliability', label: 'Reliability' },
    { id: 'overview-distribution', label: 'Current distribution' },
  ],
  surface: [
    { id: 'surface-probability', label: 'Probability above price' },
    { id: 'surface-distribution', label: 'Distribution' },
    { id: 'surface-term', label: 'Term structure' },
    { id: 'surface-diagnostics', label: 'Diagnostics' },
    { id: 'surface-levels', label: 'Levels & tails' },
  ],
  repricing: [
    { id: 'repricing-market', label: 'Market changes' },
    { id: 'repricing-flow', label: 'Flow & trend changes' },
  ],
  quality: [
    { id: 'quality-availability', label: 'Availability' },
    { id: 'quality-fit', label: 'Fit diagnostics' },
    { id: 'quality-inputs', label: 'Input audit' },
    { id: 'quality-calibration', label: 'Calibration' },
    { id: 'quality-transform', label: 'Probability transform' },
    { id: 'quality-methodology', label: 'Methodology' },
  ],
};

const VIEW_META: Record<string, { title: string; description: string }> = {
  overview: { title: 'Market Overview', description: 'The market-implied BTC settlement outlook at a glance.' },
  surface: { title: 'Probability Surface', description: 'Explore the implied price distribution, ranges, levels and tails.' },
  ladder: { title: 'Market Ladder', description: 'Compare market prices and model probabilities across BTC thresholds.' },
  repricing: { title: 'Repricing', description: 'See how BTC market probabilities are changing.' },
  holders: { title: 'Holder Positioning', description: 'See how covered wallet cohorts are positioned.' },
  quality: { title: 'Data Quality', description: 'Inspect freshness, coverage and calibration.' },
  featured: { title: 'Featured Metrics', description: 'The most notable BTC measurements right now.' },
  scenario: { title: 'Scenario Lab', description: 'Test settlement scenarios and binary-contract payoffs.' },
  disagreements: { title: 'Measurement Disagreements', description: 'Compare market prices, model probabilities and holder positioning.' },
  narratives: { title: 'Narratives', description: 'Track themes across prediction markets.' },
  live: { title: 'Live Measurements', description: 'A realtime feed of market and distribution changes.' },
  settings: { title: 'Settings', description: 'Dashboard connection preferences.' },
};

const VALID_VIEWS = new Set([...NAV.map((item) => item.v), ...LABS.map((item) => item.v), 'settings']);
const LEGACY_VIEW_MAP: Record<string, string> = {
  distribution: 'surface', levels: 'surface', sentiment: 'surface',
  chain: 'ladder', flow: 'repricing', health: 'quality', cross: 'overview',
};

const H = ({ html, className }: { html: string; className?: string }) => (
  <div className={className} dangerouslySetInnerHTML={{ __html: decorateMetricHelpHtml(html) }} />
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
  const [events, setEvents] = useState<Ev[]>([]);
  const [gd, setGd] = useState<any>({});
  const [ad, setAd] = useState<any>({});
  const [refreshTick, setRefreshTick] = useState(0);
  const [navOpen, setNavOpen] = useState(false);
  const [labsOpen, setLabsOpen] = useState(false);
  const [openNav, setOpenNav] = useState<string | null>('overview');
  const [subsection, setSubsection] = useState('overview-state');
  const [timeWindow, setTimeWindow] = useState<'1h' | '4h' | '24h' | '7d'>('4h');

  // hydrate persisted prefs after mount (avoids SSR mismatch)
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const requestedViewRaw = params.get('view') || localStorage.getItem('imp_view') || 'overview';
    const requestedView = LEGACY_VIEW_MAP[requestedViewRaw] || requestedViewRaw;
    const requestedSeries = params.get('series') || '';
    const requestedWindow = params.get('window');
    const requestedSection = params.get('section') || '';
    const resolvedView = VALID_VIEWS.has(requestedView) ? requestedView : 'overview';
    const availableSections = SUBSECTIONS[resolvedView] || [];
    const resolvedSection = availableSections.some((item) => item.id === requestedSection) ? requestedSection : availableSections[0]?.id || '';
    setAsset('BTC');
    setView(resolvedView);
    setSubsection(resolvedSection);
    setOpenNav(availableSections.length ? resolvedView : null);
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
        ws.onclose = () => { ws = null; scheduleReconnect(); };
        ws.onerror = () => ws?.close();
        ws.onmessage = (e) => {
          let m: any; try { m = JSON.parse(e.data); } catch { return; }
          if (m.event === 'welcome') return;
          if (m.event === 'subscribed') { attempts = 0; return; }
          if (m.event === 'error') return;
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
      } catch { scheduleReconnect(); }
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

  const syncLocation = (nextAsset: string, nextView: string, nextSeries: string, nextWindow = timeWindow, nextSection = subsection) => {
    const params = new URLSearchParams();
    params.set('asset', nextAsset);
    params.set('view', nextView);
    if (nextSeries) params.set('series', nextSeries);
    if (nextView === 'repricing') params.set('window', nextWindow);
    if (nextSection && SUBSECTIONS[nextView]?.some((item) => item.id === nextSection)) params.set('section', nextSection);
    history.replaceState(null, '', `?${params.toString()}`);
  };
  const pickView = (v: string) => {
    const nextSection = SUBSECTIONS[v]?.[0]?.id || '';
    setView(v); setNavOpen(false); localStorage.setItem('imp_view', v);
    setSubsection(nextSection);
    if (LABS.some((item) => item.v === v)) setLabsOpen(true);
    syncLocation(asset, v, seriesId, timeWindow, nextSection);
  };
  const pickSubsection = (parentView: string, id: string) => {
    setView(parentView); setSubsection(id); setNavOpen(false); localStorage.setItem('imp_view', parentView);
    syncLocation(asset, parentView, seriesId, timeWindow, id);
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
  const activeSubsection = SUBSECTIONS[view]?.find((item) => item.id === subsection);
  const Panel = ({ title, tag, html, onClick, className }: { title: string; tag?: string; html: string; onClick?: any; className?: string }) => (
    <div className="panel">
      <h3>{title}{tag ? <span className="tag">{tag}</span> : null}</h3>
      <div className={['panel-content', className].filter(Boolean).join(' ')} onClick={onClick} dangerouslySetInnerHTML={{ __html: decorateMetricHelpHtml(html) }} />
    </div>
  );

  return (
    <>
      {navOpen ? <button className="nav-scrim" aria-label="Close navigation" onClick={() => setNavOpen(false)} /> : null}
      <nav className={'sidebar' + (navOpen ? ' open' : '')} aria-label="Analytics navigation">
        <div className="side-brand"><span className="brand-word">IMPLIED<span>.</span></span></div>
        <div className="side-product">What prediction markets imply.</div>
        <div className="nav-group">
          <div className="side-group-label">Dashboard</div>
          {NAV.map((item) => <div className="nav-entry" key={item.v}>
            <div className={'navitem-row' + (view === item.v ? ' active' : '')}>
              <button className="navitem navitem-main" onClick={() => pickView(item.v)} aria-current={view === item.v ? 'page' : undefined}>
                <span className="ic">{item.ic}</span><span>{item.label}</span>
              </button>
              {SUBSECTIONS[item.v]?.length ? <button className="navitem-expand" onClick={() => setOpenNav((current) => current === item.v ? null : item.v)} aria-expanded={openNav === item.v} aria-controls={`${item.v}-subsections`} aria-label={`${openNav === item.v ? 'Hide' : 'Show'} ${item.label} sections`}>
                {openNav === item.v ? '−' : '+'}
              </button> : null}
            </div>
            {openNav === item.v && SUBSECTIONS[item.v]?.length ? <div className="nav-subnav" id={`${item.v}-subsections`} aria-label={`${item.label} sections`}>
              {SUBSECTIONS[item.v].map((itemSection) => <button key={itemSection.id} className={'nav-subitem' + (view === item.v && subsection === itemSection.id ? ' active' : '')} onClick={() => pickSubsection(item.v, itemSection.id)}>
                <span aria-hidden="true" />{itemSection.label}
              </button>)}
            </div> : null}
          </div>)}
        </div>
        <div className="nav-group labs-group">
          <button className="side-group-toggle" onClick={() => setLabsOpen((open) => !open)} aria-expanded={labsOpen} aria-controls="labs-navigation">
            <span>Labs</span><span className="group-chevron" aria-hidden="true">{labsOpen ? '−' : '+'}</span>
          </button>
          {labsOpen ? <div id="labs-navigation">
            {LABS.map((item) => <button key={item.v} className={'navitem' + (view === item.v ? ' active' : '')} onClick={() => pickView(item.v)} aria-current={view === item.v ? 'page' : undefined}>
              <span className="ic">{item.ic}</span><span>{item.label}</span>
              {item.badge ? <span className="badge">{item.badge}</span> : null}
            </button>)}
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
          <div className="updated-at">{updated}</div>
          <button className="refresh-button" onClick={() => setRefreshTick((value) => value + 1)} aria-label="Refresh measurements">↻ <span>Refresh</span></button>
          <button className={'settings-button' + (view === 'settings' ? ' active' : '')} onClick={() => pickView('settings')} aria-label="Open settings" aria-pressed={view === 'settings'}>⚙</button>
        </header>

        <div className="context-bar">
          <label className="context-series">
            <span>Settlement</span>
            <select value={selectedSeries} onChange={(e) => pickSeries(e.target.value)} disabled={!exactSeries.length}>
              {!exactSeries.length ? <option value="">No settlement available</option> : null}
              {exactSeries.map((row: any) => <option key={row.series_id} value={row.series_id}>{new Date(row.expires_at).toLocaleString()} · {row.bucket} · {row.market_count} markets</option>)}
            </select>
          </label>
        </div>

        {loadError ? <div className="system-banner error" role="alert">
          <div><strong>Data connection problem</strong><span>{loadError.message}</span></div>
          {loadError.status === 404 && seriesId ? <button onClick={() => pickSeries('')}>Use latest settlement</button> : null}
          <button onClick={() => setRefreshTick((value) => value + 1)}>Retry now</button>
        </div> : null}
        {loading && !ad.dashboardBundle ? <div className="system-banner loading" role="status"><div><strong>Loading measurements</strong><span>Connecting to the canonical dashboard API…</span></div></div> : null}

        <main>
          <div className="page-heading">
            <div><div className="page-kicker">{asset}{activeSubsection ? ` · ${page.title}` : ''}</div><h1>{activeSubsection?.label || page.title}</h1><p>{page.description}</p></div>
          </div>

          {/* views */}
          <section className={'view' + (view === 'overview' ? ' active' : '')}>
            {subsection === 'overview-state' ? <section className="overview-snapshot dashboard-section-anchor" id="overview-state">
              <div className="snapshot-title"><strong>Market-implied state</strong></div>
              <H className="stats" html={P.renderSnapshotStats(ad.marketState)} />
            </section> : null}

            {subsection === 'overview-change' ? <div className="dashboard-section-anchor" id="overview-change">
              <div className="section-label">CHANGE &amp; POSITIONING</div>
              <div className="grid cols-2">
                <Panel title="What Changed" html={P.renderDistributionShift(ad.distributionShift)} />
                <Panel title="Holder Snapshot" html={P.renderHolderSummary(ad.holders)} />
              </div>
            </div> : null}

            {subsection === 'overview-reliability' ? <div className="dashboard-section-anchor" id="overview-reliability">
              <div className="section-label">RELIABILITY</div>
              <div className="panel"><h3>Fit &amp; Coverage</h3><H className="cards compact-cards" html={P.renderFitCoverage(ad.marketState)} /></div>
            </div> : null}

            {subsection === 'overview-distribution' ? <div className="dashboard-section-anchor" id="overview-distribution">
              <div className="section-label">PROBABILITY SURFACE</div>
              <div className="panel">
                <h3>Current Distribution</h3>
                <DistributionCurve v2={ad.sentimentV2} snapshot={ad.distribution} />
              </div>
            </div> : null}
          </section>

          <section className={'view' + (view === 'surface' ? ' active' : '')}>
            {subsection === 'surface-probability' ? <div className="panel dashboard-section-anchor" id="surface-probability"><h3>Probability Above Price</h3><ProbabilitySurface snapshot={ad.distribution} history={ad.distributionHistory} markets={ad.allMarkets || []} /></div> : null}
            {subsection === 'surface-distribution' ? <div className="panel dashboard-section-anchor" id="surface-distribution"><h3>Probability Distribution</h3><DistributionCurve v2={ad.sentimentV2} snapshot={ad.distribution} /></div> : null}
            {subsection === 'surface-term' ? <div className="dashboard-section-anchor" id="surface-term">
              <div className="grid cols-2">
                <div className="panel"><h3>Distribution History</h3><DistributionHistoryChart history={ad.distributionHistory} /></div>
                <div className="panel"><h3>Implied Term Structure <span className="tag">median · 50/90% ranges · P↑</span></h3><TermStructureChart term={ad.termStructure} spot={ad.marketState?.spot} /></div>
              </div>
              <Panel title="Term Structure Detail" html={P.renderTermStructure(ad.termStructure)} />
            </div> : null}
            {subsection === 'surface-diagnostics' ? <div className="dashboard-section-anchor" id="surface-diagnostics">
              <div className="grid cols-2">
                <div className="panel"><h3>Distribution Diagnostics</h3><H className="cards" html={P.renderMarketState(ad.marketState)} /></div>
                <Panel title="Distribution Shift" html={P.renderDistributionShift(ad.distributionShift)} />
              </div>
            </div> : null}
            {subsection === 'surface-levels' ? <div className="dashboard-section-anchor" id="surface-levels">
              <div className="section-label">LEVELS &amp; TAILS</div>
              <div className="panel">
                <h3>Probability Levels</h3>
                <LevelsHeatmap lv={ad.sentimentV2?.levels} asset={asset} />
              </div>
              <div className="grid cols-2">
                <Panel title="Levels (detail)" html={P.renderCanonicalLevels(ad.sentimentV2?.levels)} />
                <Panel title="Outcome Dispersion" html={P.renderDistributionFeatures(ad.marketState)} />
                <Panel title="Probability Cliffs" html={P.renderCanonicalCliffs(ad.sentimentV2?.levels)} />
                <Panel title="Downside Distribution Tail" html={P.renderTail(ad.tail)} />
              </div>
            </div> : null}
          </section>

          <section className={'view' + (view === 'ladder' ? ' active' : '')}>
            <div className="panel"><h3>BTC Market Ladder</h3><PredictionMarketChain markets={ad.allMarkets || []} spot={ad.marketState?.spot} expiresAt={ad.marketState?.expires_at} distribution={ad.distribution} /></div>
          </section>

          <section className={'view' + (view === 'holders' ? ' active' : '')}>
            <Panel title="Holder Positions" html={P.renderHolders(ad.holders)} />
          </section>

          <section className={'view' + (view === 'repricing' ? ' active' : '')}>
            {subsection === 'repricing-market' ? <div className="dashboard-section-anchor" id="repricing-market">
              <RepricingWorkspace asset={asset} shift={ad.distributionShift} history={ad.distributionHistory} rows={ad.repricing || []} selectedWindow={timeWindow} onWindowChange={pickTimeWindow} />
            </div> : null}
            {subsection === 'repricing-flow' ? <div className="dashboard-section-anchor" id="repricing-flow">
              <div className="scope-notice"><strong>Universe boundary</strong><span>The heatmap and movers scan all open {asset} markets. The change summary and distribution history remain tied to the selected exact settlement.</span></div>
              <div className="grid cols-2"><Panel title={`Belief Flow · ${asset}`} tag="Δbelief × capital · 24h" html={P.renderFlow(ad.flow)} /><Panel title="Largest 24h Trend Changes" html={P.renderSurprises(ad.surprises)} /></div>
            </div> : null}
          </section>

          <section className={'view' + (view === 'disagreements' ? ' active' : '')}>
            <Panel title="Current Measurement Disagreements" html={P.renderMarketDisagreements(ad.sentimentV2, ad.distributionShift, ad.holders)} />
          </section>

          <section className={'view' + (view === 'narratives' ? ' active' : '')}>
            <div className="scope-notice"><strong>Universe boundary</strong><span>Narrative aggregates use their own constituent markets and are not part of the selected exact-settlement fit.</span></div>
            <Panel title="Top Narrative Shifts" tag="by velocity" html={P.renderNarratives(gd.narratives)} />
            <Panel title="Narrative Exposure Matrix" tag="conviction × affected asset" html={P.renderNarrativeHeatmap(gd.narrativeHeatmap)} />
            <Panel title="Narrative / Asset Co-movement" html={P.renderNarrativeCorrelations(gd.narrativeCorrelations)} />
          </section>

          <section className={'view' + (view === 'featured' ? ' active' : '')}>
            <Panel title={`Notable ${asset} Measurements`} html={P.renderFeaturedMetrics(ad)} />
          </section>

          <section className={'view' + (view === 'scenario' ? ' active' : '')}>
            <ScenarioLab snapshot={ad.distribution} markets={ad.allMarkets || []} asset={asset} />
          </section>

          <section className={'view' + (view === 'quality' ? ' active' : '')}>
            {subsection === 'quality-availability' ? <div className="dashboard-section-anchor" id="quality-availability">
              <div className="section-label">CURRENT AVAILABILITY <span>component-level status and reason codes</span></div>
              <Panel title="Availability" tag="selected exact settlement" html={P.renderCurrentAvailability(ad.dashboardBundle)} />
            </div> : null}
            {subsection === 'quality-fit' ? <div className="dashboard-section-anchor" id="quality-fit">
              <div className="section-label">FIT DIAGNOSTICS <span>identification, coverage, residuals and estimator uncertainty</span></div>
              <div className="panel"><h3>Current Fit &amp; Coverage <span className="tag">selected exact settlement</span></h3><H className="cards" html={P.renderMarketState(ad.marketState)} /></div>
            </div> : null}
            {subsection === 'quality-inputs' ? <div className="dashboard-section-anchor" id="quality-inputs">
              <div className="section-label">INPUT AUDIT <span>current books remain separate from fitted snapshot inputs</span></div>
              <Panel title="Selected Input Coverage" tag="included · excluded · missing" html={P.renderInputAudit(ad.dashboardBundle)} />
              <Panel title="Classification Audit" tag="extraction · eligibility · rejected inputs" html={P.renderClassificationAudit(ad.classificationAudit)} />
              <Panel title="Production Health" tag="freshness · fit gates · realized-price lag" html={P.renderProductionHealth(ad.productionHealth, asset)} />
            </div> : null}
            {subsection === 'quality-calibration' ? <div className="dashboard-section-anchor" id="quality-calibration">
              <div className="section-label">HISTORICAL CALIBRATION <span>resolved outcomes only</span></div>
              <Panel title="Distribution Calibration" tag="PIT · interval coverage · median calibration" html={P.renderModelHealth(ad.modelHealth)} />
              <Panel title="Level Calibration" tag="declared certainty vs realized support/resistance hold rate" html={P.renderLevelHealth(ad.levelHealth)} />
            </div> : null}
            {subsection === 'quality-transform' ? <div className="dashboard-section-anchor" id="quality-transform">
              <div className="section-label">ACTIVE PROBABILITY TRANSFORM <span>runtime model and provenance by tenor</span></div>
              <Panel title="Debias Model" tag="active beta table · validation status by tenor" html={P.renderDebiasHealth(ad.debiasHealth)} />
            </div> : null}
            {subsection === 'quality-methodology' ? <div className="panel methodology"><h3>Methodology &amp; Limitations</h3><p>Implied derives descriptive measurements from Polymarket prices. Fitted distributions depend on market semantics, executable-book quality, model assumptions and exact-settlement coverage. They are not forecasts, expected values, price targets or trading recommendations.</p><p>Passing a statistical gate means the available resolved sample did not reveal a material failure under that gate. It is not proof of calibration. Thin, stale, unidentified or unmatched inputs remain unavailable rather than being filled with nearby contracts.</p></div> : null}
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
      <MetricHelpDrawer />
    </>
  );
}
