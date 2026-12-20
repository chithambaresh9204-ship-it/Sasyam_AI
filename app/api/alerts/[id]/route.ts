import { NextRequest, NextResponse } from 'next/server';
import {
  authorizeAlertAccess,
  serializeAlertWithContext,
} from '@/lib/notifications/alert-api-helper';

export const dynamic = 'force-dynamic';

type RouteContext = { params: { id: string } };

/**
 * GET /api/alerts/[id]
 * Returns alert details for an authorized VIEW/MANAGER/OWNER farmer.
 */
export async function GET(req: NextRequest, { params }: RouteContext) {
  try {
    const auth = await authorizeAlertAccess(req, params.id, 'VIEW');
    if (!auth.ok) return auth.response;

    return NextResponse.json({
      success: true,
      alert: serializeAlertWithContext(auth.row, auth.role, auth.row.field_name),
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    console.error('[API /api/alerts/[id] GET Error]:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
