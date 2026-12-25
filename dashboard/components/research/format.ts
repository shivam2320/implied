export const figure = (n: number | null | undefined, digits = 2) => n == null ? '—' : n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
export const change = (n: number | null | undefined) => n == null ? 'No matched reading' : `${n > 0 ? '+' : ''}${figure(n)} vol pts`;
export const date = (value: string) => new Date(value).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
