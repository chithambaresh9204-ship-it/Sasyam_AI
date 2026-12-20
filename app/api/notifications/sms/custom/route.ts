import { NextRequest, NextResponse } from 'next/server';
import { initDatabase } from '@/lib/db/init';
import { getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import {
  getCustomSmsAdminContext,
  isAdministratorFarmer,
  sendAdminCustomSms,
} from '@/lib/notifications/custom-sms';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

export async function GET(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getStrictlyAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    if (!isAdministratorFarmer(farmer)) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: Administrator access required.' },
        { status: 403 }
      );
    }

    const context = await getCustomSmsAdminContext(farmer);
    return NextResponse.json(
      { success: true, ...context },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (err: any) {
    console.error('[/api/notifications/sms/custom GET Error]:', err?.message);
    return NextResponse.json(
      { success: false, error: 'Failed to load custom SMS composer context.' },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getStrictlyAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Explicit session required.' },
        { status: 401 }
      );
    }
    if (!isAdministratorFarmer(farmer)) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: Administrator access required.' },
        { status: 403 }
      );
    }

    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const headerIdemp = req.headers.get('idempotency-key')?.trim();
    const bodyIdemp = typeof body.idempotencyKey === 'string' ? body.idempotencyKey.trim() : '';

    const result = await sendAdminCustomSms({
      farmer,
      message: body.message,
      confirmed: body.confirmed,
      requestedRecipient: body.recipient ?? body.phone,
      idempotencyKey: bodyIdemp || headerIdemp || undefined,
    });

    return NextResponse.json(result.body, {
      status: result.statusCode,
      headers: { 'Cache-Control': 'private, no-store' },
    });
  } catch (err: any) {
    console.error('[/api/notifications/sms/custom POST Error]:', err?.message);
    return NextResponse.json(
      { success: false, error: 'Failed to send custom SMS.' },
      { status: 500 }
    );
  }
}
