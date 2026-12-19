'use client';
import { useEffect, useMemo, useState } from 'react';
import { ASSETS, hz, num, sigClass } from '@/lib/format';
import { api, tryApi } from '@/lib/api';
import { decorateMetricHelpHtml } from '@/lib/metricHelp';
import * as P from '@/lib/panels';
import dynamic from 'next/dynamic';
import type { ExpiryChoice } from './DistributionCurve';
import MetricHelpDrawer, { MetricHelpButton } from './MetricHelp';
const TradeWorkspace = dynamic(() => import('./TradeWorkspace'), { ssr: false });
const IntelligenceWorkspace = dynamic(() => import('./IntelligenceWorkspace'), { ssr: false });
const LevelsHeatmap = dynamic(() => import('./LevelsHeatmap'), { ssr: false });
const DistributionCurve = dynamic(() => import('./DistributionCurve'), { ssr: false });
const OptionsDistributionPanel = dynamic(() => import('./OptionsDistributionPanel'), { ssr: false });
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
  { v: 'scenario', label: 'Scenario Lab', ic: '◇' },
];

// Experimental pages are temporarily hidden from the public navigation.
const LABS: NavItem[] = [
  { v: 'featured', label: 'Featured Metrics', ic: '✦' },
  { v: 'narratives', label: 'Narratives', ic: '❝' },
  { v: 'live', label: 'Live Measurements', ic: '≈', badge: 'LIVE' },
  { v: 'disagreements', label: 'Disagreements', ic: '⤬' },
];

const SUBSECTIONS: Record<string, Subsection[]> = {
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
    { id: 'quality-status', label: 'Current status' },
    { id: 'quality-calibration', label: 'Historical calibration' },
  ],
};

const VIEW_META: Record<string, { title: string; description: string }> = {
  overview: { title: 'Market Overview', description: 'The market-implied BTC settlement outlook at a glance.' },
  surface: { title: 'Probability Surface', description: 'Explore prediction-market probabilities, price ranges, levels and tails.' },
  ladder: { title: 'Market Ladder', description: 'Compare market prices and model probabilities across BTC thresholds.' },
  repricing: { title: 'Repricing', description: 'See how BTC market probabilities are changing.' },
  holders: { title: 'Holder Positioning', description: 'See how covered wallet cohorts are positioned.' },
  quality: { title: 'Data Quality', description: 'Inspect freshness, coverage and calibration.' },
  featured: { title: 'Featured Metrics', description: 'The most notable BTC measurements right now.' },
  scenario: { title: 'Scenario Lab', description: 'Test settlement scenarios and binary-contract payoffs.' },
  disagreements: { title: 'Measurement Disagreements', description: 'Compare market prices, model probabilities and holder positioning.' },
  narratives: { title: 'Narratives', description: 'Track themes across prediction markets.' },
  live: { title: 'Live Measurements', description: 'A realtime feed of market and distribution changes.' },
};

const VALID_VIEWS = new Set(['trade', 'intelligence', ...NAV.map((item) => item.v), ...LABS.map((item) => item.v)]);
const LEGACY_VIEW_MAP: Record<string, string> = {
  distribution: 'surface', levels: 'surface', sentiment: 'surface',
  chain: 'ladder', flow: 'repricing', health: 'quality', cross: 'overview',
};

const H = ({ html, className }: { html: string; className?: string }) => (
  <div className={className} dangerouslySetInnerHTML={{ __html: decorateMetricHelpHtml(html) }} />
);

const SurfaceGuide = ({ kind, options = false }: { kind: 'probability' | 'distribution'; options?: boolean }) => {
  const probability = kind === 'probability';
  return <article className="surface-guide">
    <h3>{probability ? 'How to read probability above price' : 'How to read the distribution'}</h3>
    <div className="surface-guide-grid">
      <section><h4>What it shows</h4><p>{options ? 'The options-implied, risk-neutral distribution for BTC at the selected exchange expiry. It shows the center, ranges and tails priced into that options chain.' : probability
        ? 'For every price on the horizontal axis, the curve shows the market-implied chance that BTC will finish at or above that price on the selected settlement date. It is about the final settlement price—not whether BTC touches that level beforehand.'
        : 'This is the market-implied probability distribution for BTC at the selected settlement time. It shows the full range of possible outcomes, where they are centered and how widely uncertainty is spread around that center.'}</p></section>
      <section><h4>How it is calculated</h4><p>{options ? 'A smooth, decreasing and convex option-price curve is fitted across strikes. Breeden–Litzenberger recovers the probability density from its curvature, with premiums normalized for the exchange’s contract conventions.' : probability
        ? 'Compatible Polymarket contracts for the same settlement are normalized into “finish above” probabilities and fitted into one continuous, decreasing curve. Green dots are raw terminal-market quotes. Touch, reach and other path-dependent contracts are excluded because they answer a different question.'
        : 'Compatible exact-settlement Polymarket contracts are combined into a fitted two-regime log-normal distribution. The fit turns separate strike probabilities into one continuous view while keeping the probabilities internally consistent across price levels.'}</p></section>
      <section><h4>How to read it</h4><p>{options ? 'The median splits implied probability in half. Shaded bands contain the central 50% and 90%; the red area is the lower 5% tail. Hover to read the probability of finishing above a price. Curve height is density; probability is area under the curve.' : probability
        ? 'Pick a BTC price on the horizontal axis and follow it up to the curve; the vertical axis gives the chance of settling above it. Lower thresholds normally have higher probabilities. A rightward shift in an older-versus-current overlay means the market has moved toward higher settlement prices; a steeper section means probability is concentrated in a narrower price region.'
        : 'The median divides the distribution in half: 50% of outcomes lie below it and 50% above. The 50% range contains the central half of outcomes, while the 90% range contains most outcomes. Curve height shows relative concentration, but probability is the area under the curve. The red area highlights the realized-volatility downside region.'}</p></section>
      <section><h4>How it can be used</h4><p>{probability
        ? 'Use it to compare odds across strikes, estimate the probability of a custom settlement level, track how expectations are repricing and identify raw contracts that sit away from the fitted curve. Comparing expiries can also show how expectations change with time.'
        : 'Use it to compare the market’s expected center, uncertainty and downside balance across settlement dates or through time. The ranges can support scenario analysis and hedging research, while changes in shape can reveal widening uncertainty or asymmetric tail risk.'}</p></section>
    </div>
    <p className="surface-guide-note">{options ? 'Options probabilities include risk premia and are not real-world forecasts. Compare the same expiry and check settlement indices; tails outside quoted strikes depend on the model.' : probability
      ? 'Important: this is a fitted estimate from available market prices. It can change with liquidity and new quotes, and it does not describe the path BTC may take before settlement or provide a trading recommendation.'
      : 'Support means the fitted probability of finishing above that level; resistance means the fitted probability of finishing below that level. These are distribution boundaries, not predictions that price will reverse there or trading signals.'}</p>
  </article>;
};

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
  const [view, setView] = useState('intelligence');
  const [seriesId, setSeriesId] = useState('');
  const [updated, setUpdated] = useState('—');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<{ status?: number; message: string } | null>(null);
  const [events, setEvents] = useState<Ev[]>([]);
  const [gd, setGd] = useState<any>({});
  const [ad, setAd] = useState<any>({});
  const [refreshTick, setRefreshTick] = useState(0);
  const [navOpen, setNavOpen] = useState(false);
  const [openNav, setOpenNav] = useState<string | null>(null);
  const [subsection, setSubsection] = useState('');
  const [marketSection, setMarketSection] = useState<'prediction' | 'options'>('prediction');
  const [distributionSource, setDistributionSource] = useState<'polymarket' | 'deribit' | 'delta' | 'derive' | 'paradex'>('polymarket');
  const [timeWindow, setTimeWindow] = useState<'1h' | '4h' | '24h' | '7d'>('4h');

  // hydrate persisted prefs after mount (avoids SSR mismatch)
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const requestedViewRaw = params.get('view') || localStorage.getItem('imp_view') || 'intelligence';
    const requestedView = LEGACY_VIEW_MAP[requestedViewRaw] || requestedViewRaw;
    const requestedSeries = params.get('series') || '';
    const requestedWindow = params.get('window');
    const requestedSection = params.get('section') || '';
    const optionsSection = (params.get('market') || localStorage.getItem('imp_market_section')) === 'options';
    const resolvedView = requestedView === 'trade' ? 'trade' : optionsSection ? 'surface' : VALID_VIEWS.has(requestedView) ? requestedView : 'overview';
    const availableSections = SUBSECTIONS[resolvedView] || [];
    const resolvedSection = optionsSection ? 'surface-distribution' : availableSections.some((item) => item.id === requestedSection) ? requestedSection : availableSections[0]?.id || '';
    setMarketSection(optionsSection ? 'options' : 'prediction');
    setDistributionSource(optionsSection ? 'deribit' : 'polymarket');
    setAsset('BTC');
    setView(resolvedView);
    setSubsection(resolvedSection);
    setOpenNav(availableSections.length ? resolvedView : null);
    setSeriesId(requestedSeries.startsWith('BTC:') ? requestedSeries : '');
    if (requestedWindow === '1h' || requestedWindow === '4h' || requestedWindow === '24h' || requestedWindow === '7d') setTimeWindow(requestedWindow);
    localStorage.setItem('imp_asset', 'BTC');
  }, []);

  const sq = useMemo(() => (seriesId ? `?series_id=${encodeURIComponent(seriesId)}` : ''), [seriesId]);

  // Fetch the canonical bundle plus only the endpoints consumed by the visible
  // page. Polling aligns with the 60-second fit cycle and aborts stale requests
  // when asset, settlement, view, or API key changes.
  useEffect(() => {
    if (view === 'intelligence' || view === 'trade') return;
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
          setUpdated(dashboardBundle?.as_of ? 'data as of ' + new Date(dashboardBundle.as_of).toLocaleString() : 'Live data unavailable');
        }
      } catch (error: any) {
        if (!alive || controller.signal.aborted || error?.name === 'AbortError') return;
        const status = typeof error?.status === 'number' ? error.status : undefined;
        const message = status === 401 || status === 403
          ? 'The dashboard could not authenticate with the API.'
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
  }, [asset, view, sq, refreshTick]);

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

  const syncLocation = (nextAsset: string, nextView: string, nextSeries: string, nextWindow = timeWindow, nextSection = subsection, nextMarketSection = marketSection) => {
    const params = new URLSearchParams();
    params.set('asset', nextAsset);
    params.set('view', nextView);
    params.set('market', nextMarketSection);
    if (nextSeries && nextMarketSection === 'prediction') params.set('series', nextSeries);
    if (nextView === 'repricing') params.set('window', nextWindow);
    if (nextSection && SUBSECTIONS[nextView]?.some((item) => item.id === nextSection)) params.set('section', nextSection);
    history.replaceState(null, '', `?${params.toString()}`);
  };
  const pickView = (v: string) => {
    setMarketSection('prediction'); setDistributionSource('polymarket'); localStorage.setItem('imp_market_section', 'prediction');
    const nextSection = SUBSECTIONS[v]?.[0]?.id || '';
    setView(v); setNavOpen(false); localStorage.setItem('imp_view', v);
    setSubsection(nextSection);
    if (SUBSECTIONS[v]?.length) setOpenNav(v);
    syncLocation(asset, v, seriesId, timeWindow, nextSection, 'prediction');
  };
  const pickSubsection = (parentView: string, id: string) => {
    setMarketSection('prediction'); setDistributionSource('polymarket'); localStorage.setItem('imp_market_section', 'prediction');
    setView(parentView); setSubsection(id); setNavOpen(false); localStorage.setItem('imp_view', parentView);
    syncLocation(asset, parentView, seriesId, timeWindow, id, 'prediction');
  };
  const pickOptions = () => {
    setMarketSection('options');
    if (distributionSource === 'polymarket') setDistributionSource('deribit');
    setView('surface'); setSubsection('surface-distribution'); setNavOpen(false); setOpenNav(null);
    localStorage.setItem('imp_market_section', 'options');
    syncLocation(asset, 'surface', '', timeWindow, 'surface-distribution', 'options');
  };
  const pickSeries = (nextSeries: string) => {
    setSeriesId(nextSeries);
    syncLocation(asset, view, nextSeries);
  };
  const pickTimeWindow = (nextWindow: '1h' | '4h' | '24h' | '7d') => {
    setTimeWindow(nextWindow);
    syncLocation(asset, view, seriesId, nextWindow);
  };
  const exactSeries = Array.isArray(ad.dashboardBundle?.series_options) ? ad.dashboardBundle.series_options : [];
  const selectedSeries = seriesId || ad.dashboardBundle?.scope?.series_id || '';
  const page = VIEW_META[view] || VIEW_META.overview;
  const activeSubsection = SUBSECTIONS[view]?.find((item) => item.id === subsection);
  const settlementLabel = (row: any) => `${new Date(row.expires_at).toLocaleString(undefined, { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })} · ${hz(row.bucket)} · ${row.market_count} markets`;
  const Panel = ({ title, tag, help, html, onClick, className }: { title: string; tag?: string; help?: string; html: string; onClick?: any; className?: string }) => (
    <div className="panel">
      <h3>{title}{help ? <MetricHelpButton metric={help} /> : null}{tag ? <span className="tag">{tag}</span> : null}</h3>
      <div className={['panel-content', className].filter(Boolean).join(' ')} onClick={onClick} dangerouslySetInnerHTML={{ __html: decorateMetricHelpHtml(html) }} />
    </div>
  );

  return (
    <>
      {navOpen ? <button className="nav-scrim" aria-label="Close navigation" onClick={() => setNavOpen(false)} /> : null}
      <nav className={'sidebar editorial-nav' + (navOpen ? ' open' : '')} aria-label="Analytics navigation">
        <div className="side-brand"><span className="brand-word">IMPLIED<span>.</span></span></div>
        <div className="side-product">Market-implied intelligence.</div>
        <div className="nav-group"><div className={'navitem-row' + (view === 'trade' ? ' active' : '')}><button className="navitem navitem-main" onClick={() => pickView('trade')} aria-current={view === 'trade' ? 'page' : undefined}>Trade</button></div></div>
        <div className="nav-group"><div className={'navitem-row' + (view === 'intelligence' ? ' active' : '')}><button className="navitem navitem-main" onClick={() => pickView('intelligence')} aria-current={view === 'intelligence' ? 'page' : undefined}>Probability intelligence</button></div></div>
        <div className="nav-group">
          <div className="side-group-label">Prediction Markets</div>
          {NAV.map((item) => <div className="nav-entry" key={item.v}>
            <div className={'navitem-row' + (marketSection === 'prediction' && view === item.v ? ' active' : '')}>
              <button className="navitem navitem-main" onClick={() => pickView(item.v)} aria-current={marketSection === 'prediction' && view === item.v ? 'page' : undefined}>
                <span className="ic">{item.ic}</span><span>{item.label}</span>
              </button>
              {SUBSECTIONS[item.v]?.length ? <button className="navitem-expand" onClick={() => setOpenNav((current) => current === item.v ? null : item.v)} aria-expanded={openNav === item.v} aria-controls={`${item.v}-subsections`} aria-label={`${openNav === item.v ? 'Hide' : 'Show'} ${item.label} sections`}>
                {openNav === item.v ? '−' : '+'}
              </button> : null}
            </div>
            {marketSection === 'prediction' && openNav === item.v && SUBSECTIONS[item.v]?.length ? <div className="nav-subnav" id={`${item.v}-subsections`} aria-label={`${item.label} sections`}>
              {SUBSECTIONS[item.v].map((itemSection) => <button key={itemSection.id} className={'nav-subitem' + (view === item.v && subsection === itemSection.id ? ' active' : '')} onClick={() => pickSubsection(item.v, itemSection.id)}>
                <span aria-hidden="true" />{itemSection.label}
              </button>)}
            </div> : null}
          </div>)}
        </div>
        <div className="nav-group">
          <div className="side-group-label">Options</div>
          <div className={'navitem-row' + (marketSection === 'options' ? ' active' : '')}>
            <button className="navitem navitem-main" onClick={pickOptions} aria-current={marketSection === 'options' ? 'page' : undefined}>Distributions</button>
          </div>
        </div>
        {/* Labs are intentionally hidden until the experimental pages are ready for the public dashboard. */}
        <div className="side-foot">
          <div className="side-contract">Measurements only<br />No trade recommendations</div>
        </div>
      </nav>

      <div className="content">
        <header className="topbar editorial-nav">
          <button className="mobile-nav" onClick={() => setNavOpen(true)} aria-label="Open navigation">☰</button>
          <div className="asset-tabs" aria-label="Asset selector">
            {ASSETS.map((a) => (
              <button key={a} className={'asset-tab' + (a === 'BTC' ? ' active' : ' coming-soon')} disabled={a !== 'BTC'} aria-pressed={a === 'BTC'} title={a === 'BTC' ? 'Bitcoin' : `${a} coming soon`}>
                {a}{a === 'BTC' ? null : <span>soon</span>}
              </button>
            ))}
          </div>
          <div className="spacer" />
          <div className="updated-at">{view === 'trade' ? 'BTC · position preview' : view === 'intelligence' ? 'BTC · point-in-time records' : marketSection === 'options' ? 'Deribit + Delta Exchange' : updated}</div>
          <button className="refresh-button" onClick={() => setRefreshTick((value) => value + 1)} aria-label="Refresh measurements">↻ <span>Refresh</span></button>
        </header>

        {view !== 'intelligence' && view !== 'trade' && marketSection === 'prediction' ? <div className="context-bar editorial-nav">
          <label className="context-series">
            <span>Prediction-market settlement</span>
            <select value={selectedSeries} onChange={(e) => pickSeries(e.target.value)} disabled={!exactSeries.length}>
              {!exactSeries.length ? <option value="">No settlement available</option> : null}
              {exactSeries.map((row: any) => <option key={row.series_id} value={row.series_id}>{settlementLabel(row)}</option>)}
            </select>
          </label>
        </div> : null}

        {view !== 'intelligence' && view !== 'trade' && marketSection === 'prediction' && loadError ? <div className="system-banner error" role="alert">
          <div><strong>Data connection problem</strong><span>{loadError.message}</span></div>
          {loadError.status === 404 && seriesId ? <button onClick={() => pickSeries('')}>Use latest settlement</button> : null}
          <button onClick={() => setRefreshTick((value) => value + 1)}>Retry now</button>
        </div> : null}
        {view !== 'intelligence' && view !== 'trade' && marketSection === 'prediction' && loading && !ad.dashboardBundle ? <div className="system-banner loading" role="status"><div><strong>Loading measurements</strong><span>Connecting to the canonical dashboard API…</span></div></div> : null}
        {view !== 'intelligence' && view !== 'trade' && marketSection === 'prediction' && ad.dashboardBundle?.availability?.status === 'unavailable' ? <div className="system-banner" role="status"><div><strong>Live prediction-market data unavailable</strong><span>{ad.dashboardBundle.availability.message}</span></div></div> : null}

        <main className={`overview-theme${view === 'trade' ? ' trade-main' : ''}`}>
          {view === 'trade' ? <TradeWorkspace refreshTick={refreshTick} /> : view === 'intelligence' ? <IntelligenceWorkspace refreshTick={refreshTick} /> : <>
          <div className="page-heading">
            <div><div className="page-kicker">{asset} · {marketSection === 'options' ? 'Options' : 'Prediction Markets'}</div><h1>{activeSubsection?.label || page.title}</h1><p>{marketSection === 'options' ? 'Explore options-implied distributions, price ranges and tails from Deribit and Delta Exchange.' : page.description}</p></div>
          </div>

          {/* views */}
          <section className={'view' + (view === 'overview' ? ' active' : '')}>
            <section className="overview-snapshot">
              <div className="snapshot-title"><strong>Market-implied state</strong></div>
              <H className="stats" html={P.renderSnapshotStats(ad.marketState)} />
            </section>

            <div>
              <div className="section-label">PROBABILITY SURFACE</div>
              <div className="panel">
                <h3>Current Distribution</h3>
                <DistributionCurve v2={ad.sentimentV2} snapshot={ad.distribution} editorial showDiagnostics={false} />
              </div>
            </div>

            <div>
              <div className="section-label">CHANGE &amp; POSITIONING</div>
              <div className="grid cols-2">
                <Panel title="What Changed" help="distributionShift" html={P.renderDistributionShift(ad.distributionShift)} />
                <Panel title="Holder Snapshot" html={P.renderHolderSummary(ad.holders)} />
              </div>
            </div>
          </section>

          <section className={'view' + (view === 'surface' ? ' active' : '')}>
            {subsection === 'surface-probability' ? <div className="dashboard-section-anchor" id="surface-probability"><div className="panel"><h3>Probability Above Price</h3><ProbabilitySurface snapshot={ad.distribution} history={ad.distributionHistory} markets={ad.allMarkets || []} /></div><SurfaceGuide kind="probability" /></div> : null}
            {subsection === 'surface-distribution' ? <div className="dashboard-section-anchor" id="surface-distribution"><div className="panel"><h3>Probability Distribution</h3><OptionsDistributionPanel key={`${asset}:${marketSection}`} asset={asset} v2={ad.sentimentV2} snapshot={ad.distribution} source={distributionSource} onSourceChange={setDistributionSource} refreshTick={refreshTick} predictionExpiries={exactSeries.map((row: any) => ({ id: row.series_id, expiresAt: row.expires_at, label: settlementLabel(row) })).sort((a: ExpiryChoice, b: ExpiryChoice) => Date.parse(a.expiresAt) - Date.parse(b.expiresAt))} selectedPredictionExpiry={selectedSeries} onPredictionExpiryChange={pickSeries} /></div><SurfaceGuide kind="distribution" options={marketSection === 'options'} /></div> : null}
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
                <Panel title="Probability Concentration" html={P.renderCanonicalCliffs(ad.sentimentV2?.levels)} />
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
            <ScenarioLab snapshot={ad.distribution} markets={ad.allMarkets || []} levels={ad.sentimentV2?.levels} asset={asset} />
          </section>

          <section className={'view' + (view === 'quality' ? ' active' : '')}>
            {subsection === 'quality-status' ? <div className="dashboard-section-anchor" id="quality-status">
              <div className="section-label">CURRENT STATUS <span>availability and usable market inputs</span></div>
              <Panel title="Availability" tag="selected exact settlement" html={P.renderCurrentAvailability(ad.dashboardBundle)} />
              <Panel title="Market Input Coverage" tag="used · excluded · unavailable" html={P.renderInputAudit(ad.dashboardBundle)} />
            </div> : null}
            {subsection === 'quality-calibration' ? <div className="dashboard-section-anchor" id="quality-calibration">
              <div className="section-label">HISTORICAL CALIBRATION <span>resolved outcomes only</span></div>
              <Panel title="Distribution Calibration" tag="PIT · interval coverage · median calibration" html={P.renderModelHealth(ad.modelHealth)} />
              <Panel title="Level Calibration" tag="declared certainty vs realized support/resistance hold rate" html={P.renderLevelHealth(ad.levelHealth)} />
            </div> : null}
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

          </>}
        </main>
      </div>
      <MetricHelpDrawer />
    </>
  );
}
