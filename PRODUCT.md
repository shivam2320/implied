# Implied

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users and purpose

Institutional research, quantitative and risk teams investigating crypto market pricing, plus trading terminals licensing distribution data for their own charts. The dashboard supports research; the API supplies reproducible data and historical observations.

## Positioning

Implied is an institutional market-implied probability data and intelligence provider. Probability, distributions, volatility, options and market structure form one identity. Outputs are descriptive measurements with provenance and limitations, not trading recommendations or demonstrated forecasting edge.

Shape is a separate trading-terminal brand. Implied supplies distribution data to Shape or other terminals through an explicit interface. Trading screens and execution-related code currently present in this repository are prototype work; their relocation is deferred, not authorized by this product brief.

The next commercial direction is licensing distributions on partners' existing price charts. Start with a data API and one real partner integration; package a reusable SDK only after integration experience establishes the need. No external terminal partner has been identified as of 19 December 2026.

## Capabilities and evidence

The Next.js dashboard includes BTC probability intelligence, historical comparisons, research questions, and separate prediction-market/options exploration. Options collection includes Deribit and Delta for configured BTC/ETH assets, plus BTC-only Derive and Paradex adapters. Adapter presence does not establish usable live coverage. The historical intelligence API is BTC-only.

Options distributions are risk-neutral pricing measures, not real-world forecasts. Prediction-market contracts have their own settlement semantics; terminal calculations exclude unusable or path-dependent fits. Cross-source comparisons require verified compatible settlements. Density height is not interval probability.

The current candle chart and distribution curve are separate visualizations; a price-axis-aligned terminal overlay and external integration contract remain development work. Landing options metrics remain example data. Customer payments, hosted readiness, predictive edge and redistribution rights have not been established by the capability review.

Implementation evidence and verification status: [capability baseline](docs/CAPABILITIES.md). Sequencing and acceptance gates: [roadmap](docs/ROADMAP.md).

## Confirmed decisions

- Landing at `/`; existing application available at `/dashboard`.
- Contact destination: https://x.com/implied_live.
- Preserve the user's black, orange, off-white and fine teal-curve visual reference.
- Crisp, selective content with a strong visual identity and inspectable work.
