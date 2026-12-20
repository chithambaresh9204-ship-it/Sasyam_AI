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

// POST /api/auth/forgot-password (Section 1.5)
export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const body = await req.json();

    const { identifier, phone, email } = body;
    const lookup = identifier || phone || email;

    if (!lookup) {
      return NextResponse.json(
        { success: false, error: 'Phone or email identifier is required' },
        { status: 400 }
      );
    }

    const result = await authService.forgotPassword(lookup);
    return NextResponse.json(result);
  } catch (error: any) {
    console.error('[Auth Forgot Password Error]:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

