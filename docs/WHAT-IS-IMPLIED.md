# Historical concept — not the current Implied product contract

> Archived positioning. The text below preserves an earlier signal/trading
> concept, including unsupported edge and smart-money claims. Do not use it as
> current product copy, a capability inventory, or implementation instructions.
> Current references: [product positioning](../PRODUCT.md),
> [capability baseline](CAPABILITIES.md), and [roadmap](ROADMAP.md).

## Original: What It Is, What It Offers, and How It Works

---

## 1. In one sentence

**Implied turns prediction-market data (from Polymarket) into real-time trading intelligence** — it reads what the crowd is betting on, detects *changes in collective belief before the spot price reacts*, and serves that as a clean API, a live WebSocket feed, and a dashboard.

Think of it as **quant intelligence infrastructure for prediction markets** — closer to a Bloomberg/Kaiko-style data engine than a consumer app.

---

## 2. The core idea (why this works)

A Polymarket price **is a probability**. A market titled *"Will BTC reach $150k?"* trading at `0.07` means the crowd assigns it a **7% chance**.

A single market is just one number. The value comes from combining **many markets at many price levels** to reconstruct the crowd's *full view* of where price might land — effectively a probability distribution over price. From that, everything else follows:

```
many YES/NO probabilities  ──►  the crowd's implied view of price  ──►  derived metrics
   (Polymarket markets)            (an internal distribution)          (sentiment, flow, risk…)
```

But the real edge isn't the distribution itself. It's the **change**. The guiding thesis behind Implied:

> Prediction markets are valuable less because they produce probabilities, and more because they reveal **what belief is changing, how fast, who's changing it, and whether spot price has caught up yet.**

Every feature answers some version of that question. The probability distribution is an internal building block — the *product* is the intelligence on top of it.

---

## 3. What it offers

Capabilities are organized into ten core pillars (plus a board-level regime read and the packaged signal output). Here's the at-a-glance map, followed by what each one actually delivers and how to read it.

| Pillar | The question it answers |
|---|---|
| **Sentiment** | What does the crowd believe about this asset, and how fast is that changing? |
| **Information Flow** *(core)* | What belief changed, how quickly, and with how much money behind it? |
| **Narratives** | Which macro themes (ETF approval, Fed easing, recession…) are repricing, and which assets do they drive? |
| **Divergence** | Where has belief decoupled from price — and what's the trade? |
| **Smart Money** | Is informed (deep-market) money positioned differently from retail? |
| **Market Structure** | Where are the implied price walls — support and resistance? |
| **Risk** | What's the downside tail, the skew, and how much should I trust this read? |
| **Volatility** | How aggressively are traders repricing outcomes *right now*? |
| **Cross-Asset** | Which asset moves first, and what's leading the pack? |
| **Historical Edge** *(the moat)* | Has this kind of signal actually worked before — and in this regime? |

---

### 3.1 Sentiment Intelligence
*What does the crowd believe, and how fast is that belief changing?*

A single volume-weighted **score** from −1 (strongly bearish) to +1 (strongly bullish), read across every directional market for an asset and labeled (`STRONGLY_BEARISH` → `STRONGLY_BULLISH`). But the level is only half of it — Implied surfaces the **change**:

- **1h / 4h / 24h deltas** — the trader-facing "what just changed" view, not a smoothed average.
- **Trend strength (0–1)** — rewards drift that is *both* sizeable *and* directionally consistent across those windows (a steady climb scores higher than a noisy zig-zag of the same net size).
- **Momentum, acceleration, conviction** — the first and second derivatives of belief, plus a conviction measure that blends *how much money* is in the markets with *how much they agree with each other*. High conviction = lots of volume pointing the same way.

### 3.2 Information Flow Intelligence — *the core product*
*What belief changed, how quickly, and with how much money behind it?*

This is the pillar everything else orbits, because a probability that moves on \$50 is noise and the same move on \$5M is a signal.

- **Belief Flow** *(the headline metric)* — signed 24h belief change **× the capital behind it**. It surfaces where conviction is genuinely moving with money attached, aggregated per asset into **net** (directional — which way is the money leaning) and **gross** (total churn — how much repositioning is happening at all).
- **Information Velocity** — how fast belief is moving *right now*, taking the fastest per-hour repricing rate across windows. Spikes when news is actively being priced in.
- **Repricing leaderboard** — every individual market ranked by its conviction-weighted probability move over 1h / 4h / 24h / 7d. The drill-down behind belief flow: *which specific markets* are driving it.
- **Top Surprises** — markets moving *against their own recent trend* (observed move minus the prior-window move). This isolates genuinely **new information** from the mere continuation of an existing drift — a market that was already climbing and keeps climbing isn't a surprise; one that suddenly reverses is.

### 3.3 Narrative Intelligence
*Which macro themes are repricing, and which assets do they drive?*

Individual event markets ("ETH ETF approved," "Fed cuts rates," "recession in 2026," "crypto legislation passes") are clustered into **narratives** treated as first-class entities, each with its own aggregate probability, momentum, **velocity** (points moved over 48h), and conviction.

- **Capital flow per narrative** — 24h belief change × the capital behind it, so you see *funded* narrative moves rather than thin speculation.
- **Narrative heatmap** — a narrative → asset exposure matrix: which assets each theme drives, and in which direction. (E.g. an "ETF approval" narrative repricing up is bullish exposure for the underlying asset.)
- **Narrative ↔ asset correlation** — how a narrative's probability shifts have historically mapped to the asset's actual price, so you know which narratives are worth watching.

### 3.4 Divergence Intelligence — *trade candidates*
*Where has belief decoupled from price — and what's the trade?*

The highest-value output: ranked, directional **trade candidates** (LONG / SHORT + a confidence score + a plain-English rationale), each generated from one of three lenses:

- **Spot divergence** — the prediction market has moved but spot hasn't yet. Covers the explicit cases: crowd bullish & rising while spot is flat/falling, or crowd bearish & falling while spot holds up. The classic "smart crowd, slow tape" setup.
- **Smart-money divergence** — the deep-market cohort is leaning away from retail (see §3.5).
- **Narrative divergence** — a narrative is repricing upward while the asset it's exposed to still lags in spot.

Confidence reflects both *how much* belief has decoupled and *how convicted* the underlying markets are — and a divergence riding a volatility expansion (§3.8) gets an extra conviction boost.

### 3.5 Smart-Money Intelligence
*Is informed money positioned differently from retail?*

Each asset's markets are split into a **deep ("smart money")** cohort and a **thin ("retail")** cohort by market depth, and their sentiment is compared:

- **Gap & signal** — smart minus retail, flagged `SMART_BULLISH`, `SMART_BEARISH`, or `ALIGNED`.
- **Momentum** — how the deep cohort's sentiment has shifted over ~24h.
- **Accumulation flag** — deep money rising *and* already ahead of retail: the "informed money is quietly loading up" pattern.

### 3.6 Market Structure
*Where are the price walls the crowd is defending?*

Read off the implied strike-probability curve:

- **Probability cliffs** — strike levels where the crowd's conviction collapses sharply (a steep drop in the survival curve), revealing where the market expects price to stall.
- **Support / resistance levels** — those walls promoted into usable price zones, each with a strength score — directly actionable as stop and target levels.

### 3.7 Risk Intelligence
*What's the downside, the upside tail, and how much should I trust this read?*

- **Tail-risk ladder** — the implied probability of a −5% / −10% / −20% / −30% crash, collapsed into a single 0–100 crash score (deeper crashes weighted more heavily, since they matter more to a hedger).
- **Skew** — upside tail mass vs downside tail mass, with a bias label — the options-desk read on whether the crowd is pricing more room up or down.
- **Confidence score (0–100)** — one trust number that folds together how *tight* the implied distribution is, how *convicted* the markets are, and how *many* markets back it. It replaces raw confidence intervals with a single "how much should I weight this" figure.

### 3.8 Volatility Intelligence
*How aggressively are traders repricing outcomes right now?* — not "what has price already done."

A prediction-market-native volatility built from **repricing intensity** in short-dated, near-the-money markets — *not* from price history, options, or distribution width. It measures the speed of belief change, not the spread of outcomes:

- **Probability velocity / acceleration** — how fast near-spot markets are repricing, and whether that's speeding up (information arriving faster).
- **Repricing density** — what share of near-spot markets are moving at once (the whole local structure shifting vs one isolated market).
- **0–100 score + regime** (`VERY_LOW` → `EXTREME`), blending velocity, acceleration, density, and the capital behind the repricing.
- **Expansion / compression** — traders rapidly repricing (expansion, vol underpriced) vs uncertainty collapsing (compression), plus 1h/4h/24h momentum on the score.

### 3.9 Cross-Asset Intelligence
*Which asset moves first, and what's leading the pack?*

- **Lead / lag** — which asset's moves tend to precede another's, and by roughly how many hours — so you can watch the leader to anticipate the laggard.
- **Spillover** — per-asset influence *exerted* vs *received*, and the net of the two.
- **Relative strength** — assets ranked by cumulative return over the window.
- **Contagion betas** — how sensitively each asset co-moves with a chosen base asset.

### 3.10 Historical Edge — *the moat*
*Has this kind of signal actually worked — and in this regime?*

Every signal Implied fires is recorded with its entry conditions, and its forward return is filled in later. Over time that builds an empirical track record no competitor can backfill:

- **Hit rate** with a 95% Wilson confidence interval, plus average 1d/7d return and sample size, per signal type.
- **Sharpe** — per-trade risk-adjusted return.
- **Regime performance** — how each signal type has done *conditioned on the market regime it fired in* (a setup that works in risk-on may fail in risk-off).
- **Confidence calibration** — empirical edge per (signal type × regime × fired-confidence bucket), turning a stated confidence into an *expected, regime-aware* return.

### 3.11 Market Regime *(the board-level read)*
*What mood is the whole market in?*

A single **6-state** regime across three axes — **Risk** (on/off), **Liquidity** (expansion/contraction), and **Regulatory** (optimism/fear) — with a headline state and a component breakdown (crypto sentiment, Fed-easing odds, ETF odds, recession odds, regulatory crackdown). The top-of-funnel "frame the day" read.

### 3.12 Live Signals *(the packaged output)*
*Just tell me the actionable setups.*

The pillars above are continuously distilled into de-duplicated **signals** — bullish/bearish divergence, volatility expansion/compression, breakout momentum, narrative acceleration. Each carries a confidence and strength score, a human-readable reason, the specific markets that triggered it, a **rarity/quality** score (rare setups rank higher), and its attached empirical performance from §3.10. De-duplication means a persistent condition refreshes a single alert instead of spamming new ones.

---

## 4. How it works (architecture)

Two long-running processes share a database and a cache. **The worker writes; the API reads. They meet in Postgres + Redis.** Nothing heavy is computed inside an HTTP request, which is why the API stays fast.

```
 Polymarket Gamma API ──┐
 Spot price feed ───────┤
                        ▼
        ┌──────────────────────────┐   writes time-series
        │  Ingestion                │──► Market + MarketSnapshot + PriceTick
        │  (fetch · normalize ·     │
        │   categorize · snapshot)  │
        └──────────────────────────┘
                        │  (periodic BullMQ job)
                        ▼
        ┌──────────────────────────┐   pure functions over an
        │  Analytics worker         │──► AssetMarketSet → ~20 engines
        │  (sentiment, flow,        │    (deterministic, unit-tested)
        │   divergence, risk, …)    │
        └──────────────────────────┘
                        │  upserts rolled-up rows + appends history
                        ▼
        AssetAnalytics · Narrative · Signal · SignalOutcome
                        │
          ┌─────────────┴──────────────┐
          ▼                            ▼
   ┌─────────────┐              ┌──────────────┐
   │ REST API    │              │ WebSocket    │
   │ /v1/*       │              │ /ws/stream   │
   └─────────────┘              └──────────────┘
                  └────────┬─────────┘
                           ▼
                  Live belief-flow dashboard
```

**The pipeline, step by step:**

1. **Ingestion** fetches raw markets from Polymarket's Gamma API (plus a spot-price reference feed), normalizes their many different shapes into one uniform structure, and categorizes each (e.g. CRYPTO_PRICE / MACRO / ETF, and UP_DOWN / PRICE_RANGE / HIT_PRICE). It writes a new time-series snapshot **only when probability or volume moves materially** — so the history stays dense with signal and free of noise.

2. **Analytics** runs on a schedule. For each asset it assembles an `AssetMarketSet` (markets + recent snapshot series + spot series), buckets price markets by time-to-expiry into horizons (`7d / 30d / 90d / 1y` — mixing a one-week and a one-year market would be meaningless), then runs every engine. Engines are **pure functions** with no database access, so they're deterministic, easily tested, and back-testable. Results are rolled up into one row per asset+horizon, with immutable history snapshots appended to power the "what changed in the last 1h/4h/24h" metrics.

3. **Signals & outcomes** — each cycle drafts signals, de-duplicates them (so a persistent condition refreshes one alert instead of spamming), and tracks the forward return of past signals to build the empirical track record.

4. **Delivery** — the API serves rolled-up data over REST; a Redis-backed pub/sub bus fans out live events to WebSocket clients; the dashboard stitches it all into one screen.

---

## 5. Delivery & access

- **REST API** — base path `/v1`, every route authenticated with an API key (`x-api-key: <key>`). Interactive docs (Scalar UI) are served at `/docs`.
- **WebSocket** — connect to `/ws/stream` for live events: `market.updated`, `signal.created`, `volatility.changed`, `narrative.shifted`, `regime.changed`, `distribution.shifted`.
- **Dashboard** — a dependency-free "terminal for belief flow" served at `/`, showing regime, sentiment & smart money, belief flow, top divergences, narrative shifts, cross-asset lead/lag, best signals, asset drill-downs, and a live event stream.

### A few representative endpoints

| Endpoint | Returns |
|---|---|
| `GET /v1/assets/:asset` | Per-asset analytics: sentiment (+1h/4h/24h), volatility, smart money, belief flow, tail risk, confidence score |
| `GET /v1/flow` | Belief-flow ranking + per-asset net/gross flow |
| `GET /v1/divergences` | Ranked LONG/SHORT trade candidates with rationale |
| `GET /v1/narratives` · `/narratives/heatmap` | Active narratives + their asset-exposure matrix |
| `GET /v1/signals` | Live signals with reasoning and empirical performance |
| `GET /v1/regime` | The 6-state market-regime read |

---

## 6. How someone actually uses it

A trader's day, mapped to the product:

- **Morning read — "what's the board doing?"** → `GET /v1/regime` for the risk/liquidity/regulatory state, then `GET /v1/assets` to see which assets have rising belief flow and confidence.
- **Find the edge — "what changed, and is spot behind?"** → `GET /v1/flow` (biggest funded belief moves) → `GET /v1/divergences` (ranked trade candidates) → `GET /v1/top-surprises` (genuinely new information).
- **Confirm conviction — "who's positioned?"** → `GET /v1/assets/:asset/smart-money` (is deep money accumulating ahead of retail?) + narratives driving the move.
- **Size & risk — "what's the downside?"** → tail-risk ladder + skew + implied support/resistance levels for stops and targets.
- **Trust the signal — "has this worked before?"** → live signals carry their empirical hit rate; regime-performance and calibration tell you whether the setup works *in the current regime*.

Or just open the **dashboard** — it assembles all of the above into one live screen.

---

## 7. The short version

- **What it is:** an API-first engine that converts Polymarket prediction-market data into real-time trading intelligence.
- **The bet:** prediction markets reveal *belief changes before spot reacts* — Implied finds and ranks those changes.
- **What it offers:** sentiment, belief flow, narratives, divergence trade candidates, smart-money tracking, risk/volatility, cross-asset relationships, and an empirically-tracked signal record — across ~10 pillars.
- **How it works:** a worker ingests and computes (~20 pure, tested engines on a schedule); an API serves the results fast; Redis fans out live events; a dashboard ties it together.

