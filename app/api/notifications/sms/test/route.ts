import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import { isDestinationSuppressed, maskContactAddress } from '@/lib/notifications/suppressions';
import { normalizeIndianPhone } from '@/lib/notifications/validation';
import {
  getTextBeeBatchStatus,
  getTextBeeConfigStatus,
  sendTextBeeSms,
} from '@/lib/notifications/textbee-sms-service';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

async function isAdministratorFarmer(farmer: { id: string; username?: string }): Promise<boolean> {
  const adminIdsRaw = process.env.ADMIN_FARMER_IDS?.trim();
  const adminUsernamesRaw = process.env.ADMIN_USERNAMES?.trim();
  if (!adminIdsRaw && !adminUsernamesRaw) {
    // Fail closed: ordinary farmers, MANAGERs, and VIEWERs cannot access without explicit admin allowlist
    return false;
  }

  if (adminIdsRaw) {
    const allowedIds = new Set(
      adminIdsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    );
    if (allowedIds.has(farmer.id)) return true;
  }

  if (adminUsernamesRaw && farmer.username) {
    const allowedUsers = new Set(
      adminUsernamesRaw
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );
    if (allowedUsers.has(farmer.username.toLowerCase())) return true;
  }

  return false;
}

// GET /api/notifications/sms/test?smsBatchId=... - Admin-only TextBee batch delivery status lookup
export async function GET(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getStrictlyAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }
    if (!(await isAdministratorFarmer(farmer))) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: Administrator access required.' },
        { status: 403 }
      );
    }

    const smsBatchId = new URL(req.url).searchParams.get('smsBatchId')?.trim() || '';
    if (!smsBatchId) {
      return NextResponse.json(
        { success: false, error: 'smsBatchId query parameter is required.' },
        { status: 400 }
      );
    }

    const statusRes = await getTextBeeBatchStatus({ smsBatchId });
    return NextResponse.json(
      {
        success: statusRes.ok,
        smsBatchId,
        status: statusRes.status,
        mappedStatus: statusRes.mappedStatus,
        batchStatus: statusRes.batchStatus,
        batch: statusRes.batch,
        messages: statusRes.messages,
        error: statusRes.error || undefined,
      },
      { status: statusRes.ok ? 200 : 502 }
    );
  } catch (error: any) {
    console.error('[/api/notifications/sms/test GET Error]:', error?.message);
    return NextResponse.json({ success: false, error: 'Failed to query SMS batch status.' }, { status: 500 });
  }
}

// POST /api/notifications/sms/test - Admin-only single test SMS via TextBee
export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getStrictlyAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Explicit session required for Admin Test SMS.' },
        { status: 401 }
      );
    }

    if (!(await isAdministratorFarmer(farmer))) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Forbidden: Explicit administrator authorization (ADMIN_FARMER_IDS) is required to send test SMS.',
        },
        { status: 403 }
      );
    }

    let body: Record<string, unknown> = {};
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      body = {};
    }

    if (
      body.farmerId !== undefined &&
      body.farmerId !== null &&
      String(body.farmerId) !== farmer.id
    ) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: Cannot spoof farmerId.' },
        { status: 403 }
      );
    }

    const adminTestPhone = process.env.ADMIN_TEST_PHONE?.trim() || '';
    if (
      typeof body.toPhone === 'string' &&
      body.toPhone.trim() &&
      normalizeIndianPhone(body.toPhone) !== normalizeIndianPhone(adminTestPhone || farmer.phone)
    ) {
      return NextResponse.json(
        {
          success: false,
          error: 'Forbidden: Recipient override is not permitted; test SMS only sends to the authorized admin phone.',
        },
        { status: 403 }
      );
    }

    const configStatus = getTextBeeConfigStatus();
    if (!configStatus.configured) {
      return NextResponse.json(
        { success: false, error: configStatus.reason || 'TextBee SMS is not configured.' },
        { status: 503 }
      );
    }

    const requestedPhone = adminTestPhone || farmer.phone;
    const normalizedPhone = normalizeIndianPhone(requestedPhone);
    if (!normalizedPhone) {
      return NextResponse.json(
        { success: false, error: 'A valid E.164 recipient phone number is required.' },
        { status: 400 }
      );
    }

    const supp = await isDestinationSuppressed('SMS', normalizedPhone);
    if (supp.suppressed) {
      return NextResponse.json(
        { success: false, error: 'Destination phone number is currently suppressed.' },
        { status: 400 }
      );
    }

    const customMessage =
      typeof body.message === 'string' && body.message.trim()
        ? body.message.trim().slice(0, 300)
        : 'Sasyam AI Admin Test SMS: TextBee gateway integration verified.';

    const idempotencyKey =
      typeof body.idempotencyKey === 'string' && body.idempotencyKey.trim()
        ? body.idempotencyKey.trim()
        : `admin-test-${farmer.id}-${crypto.randomUUID().slice(0, 12)}`;

    const res = await sendTextBeeSms({
      toPhone: normalizedPhone,
      body: customMessage,
      idempotencyKey,
    });

    const nowIso = new Date().toISOString();
    await db.run(
      `INSERT INTO sms_alerts_log (farmer_id, field_id, phone, alert_type, message, status, sent_at)
       VALUES (?, 'ADMIN_TEST', '[REDACTED]', 'ADMIN_TEST_SMS', ?, ?, ?)`,
      [
        farmer.id,
        res.outcome === 'SENT'
          ? `[TEXTBEE:${res.smsBatchId || 'ACCEPTED'}]`
          : res.errorMessage,
        res.outcome === 'SENT' ? 'SENT' : 'FAILED',
        nowIso,
      ]
    );

    const httpStatus =
      res.outcome === 'SENT'
        ? 200
        : res.outcome === 'RETRYABLE_FAILURE'
          ? 503
          : 502;

    return NextResponse.json(
      {
        success: res.outcome === 'SENT',
        provider: 'textbee',
        smsBatchId: res.smsBatchId,
        status: res.providerStatus,
        maskedPhone: maskContactAddress('SMS', normalizedPhone),
        error: res.outcome === 'SENT' ? undefined : res.errorMessage,
      },
      { status: httpStatus }
    );
  } catch (error: any) {
    console.error('[/api/notifications/sms/test POST Error]:', error?.message);
    return NextResponse.json({ success: false, error: 'Admin test SMS failed.' }, { status: 500 });
  }
}
