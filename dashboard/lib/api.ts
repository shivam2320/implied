// Tiny API client for the Implied backend. Requests go to same-origin `/v1`,
// which Next rewrites to the backend (see next.config.mjs) — no CORS needed.

export const ENV_API_KEY = process.env.NEXT_PUBLIC_API_KEY || 'dev-local-key';

export function getKey(): string {
  if (typeof window === 'undefined') return ENV_API_KEY;
  return localStorage.getItem('imp_key') || ENV_API_KEY;
}

export interface ApiOptions { signal?: AbortSignal; method?: 'GET' | 'POST' | 'DELETE'; body?: unknown }

export async function api<T = any>(path: string, options: ApiOptions = {}): Promise<T> {
  const r = await fetch('/v1' + path, { method: options.method || 'GET', headers: { 'x-api-key': getKey(), ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}) }, signal: options.signal, ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}) });
  if (!r.ok) {
    let detail = '';
    let details: unknown;
    let code: string | undefined;
    try {
      const body = await r.json();
      detail = body?.error?.message || body?.message || '';
      details = body?.error?.details;
      code = body?.error?.code;
    } catch { /* response has no JSON error body */ }
    const e: any = new Error(detail || `Request failed (${r.status})`);
    e.status = r.status;
    e.details = details;
    e.code = code;
    throw e;
  }
  const j = await r.json();
  return (j.data !== undefined ? j.data : j) as T;
}

// Fetch that never throws — returns null on error, so one dead panel can't blank
// the whole board. Errors are surfaced per-panel by the caller.
export async function tryApi<T = any>(path: string, options: ApiOptions = {}): Promise<T | null> {
  try {
    return await api<T>(path, options);
  } catch {
    return null;
  }
}
