import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { ensureAlertsDb } from '@/lib/notifications/alert-api-helper';
import { validatePushEndpointWithDns } from '@/lib/notifications/push-endpoint-security';
import { validatePushSubscriptionInput } from '@/lib/notifications/validation';

export const dynamic = 'force-dynamic';

function sanitizePushSubscriptionRow(row: any) {
  let endpointHost = '';
  try {
    endpointHost = new URL(String(row.endpoint)).hostname;
  } catch {
    endpointHost = '';
  }
  return {
    id: String(row.id),
    endpoint: String(row.endpoint),
    endpointHost,
    expirationTime: row.expiration_time ? String(row.expiration_time) : null,
    active: Boolean(row.active),
    lastSuccessAt: row.last_success_at ? String(row.last_success_at) : null,
    lastFailureAt: row.last_failure_at ? String(row.last_failure_at) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

/**
 * GET /api/notifications/push/subscriptions
 * Lists sanitized push subscriptions belonging strictly to the authenticated farmer.
 * Never returns `p256dh_key` or `auth_key`.
 */
export async function GET(req: NextRequest) {
  try {
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    await ensureAlertsDb();
    const rows = await db.all<any>(
      `SELECT id, endpoint, expiration_time, active, last_success_at, last_failure_at, created_at, updated_at
       FROM push_subscriptions
       WHERE farmer_id = ? OR (principal_type = 'FARMER' AND principal_id = ?)
       ORDER BY updated_at DESC`,
      [farmer.id, farmer.id]
    );

    return NextResponse.json({
      success: true,
      subscriptions: rows.map(sanitizePushSubscriptionRow),
    });
  } catch (err) {
    console.error('[GET /api/notifications/push/subscriptions] error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to load Web Push subscriptions' },
      { status: 500 }
    );
  }
}

/**
 * POST /api/notifications/push/subscriptions
 * Registers or refreshes an authenticated farmer's browser push subscription.
 * Ownership is always derived from the authenticated session, ignoring client farmerId/role fields.
 */
export async function POST(req: NextRequest) {
  try {
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    await ensureAlertsDb();

    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON payload' }, { status: 400 });
    }

    const validation = validatePushSubscriptionInput(body);
    if (!validation.valid || !validation.normalized) {
      return NextResponse.json(
        { success: false, error: validation.errors[0], errors: validation.errors },
        { status: 400 }
      );
    }

    const sub = validation.normalized;
    const dnsCheck = await validatePushEndpointWithDns(sub.endpoint);
    if (!dnsCheck.valid) {
      return NextResponse.json(
        {
          success: false,
          error: dnsCheck.error || 'Push endpoint failed destination security validation.',
          code: dnsCheck.errorCode || 'SSRF_BLOCKED',
        },
        { status: 400 }
      );
    }

    const nowIso = new Date().toISOString();
    const existing = await db.get<any>(
      `SELECT id, principal_type, principal_id, farmer_id
       FROM push_subscriptions
       WHERE endpoint = ?
       LIMIT 1`,
      [sub.endpoint]
    );

    if (existing) {
      const ownedByRequester =
        existing.farmer_id === farmer.id &&
        existing.principal_type === 'FARMER' &&
        existing.principal_id === farmer.id;

      if (!ownedByRequester) {
        return NextResponse.json(
          {
            success: false,
            error: 'This browser push endpoint is already registered to another account.',
          },
          { status: 409 }
        );
      }

      await db.run(
        `UPDATE push_subscriptions
         SET p256dh_key = ?,
             auth_key = ?,
             expiration_time = ?,
             active = ?,
             updated_at = ?
         WHERE id = ?`,
        [sub.p256dhKey, sub.authKey, sub.expirationTime, db.toBool(true), nowIso, existing.id]
      );

      const updated = await db.get<any>(
        `SELECT id, endpoint, expiration_time, active, last_success_at, last_failure_at, created_at, updated_at
         FROM push_subscriptions
         WHERE id = ?`,
        [existing.id]
      );

      return NextResponse.json({
        success: true,
        replaced: true,
        subscription: sanitizePushSubscriptionRow(updated),
      });
    }

    const newId = `PSB-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
    await db.run(
      `INSERT INTO push_subscriptions (
        id, principal_type, principal_id, farmer_id, membership_id,
        endpoint, p256dh_key, auth_key, expiration_time, active,
        created_at, updated_at
      ) VALUES (?, 'FARMER', ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`,
      [
        newId,
        farmer.id,
        farmer.id,
        sub.endpoint,
        sub.p256dhKey,
        sub.authKey,
        sub.expirationTime,
        db.toBool(true),
        nowIso,
        nowIso,
      ]
    );

    const created = await db.get<any>(
      `SELECT id, endpoint, expiration_time, active, last_success_at, last_failure_at, created_at, updated_at
       FROM push_subscriptions
       WHERE id = ?`,
      [newId]
    );

    return NextResponse.json(
      {
        success: true,
        replaced: false,
        subscription: sanitizePushSubscriptionRow(created),
      },
      { status: 201 }
    );
  } catch (err) {
    console.error('[POST /api/notifications/push/subscriptions] error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to save Web Push subscription' },
      { status: 500 }
    );
  }
}

/**
 * DELETE /api/notifications/push/subscriptions
 * Deletes a subscription identified by `id` or `endpoint`, strictly enforcing owner authentication.
 */
export async function DELETE(req: NextRequest) {
  try {
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    await ensureAlertsDb();

    const searchParams = req.nextUrl.searchParams;
    let idParam = searchParams.get('id')?.trim() || '';
    let endpointParam = searchParams.get('endpoint')?.trim() || '';

    if (!idParam && !endpointParam) {
      try {
        const body = (await req.json()) as { id?: unknown; endpoint?: unknown };
        if (typeof body?.id === 'string') idParam = body.id.trim();
        if (typeof body?.endpoint === 'string') endpointParam = body.endpoint.trim();
      } catch {
        // Optional JSON body absent
      }
    }

    if (!idParam && !endpointParam) {
      return NextResponse.json(
        { success: false, error: 'Specify a subscription id or endpoint to remove.' },
        { status: 400 }
      );
    }

    const row = idParam
      ? await db.get<any>(
          `SELECT id, principal_type, principal_id, farmer_id
           FROM push_subscriptions
           WHERE id = ?
           LIMIT 1`,
          [idParam]
        )
      : await db.get<any>(
          `SELECT id, principal_type, principal_id, farmer_id
           FROM push_subscriptions
           WHERE endpoint = ?
           LIMIT 1`,
          [endpointParam]
        );

    if (!row) {
      return NextResponse.json(
        { success: false, error: 'Push subscription not found' },
        { status: 404 }
      );
    }

    const ownedByRequester =
      row.farmer_id === farmer.id ||
      (row.principal_type === 'FARMER' && row.principal_id === farmer.id);

    if (!ownedByRequester) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: Cannot delete another user subscription.' },
        { status: 403 }
      );
    }

    await db.run(
      `DELETE FROM push_subscriptions
       WHERE id = ? AND (farmer_id = ? OR (principal_type = 'FARMER' AND principal_id = ?))`,
      [row.id, farmer.id, farmer.id]
    );

    return NextResponse.json({
      success: true,
      deletedId: String(row.id),
    });
  } catch (err) {
    console.error('[DELETE /api/notifications/push/subscriptions] error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to delete Web Push subscription' },
      { status: 500 }
    );
  }
}
