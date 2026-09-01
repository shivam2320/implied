'use client';
import { useEffect, useMemo, useState } from 'react';
import { ASSETS, hz, num, sigClass } from '@/lib/format';
import { tryApi, ENV_API_KEY } from '@/lib/api';
import * as P from '@/lib/panels';
import dynamic from 'next/dynamic';
const LevelsHeatmap = dynamic(() => import('./LevelsHeatmap'), { ssr: false });
const DistributionCurve = dynamic(() => import('./DistributionCurve'), { ssr: false });
const TermStructureChart = dynamic(() => import('./TermStructureChart'), { ssr: false });
const DistributionHistoryChart = dynamic(() => import('./DistributionHistoryChart'), { ssr: false });
const PredictionMarketChain = dynamic(() => import('./PredictionMarketChain'), { ssr: false });

type NavItem = { v: string; label: string; ic: string; badge?: string };
type Group = { group: string; items: NavItem[] };
const NAV: Group[] = [
  { group: 'DASHBOARD', items: [
    { v: 'overview', label: 'Overview', ic: '◎' },
    { v: 'featured', label: 'Featured Metrics', ic: '✦', badge: 'LIVE' },
  ] },
  {
    group: 'MARKET STRUCTURE',
    items: [
      { v: 'distribution', label: 'Distribution', ic: '⌁' },
      { v: 'chain', label: 'Probability Chain', ic: '☷' },
      { v: 'levels', label: 'Levels & Tails', ic: '≣' },
      { v: 'sentiment', label: 'Sentiment & Change', ic: '◔' },
    ],
  },
  {
    group: 'MARKET ACTIVITY',
    items: [
      { v: 'flow', label: 'Flow & Repricing', ic: '⇄' },
      { v: 'holders', label: 'Holder Positioning', ic: '◆' },
      { v: 'disagreements', label: 'Disagreements', ic: '⤬' },
    ],
  },
  {
    group: 'MARKET CONTEXT',
    items: [
      { v: 'cross', label: 'Cross-Asset', ic: '⌘' },
      { v: 'narratives', label: 'Narratives', ic: '❝' },
      { v: 'live', label: 'Live Measurements', ic: '≈' },
    ],
  },
  { group: 'QUALITY', items: [{ v: 'health', label: 'Data & Model Health', ic: '✓' }] },
];

const VIEW_META: Record<string, { title: string; description: string; scope: string }> = {
  overview: { title: 'Market Overview', description: 'A compact read of the selected Polymarket-implied terminal distribution.', scope: 'selected exact settlement' },
  featured: { title: 'Featured Metrics', description: 'Notable observed, derived and fitted measurements—never recommendations.', scope: 'selected exact settlement' },
  distribution: { title: 'Implied Distribution', description: 'Terminal-price density, history, term structure and exact-series changes.', scope: 'selected settlement + cross-expiry term structure' },
  chain: { title: 'Probability Chain', description: 'Raw contracts, executable quotes and fitted-input provenance kept distinct.', scope: 'selected exact settlement' },
  levels: { title: 'Levels, Dispersion & Tails', description: 'Terminal and barrier probabilities, distribution width, cliffs and tail mass.', scope: 'selected exact settlement' },
  sentiment: { title: 'Sentiment & Distribution Change', description: 'Labelled interpretations of distribution shape and its timestamped movement.', scope: 'selected exact settlement' },
  flow: { title: 'Flow & Repricing', description: 'Probability changes across the open-market universe, separate from the selected fit.', scope: 'all open markets for selected asset' },
  holders: { title: 'Holder Positioning', description: 'Freshness-gated wallet-cohort allocation without claims of information advantage.', scope: 'holder-covered market at selected settlement' },
  disagreements: { title: 'Measurement Disagreements', description: 'Descriptive differences between quotes, fitted probabilities and holder cohorts.', scope: 'selected exact settlement' },
  cross: { title: 'Cross-Asset', description: 'Exact-maturity distribution comparison and separately measured spot co-movement.', scope: 'aligned settlement/cycle/model' },
  narratives: { title: 'Narratives', description: 'Theme-level aggregates across their own explicitly separate market universe.', scope: 'narrative market universe' },
  live: { title: 'Live Measurements', description: 'Realtime market and distribution measurements with recommendations excluded.', scope: 'event stream' },
  health: { title: 'Data & Model Health', description: 'Freshness, coverage, identification and realized calibration diagnostics.', scope: 'quality and operations' },
  settings: { title: 'Settings', description: 'Local dashboard connection preferences.', scope: 'browser-local configuration' },
};

const VALID_VIEWS = new Set([...NAV.flatMap((group) => group.items.map((item) => item.v)), 'settings']);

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
  const [live, setLive] = useState(false);
  const [events, setEvents] = useState<Ev[]>([]);
  const [gd, setGd] = useState<any>({});
  const [ad, setAd] = useState<any>({});
  const [refreshTick, setRefreshTick] = useState(0);
  const [navOpen, setNavOpen] = useState(false);

  // hydrate persisted prefs after mount (avoids SSR mismatch)
  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const requestedAsset = (params.get('asset') || localStorage.getItem('imp_asset') || 'BTC').toUpperCase();
    const nextAsset = ASSETS.includes(requestedAsset) ? requestedAsset : 'BTC';
    const requestedView = params.get('view') || localStorage.getItem('imp_view') || 'overview';
    const requestedSeries = params.get('series') || '';
    setAsset(nextAsset);
    setView(VALID_VIEWS.has(requestedView) ? requestedView : 'overview');
    setSeriesId(requestedSeries.startsWith(`${nextAsset}:`) ? requestedSeries : '');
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
      try {
        const a = asset;
        const adSpecs: RequestSpec[] = [];
        const gdSpecs: RequestSpec[] = [];
        const alignedPath = `/cross-asset/market-states?anchor_asset=${encodeURIComponent(a)}&assets=${encodeURIComponent(ASSETS.join(','))}${seriesId ? `&series_id=${encodeURIComponent(seriesId)}` : ''}`;

        if (view === 'flow') adSpecs.push(
          ['flow', `/flow?asset=${a}&limit=12`], ['surprises', `/top-surprises?asset=${a}&limit=10`],
          ['repricing', `/repricing?asset=${a}&limit=12`],
        );
        else if (view === 'cross') {
          gdSpecs.push(['contagion', '/contagion?base=BTC']);
          gdSpecs.push(['alignedStates', alignedPath]);
        }
        else if (view === 'narratives') gdSpecs.push(['narratives', '/narratives'], ['narrativeHeatmap', '/narratives/heatmap']);
        else if (view === 'health') adSpecs.push(
          ['modelHealth', `/assets/${a}/model-health`], ['levelHealth', `/assets/${a}/level-health`],
          ['productionHealth', '/model/production-health'], ['classificationAudit', `/model/classification-audit?asset=${a}`],
          ['debiasHealth', '/model/debias-health'],
        );
        const bundlePath = `/assets/${a}/dashboard${sq ? `${sq}&limit=120` : '?limit=120'}`;
        const [dashboardBundle, nextAd, nextGd] = await Promise.all([
          tryApi(bundlePath, { signal: controller.signal }),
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
        };
        setAd((previous: any) => ({ ...previous, ...nextAd, ...canonical }));
        setGd((previous: any) => ({ ...previous, ...nextGd }));
        if (alive) setUpdated('updated ' + new Date().toLocaleTimeString());
      } finally {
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

  const syncLocation = (nextAsset: string, nextView: string, nextSeries: string) => {
    const params = new URLSearchParams();
    params.set('asset', nextAsset);
    params.set('view', nextView);
    if (nextSeries) params.set('series', nextSeries);
    history.replaceState(null, '', `?${params.toString()}`);
  };
  const pickAsset = (a: string) => {
    setAsset(a); setSeriesId(''); setAd({}); localStorage.setItem('imp_asset', a);
    syncLocation(a, view, '');
  };
  const pickView = (v: string) => {
    setView(v); setNavOpen(false); localStorage.setItem('imp_view', v);
    syncLocation(asset, v, seriesId);
  };
  const pickSeries = (nextSeries: string) => {
    setSeriesId(nextSeries);
    syncLocation(asset, view, nextSeries);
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
      <div className={className} onClick={onClick} dangerouslySetInnerHTML={{ __html: html }} />
    </div>
  );

  return (
    <>
      {navOpen ? <button className="nav-scrim" aria-label="Close navigation" onClick={() => setNavOpen(false)} /> : null}
      <nav className={'sidebar' + (navOpen ? ' open' : '')} aria-label="Analytics navigation">
        <div className="side-brand"><span className="brand-mark">I</span><span className="brand-word">IMPLIED<span>.</span></span></div>
        <div className="side-product">Prediction-market measurements</div>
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
        <div className="side-foot">
          <button className={'navitem' + (view === 'settings' ? ' active' : '')} onClick={() => pickView('settings')} aria-current={view === 'settings' ? 'page' : undefined}>
            <span className="ic">⚙</span> Settings
          </button>
          <div className="side-contract">Measurements only<br />No trade recommendations</div>
        </div>
      </nav>

      <div className="content">
        <header className="topbar">
          <button className="mobile-nav" onClick={() => setNavOpen(true)} aria-label="Open navigation">☰</button>
          <div className="asset-tabs" aria-label="Asset selector">
            {ASSETS.map((a) => (
              <button key={a} className={'asset-tab' + (a === asset ? ' active' : '')} onClick={() => pickAsset(a)} aria-pressed={a === asset}>{a}</button>
            ))}
          </div>
          <div className="spacer" />
          <div className="connection-state"><span className={'dot' + (live ? ' on' : '')} />{live ? 'streaming' : 'stream offline'}</div>
          <div className="updated-at">{updated}</div>
          <button className="refresh-button" onClick={() => setRefreshTick((value) => value + 1)} aria-label="Refresh measurements">↻ <span>Refresh</span></button>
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

            <div className="section-label">MEASUREMENT SUMMARY <span>all cards share the selected fit identity above</span></div>
            <div className="grid overview-summary">
              <div className="panel"><h3>Distribution Features <span className="tag">fitted terminal distribution</span></h3><H className="cards compact-cards" html={P.renderDistributionFeatures(ad.marketState)} /></div>
              <div className="panel"><h3>Fit &amp; Coverage <span className="tag">quality diagnostics</span></h3><H className="cards compact-cards" html={P.renderFitCoverage(ad.marketState)} /></div>
              <Panel title="Featured Measurements" tag="descriptive · no recommendation" html={P.renderFeaturedMetrics(ad)} />
            </div>

            <div className="section-label">DISTRIBUTION <span>terminal-price density and its evolution</span></div>
            <div className="panel">
              <h3>Current Distribution <span className="tag">the canonical object behind fitted metrics</span></h3>
              <DistributionCurve v2={ad.sentimentV2} snapshot={ad.distribution} />
            </div>

            <div className="grid cols-2">
              <div className="panel"><h3>Distribution History <span className="tag">median · ranges · spot</span></h3><DistributionHistoryChart history={ad.distributionHistory} /></div>
              <div className="panel"><h3>Implied Term Structure <span className="tag">crowd ranges by exact settlement</span></h3><TermStructureChart term={ad.termStructure} spot={ad.marketState?.spot} /></div>
            </div>
          </section>

          <section className={'view' + (view === 'distribution' ? ' active' : '')}>
            <div className="panel"><h3>Current Distribution <span className="tag">raw Polymarket thresholds → fitted density</span></h3><DistributionCurve v2={ad.sentimentV2} snapshot={ad.distribution} /></div>
            <div className="grid cols-2">
              <div className="panel"><h3>Distribution History <span className="tag">selected exact settlement</span></h3><DistributionHistoryChart history={ad.distributionHistory} /></div>
              <div className="panel"><h3>Implied Term Structure <span className="tag">median · 50/90% ranges · P↑</span></h3><TermStructureChart term={ad.termStructure} spot={ad.marketState?.spot} /></div>
            </div>
            <Panel title="Term Structure Detail" tag="all fitted exact-settlement series" html={P.renderTermStructure(ad.termStructure)} />
            <div className="grid cols-2">
              <div className="panel"><h3>Distribution Diagnostics</h3><H className="cards" html={P.renderMarketState(ad.marketState)} /></div>
              <Panel title="Distribution Shift" tag="selected settlement · 1h / 4h / 24h / 7d" html={P.renderDistributionShift(ad.distributionShift)} />
            </div>
          </section>

          <section className={'view' + (view === 'chain' ? ' active' : '')}>
            <div className="panel"><h3>Terminal-Price Probability Chain <span className="tag">global exact settlement · liquidity-aware</span></h3><PredictionMarketChain markets={ad.allMarkets || []} spot={ad.marketState?.spot} expiresAt={ad.marketState?.expires_at} provenance={ad.rawChainProvenance} /></div>
          </section>

          <section className={'view' + (view === 'levels' ? ' active' : '')}>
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

          <section className={'view' + (view === 'sentiment' ? ' active' : '')}>
            <div className="grid cols-2">
              <Panel title="Crowd Market Interpretation" tag="derived from canonical distribution" html={P.renderSentimentV2(ad.sentimentV2)} />
              <Panel title="Distribution Shift" tag="same selected settlement" html={P.renderDistributionShift(ad.distributionShift)} />
              <Panel title="Underlying Distribution Features" tag="measurement basis" html={P.renderDistributionFeatures(ad.marketState)} />
              <Panel title="Fit Diagnostics" tag="interpretation quality context" html={P.renderFitCoverage(ad.marketState)} />
            </div>
          </section>

          <section className={'view' + (view === 'holders' ? ' active' : '')}>
            <Panel title="Holders · Selected Settlement" tag="persisted per-wallet AUM · freshness gated" html={P.renderHolders(ad.holders)} />
          </section>

          <section className={'view' + (view === 'flow' ? ' active' : '')}>
            <div className="scope-notice"><strong>Universe boundary</strong><span>These panels scan all open {asset} markets. They do not inherit the exact-settlement selector.</span></div>
            <div className="grid cols-2">
              <Panel title={`Belief Flow · ${asset}`} tag="Δbelief × capital · 24h" html={P.renderFlow(ad.flow)} />
              <Panel title="Top Surprises" tag="move vs own trend" html={P.renderSurprises(ad.surprises)} />
              <Panel title="Repricing Scanner" tag="1h · 4h · 24h · 7d" html={P.renderRepricing(ad.repricing)} />
            </div>
          </section>

          <section className={'view' + (view === 'disagreements' ? ' active' : '')}>
            <Panel title="Current Measurement Disagreements" tag="selected exact settlement · no recommendation" html={P.renderMarketDisagreements(ad.sentimentV2, ad.distributionShift, ad.holders)} />
          </section>

          <section className={'view' + (view === 'cross' ? ' active' : '')}>
            <div className="panel"><h3>Crowd-Implied Asset Comparison</h3><H className="index-grid" html={P.renderCrossAssetImplied(gd.alignedStates)} /></div>
            <Panel title="Cross-Asset Spot Co-movement" tag="7d · hourly spot beta · separate spot domain" html={P.renderContagion(gd.contagion)} />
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

          <section className={'view' + (view === 'health' ? ' active' : '')}>
            <Panel title="Distribution Calibration" tag="PIT · interval coverage · median calibration" html={P.renderModelHealth(ad.modelHealth)} />
            <Panel title="Level Calibration" tag="declared certainty vs realized support/resistance hold rate" html={P.renderLevelHealth(ad.levelHealth)} />
            <Panel title="Debias Calibration" tag="fixed pre-resolution snapshots · out of sample" html={P.renderDebiasHealth(ad.debiasHealth)} />
            <Panel title="Classification Audit" tag="extraction · eligibility · rejected inputs" html={P.renderClassificationAudit(ad.classificationAudit)} />
            <Panel title="Production Health" tag="freshness · fit gates · realized-price lag" html={P.renderProductionHealth(ad.productionHealth, asset)} />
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
                <button className="primary" onClick={saveKey}>Save &amp; reload</button>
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
