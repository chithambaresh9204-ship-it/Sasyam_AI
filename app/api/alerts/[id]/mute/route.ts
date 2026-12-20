import { NextRequest, NextResponse } from 'next/server';
import { muteAlert } from '@/lib/notifications/alert-engine';
import {
  authorizeAlertAccess,
  formatAlertResponse,
} from '@/lib/notifications/alert-api-helper';

export const dynamic = 'force-dynamic';

type RouteContext = { params: { id: string } };

/**
 * POST /api/alerts/[id]/mute
 * Mutes an open alert until a configurable future expiration (muteMinutes or mutedUntil).
 * Requires OPERATE permission (OWNER or MANAGER).
 */
export async function POST(req: NextRequest, { params }: RouteContext) {
  try {
    const auth = await authorizeAlertAccess(req, params.id, 'OPERATE');
    if (!auth.ok) return auth.response;

    let body: { muteMinutes?: unknown; mutedUntil?: unknown } = {};
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON request body.' },
        { status: 400 }
      );
    }

    const result = await muteAlert(params.id, auth.farmer.id, {
      muteMinutes: body.muteMinutes,
      mutedUntil: body.mutedUntil,
    });
    if (!result.ok || !result.alert) {
      return NextResponse.json(
        { success: false, error: result.error || 'Failed to mute alert' },
        { status: result.statusCode }
      );
    }

    return NextResponse.json({
      success: true,
      alert: formatAlertResponse(result.alert, auth.role, auth.row.field_name),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    console.error('[API /api/alerts/[id]/mute POST Error]:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
