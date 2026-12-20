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

// POST /api/auth/reset-password (Section 1.5)
// Invalidates all active sessions for that account once password is changed
export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const body = await req.json();

    const { token, newPassword, confirmPassword } = body;

    await authService.resetPassword(token, newPassword, confirmPassword);

    return NextResponse.json({
      success: true,
      message: 'Password reset successfully. All active sessions have been invalidated.',
    });
  } catch (error: any) {
    console.warn('[Auth Reset Password Warning]:', error.message);
    return NextResponse.json({ success: false, error: error.message }, { status: 400 });
  }
}

