import { NextRequest, NextResponse } from 'next/server';
import { resolveAlert } from '@/lib/notifications/alert-engine';
import {
  authorizeAlertAccess,
  formatAlertResponse,
} from '@/lib/notifications/alert-api-helper';

export const dynamic = 'force-dynamic';

type RouteContext = { params: { id: string } };

/**
 * POST /api/alerts/[id]/resolve
 * Requires OPERATE permission (OWNER or MANAGER).
 */
export async function POST(req: NextRequest, { params }: RouteContext) {
  try {
    const auth = await authorizeAlertAccess(req, params.id, 'OPERATE');
    if (!auth.ok) return auth.response;

    let body: { note?: unknown; resolutionNote?: unknown } = {};
    try {
      body = await req.json();
    } catch {
      body = {};
    }
    const rawNote = body.resolutionNote ?? body.note;
    if (rawNote !== undefined && rawNote !== null && typeof rawNote !== 'string') {
      return NextResponse.json(
        { success: false, error: 'resolutionNote must be a string.' },
        { status: 400 }
      );
    }

    const result = await resolveAlert(
      params.id,
      auth.farmer.id,
      typeof rawNote === 'string' ? rawNote : undefined
    );
    if (!result.ok || !result.alert) {
      return NextResponse.json(
        { success: false, error: result.error || 'Failed to resolve alert' },
        { status: result.statusCode }
      );
    }

    return NextResponse.json({
      success: true,
      alreadyInState: Boolean(result.alreadyInState),
      alert: formatAlertResponse(result.alert, auth.role, auth.row.field_name),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    console.error('[API /api/alerts/[id]/resolve POST Error]:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
