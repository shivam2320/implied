/**
 * Relevance filters applied when assembling the analytics market set.
 *
 * Sub-hourly "up or down" candle markets carry a minute-level clock in the title
 * (e.g. "…5:25AM-5:30AM ET"). Their outcome hinges on a few minutes of price
 * action rather than crowd belief, so they are excluded from every analytic.
 * Hourly ("…5AM ET") and daily markets (no minute-level time) are kept.
 *
 * The categorizer can't be trusted for this — it defaults such titles to
 * windowHours: 24 — so we detect them by the `H:MM AM/PM` timestamp directly.
 */
const INTRADAY_CANDLE_RE = /\b\d{1,2}:\d{2}\s*(?:am|pm)\b/i;

export function isIntradayCandle(title: string): boolean {
  return INTRADAY_CANDLE_RE.test(title);
}
