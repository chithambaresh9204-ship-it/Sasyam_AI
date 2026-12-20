import { NextRequest, NextResponse } from 'next/server';
import { authService } from '@/lib/auth/service';
import { verifyJwt } from '@/lib/auth/jwt';
import { initDatabase } from '@/lib/db/init';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// GET /api/auth/me
export async function GET(req: NextRequest) {
  try {
    const cookieToken = req.cookies.get('sasyam_session')?.value;
    const authHeader = req.headers.get('authorization');
    const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.substring(7) : null;
    const token = cookieToken || bearerToken;

    if (!token) {
      return NextResponse.json({ success: false, error: 'Unauthorized: No active session token' }, { status: 401 });
    }

    // Fast-path: valid JWT does not require DB initialization on cold boot
    if (!verifyJwt(token)) {
      await ensureDb();
    }

    const farmer = await authService.validateSession(token);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Session invalid or expired' }, { status: 401 });
    }

    return NextResponse.json({ success: true, farmer });
  } catch (error: any) {
    console.error('[Auth Me Error]:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

