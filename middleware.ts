import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  // Static assets and internal next routes
  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/static') ||
    pathname.includes('.') ||
    pathname === '/favicon.ico'
  ) {
    return NextResponse.next();
  }

  // Public APIs that do not require farmer auth
  if (
    pathname.startsWith('/api/auth') ||
    pathname.startsWith('/api/ingest') ||
    pathname.startsWith('/api/simulate') ||
    pathname.startsWith('/api/telemetry') ||
    pathname.startsWith('/api/weather') ||
    pathname.startsWith('/api/rain-skip') ||
    pathname.startsWith('/api/sensors') ||
    pathname.startsWith('/api/ml') ||
    pathname.startsWith('/api/predictor')
  ) {
    return NextResponse.next();
  }

  const sessionToken = request.cookies.get('sasyam_session')?.value;
  const activeSession = request.cookies.get('sasyam_active')?.value;

  // Visiting /login, /landing, API documentation (/docs), health, or db-check is ALWAYS allowed
  if (
    pathname === '/login' ||
    pathname === '/landing' ||
    pathname === '/health' ||
    pathname === '/db-check' ||
    pathname.startsWith('/docs') ||
    pathname.startsWith('/api-docs')
  ) {
    return NextResponse.next();
  }

  // Section 1 & User Requirement: Unauthenticated root visits land on /landing overview; other views gate to /login
  if (!sessionToken || !activeSession) {
    if (pathname === '/') {
      return NextResponse.redirect(new URL('/landing', request.url));
    }
    if (!pathname.startsWith('/api/')) {
      return NextResponse.redirect(new URL('/login', request.url));
    }
  }

  // Protected API routes validate session token presence in production or when REQUIRE_AUTH=true.
  // /api/alerts/evaluate supports either authenticated farmer session OR x-cron-secret inside the route handler.
  const requireStrictAuth =
    process.env.NODE_ENV === 'production' || process.env.REQUIRE_AUTH === 'true';

  if (
    requireStrictAuth &&
    (pathname.startsWith('/api/fields') ||
      pathname.startsWith('/api/farm-tasks') ||
      pathname.startsWith('/api/irrigation') ||
      pathname.startsWith('/api/settings') ||
      pathname.startsWith('/api/team') ||
      pathname.startsWith('/api/reports') ||
      pathname.startsWith('/api/notifications/push') ||
      pathname.startsWith('/api/notifications/demo') ||
      (pathname.startsWith('/api/alerts') && pathname !== '/api/alerts/evaluate'))
  ) {
    const authHeader = request.headers.get('authorization');
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;
    const token = sessionToken || bearerToken;

    if (!token) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid farmer session token required' },
        { status: 401 }
      );
    }
  }

  // Default: unauthenticated non-api routes redirect to login
  if (!sessionToken && !pathname.startsWith('/api/')) {
    return NextResponse.redirect(new URL('/login', request.url));
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
