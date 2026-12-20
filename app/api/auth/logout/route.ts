import { NextRequest, NextResponse } from 'next/server';
import { authService } from '@/lib/auth/service';
import { initDatabase } from '@/lib/db/init';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// POST /api/auth/logout (Section 1.6)
// Invalidates token server-side in sessions store
export async function POST(req: NextRequest) {
  try {
    await ensureDb();

    // Read token from cookie or Authorization header
    const cookieToken = req.cookies.get('sasyam_session')?.value;
    const authHeader = req.headers.get('authorization');
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null;
    const token = cookieToken || bearerToken;

    if (token) {
      await authService.logout(token);
    }

    const response = NextResponse.json({
      success: true,
      message: 'Logged out successfully; session invalidated server-side',
    });

    // Clear all session cookies
    response.cookies.delete('sasyam_session');
    response.cookies.delete('sasyam_active');
    response.cookies.set('sasyam_session', '', { path: '/', maxAge: 0, expires: new Date(0) });
    response.cookies.set('sasyam_active', '', { path: '/', maxAge: 0, expires: new Date(0) });
    return response;
  } catch (error: any) {
    console.error('[Auth Logout Error]:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

