/** Explicitly supported HTTP surfaces for the small BTC deployment. */
export function researchRouteEnabled(route: string, asset?: string): boolean {
  if (!route.startsWith('/v1/')) return true;
  if (route.startsWith('/v1/intelligence/BTC')) return !route.endsWith('/trade');
  return asset?.toUpperCase() === 'BTC' &&
    /^\/v1\/assets\/:asset\/(dashboard|options-distributions|options-collection|options-monitoring|distribution|distribution-series|market-state|tail-surface|term-structure)$/.test(route);
}
