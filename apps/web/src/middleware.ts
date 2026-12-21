import { NextResponse, type NextRequest } from 'next/server';

/** Sends visitors without a session to the sign-in page. The API still checks every request. */
export function middleware(req: NextRequest) {
  const hasSession = req.cookies.has('hris_at') || req.cookies.has('hris_rt');
  if (!hasSession) {
    const url = req.nextUrl.clone();
    url.pathname = '/login';
    url.search = req.nextUrl.pathname === '/' ? '' : `?next=${encodeURIComponent(req.nextUrl.pathname)}`;
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = { matcher: ['/((?!api|login|_next|favicon.ico).*)'] };
