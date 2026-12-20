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

// POST /api/auth/signup (Section 1.3)
export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const body = await req.json();

    const result = await authService.signup(body);

    return NextResponse.json(
      {
        success: true,
        message: 'Account created successfully',
        data: result.farmer,
        prefillUsername: result.prefillUsername,
      },
      { status: 201 }
    );
  } catch (error: any) {
    console.warn('[Auth Signup Error]:', error.message);
    return NextResponse.json(
      { success: false, error: error.message },
      { status: 400 }
    );
  }
}

