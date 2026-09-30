// Shared formatters + label humanizers (ported from the static dashboard).

export const ASSETS = ['BTC', 'ETH', 'SOL', 'XRP', 'DOGE'];

export const num = (x: any, d = 2): string =>
  x == null || Number.isNaN(x) ? '—' : Number(x).toLocaleString(undefined, { maximumFractionDigits: d });

export function usd(x: any): string {
  if (x == null) return '—';
  const a = Math.abs(x);
  if (a >= 1000) return '$' + Number(x).toLocaleString(undefined, { maximumFractionDigits: 0 });
  if (a >= 1) return '$' + num(x, 2);
  return '$' + num(x, 6);
}

export const pct = (x: any, d = 2): string => (x == null ? '—' : (x >= 0 ? '+' : '') + num(x, d) + '%');
export const cls = (x: any): string => (x == null ? 'muted' : x > 0 ? 'green' : x < 0 ? 'red' : 'muted');

// HTML-string panels are rendered with dangerouslySetInnerHTML. Keep all
// venue/user supplied copy inert before interpolating it into those panels.
export function escapeHtml(value: any): string {
  return String(value ?? '').replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
}

export function sigClass(s: any): 'up' | 'down' | 'flat' {
  if (!s) return 'flat';
  s = String(s).toLowerCase();
  if (/bull|up|undervalue|risk_on|expansion/.test(s)) return 'up';
  if (/bear|down|overvalue|risk_off/.test(s)) return 'down';
  return 'flat';
}

const LABELS: Record<string, string> = {
  STRONGLY_BULLISH: 'Strongly Bullish', BULLISH: 'Bullish', NEUTRAL: 'Neutral', BEARISH: 'Bearish', STRONGLY_BEARISH: 'Strongly Bearish',
  RISK_ON: 'Risk On', RISK_OFF: 'Risk Off', LIQUIDITY_EXPANSION: 'Liquidity Expansion', LIQUIDITY_CONTRACTION: 'Liquidity Contraction',
  REGULATORY_OPTIMISM: 'Regulatory Optimism', REGULATORY_FEAR: 'Regulatory Fear',
  VERY_LOW: 'Very Low', LOW: 'Low', NORMAL: 'Normal', MODERATE: 'Moderate', ELEVATED: 'Elevated', HIGH: 'High', EXTREME: 'Extreme',
  EXPANSION: 'Expanding', COMPRESSION: 'Compressing', STABLE: 'Stable',
  UPSIDE: 'Upside', DOWNSIDE: 'Downside', BALANCED: 'Balanced',
  SMART_BULLISH_DIVERGENCE: 'Large-holder allocation higher', SMART_BEARISH_DIVERGENCE: 'Large-holder allocation lower', ALIGNED: 'Similar allocation',
  'market.updated': 'Market update', 'measurements.updated': 'Measurements updated', 'volatility.changed': 'Repricing-state update',
  'narrative.shifted': 'Narrative shift', 'regime.changed': 'Regime change', 'distribution.shifted': 'Distribution shift',
  decent: 'Decent', strong: 'Strong', very_strong: 'Very Strong',
};

export function hz(s: any): string {
  if (s == null || s === '') return '—';
  const k = String(s);
  if (LABELS[k]) return LABELS[k];
  if (LABELS[k.toUpperCase()]) return LABELS[k.toUpperCase()];
  return k.toLowerCase().replace(/[._]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}
