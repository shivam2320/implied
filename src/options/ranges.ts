/** Gaussian-equivalent central coverage, applied as quantiles to the fitted law.
 * These are not mean ± n standard deviations of a non-normal price distribution.
 */
export const IMPLIED_RANGE_BANDS = [
  { sigma: 1, mass: 0.6826894921370859 },
  { sigma: 2, mass: 0.9544997361036416 },
  { sigma: 3, mass: 0.9973002039367398 },
] as const;
