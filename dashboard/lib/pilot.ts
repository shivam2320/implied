export type Monitor = {
  id: string; source: string; expires_at: string; model_version: string; settlement_reference: string;
  threshold: number; operator: 'gt' | 'lte'; alert_change_pp: number; baseline_id: string; current_id?: string;
  baseline_probability?: number; probability?: number; change_pp?: number; observed_at?: string;
  baseline_observed_at?: string; checked_at: string; flags?: string[]; status: 'watching' | 'triggered' | 'unavailable' | 'expired';
};
export type MonitorPage = { checked_at: string; monitors: Monitor[] };
const cell = (value: unknown) => {
  const raw = String(value ?? '');
  // Neutralize spreadsheet formulas while preserving actual numeric values.
  const text = typeof value === 'string' && /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${text.replace(/"/g, '""')}"`;
};
export function monitorsCsv(rows: Monitor[]) {
  const keys: (keyof Monitor)[] = ['source', 'expires_at', 'threshold', 'operator', 'status', 'baseline_probability', 'probability', 'change_pp', 'alert_change_pp', 'baseline_observed_at', 'observed_at', 'checked_at', 'model_version', 'settlement_reference', 'baseline_id', 'current_id', 'flags'];
  return [keys.join(','), ...rows.map((row) => keys.map((key) => cell(Array.isArray(row[key]) ? (row[key] as string[]).join('; ') : row[key])).join(','))].join('\r\n');
}
export function downloadFile(name: string, body: string, type: string) {
  const url = URL.createObjectURL(new Blob([body], { type }));
  const a = document.createElement('a'); a.href = url; a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
