import { getExactFeaturedMetrics, type ExactSeriesSelector } from './marketState.service.js';

/**
 * A descriptive feature feed for dashboards and API consumers. Selection is
 * based on magnitude/availability only; it never emits a position, action,
 * expected return or trading recommendation.
 */
export function getFeaturedMetrics(asset: string, selector: ExactSeriesSelector = {}) {
  return getExactFeaturedMetrics(asset, selector);
}
