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

// POST /api/auth/login (Section 1.4)
export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const body = await req.json();

    const { identifier, username, phone, password } = body;
    const resolvedId = identifier || username || phone;

    const result = await authService.login({
      identifier: resolvedId,
      password,
    });

    const response = NextResponse.json({
      success: true,
      message: 'Logged in successfully',
      token: result.token,
      farmer: result.farmer,
      expiresAt: result.expiresAt,
    });

    // Set secure HTTP-only session cookie
    response.cookies.set('sasyam_session', result.token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 60 * 60, // 7 days
    });

    // Set active manual sign-in flag for current session
    response.cookies.set('sasyam_active', '1', {
      httpOnly: false,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 60 * 60,
    });

    return response;
  } catch (error: any) {
    console.warn('[Auth Login Warning]:', error.message);
    const status = error.message.includes('locked') ? 429 : 401;
    return NextResponse.json(
      { success: false, error: error.message },
      { status }
    );
  }
}

