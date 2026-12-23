import { NextRequest, NextResponse } from 'next/server';

/** Local/reference BFF: only fixed read routes; the service key never reaches the browser. */
export async function GET(request: NextRequest) {
  const key = process.env.IMPLIED_TERMINAL_API_KEY;
  const origin = process.env.IMPLIED_TERMINAL_API_URL ?? 'http://127.0.0.1:4000';
  const query = request.nextUrl.searchParams;
  const mode = query.get('mode');
  let path: string;
  if (mode === 'series') {
    path = '/v1/intelligence/BTC/series?' + new URLSearchParams({ source: 'deribit', as_of: new Date().toISOString(), offset: '0' });
  } else if (mode === 'snapshot') {
    const expiry = query.get('expiry'), model = query.get('model');
    if (!expiry || !Number.isFinite(Date.parse(expiry)) || !model || model.length > 100) return NextResponse.json({ error: 'Invalid series' }, { status: 400 });
    path = '/v1/intelligence/BTC/distributions?' + new URLSearchParams({
      source: 'deribit', expires_at: expiry, model_version: model, as_of: new Date().toISOString(), limit: '1',
    });
  } else if (mode === 'overlay') {
    const id = query.get('id'), at = query.get('as_of');
    if (!id || id.length > 128 || !at || !Number.isFinite(Date.parse(at))) return NextResponse.json({ error: 'Invalid snapshot' }, { status: 400 });
    path = `/v1/intelligence/BTC/distributions/${encodeURIComponent(id)}/overlay?` + new URLSearchParams({ as_of: at });
  } else if (mode === 'candles') {
    path = '/v1/intelligence/BTC/candles?resolution=60';
  } else return NextResponse.json({ error: 'Unknown reference request' }, { status: 400 });
  if (!key) return NextResponse.json({ error: 'Configure IMPLIED_TERMINAL_API_KEY on the dashboard server.' }, { status: 503 });
  try {
    const result = await fetch(new URL(path, origin), { headers: { 'x-api-key': key }, cache: 'no-store',
      redirect: 'error', signal: AbortSignal.timeout(15_000) });
    if (!result.ok) return NextResponse.json({ error: `Reference data unavailable (${result.status}).` }, { status: result.status });
    return NextResponse.json(await result.json(), { headers: { 'Cache-Control': 'private, no-store' } });
  } catch { return NextResponse.json({ error: 'Reference API is unavailable.' }, { status: 503 }); }
}
