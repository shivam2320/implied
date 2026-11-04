import { NextRequest, NextResponse } from 'next/server';

export function middleware(request: NextRequest) {
  const host = request.headers.get('host')?.split(':')[0].toLowerCase();
  const url = request.nextUrl.clone();

  if (host === 'app.implied.live') {
    if (url.pathname === '/') {
      url.pathname = '/dashboard';
      return NextResponse.rewrite(url);
    }
    if (url.pathname === '/dashboard') {
      url.pathname = '/';
      return NextResponse.redirect(url, 308);
    }
  }

  if ((host === 'implied.live' || host === 'www.implied.live') && url.pathname === '/dashboard') {
    url.hostname = 'app.implied.live';
    url.protocol = 'https:';
    url.port = '';
    url.pathname = '/';
    return NextResponse.redirect(url, 308);
  }

  return NextResponse.next();
}

export const config = { matcher: ['/', '/dashboard'] };
