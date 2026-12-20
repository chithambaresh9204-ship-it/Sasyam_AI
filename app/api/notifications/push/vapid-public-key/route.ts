import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { getVapidStatus } from '@/lib/notifications/web-push-service';

export const dynamic = 'force-dynamic';

/**
 * GET /api/notifications/push/vapid-public-key
 * Returns the public VAPID status/key for authenticated browser subscription setup.
 * Never exposes VAPID_PRIVATE_KEY.
 */
export async function GET(req: NextRequest) {
  const farmer = await getAuthenticatedFarmer(req);
  if (!farmer) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const status = getVapidStatus();
  return NextResponse.json({
    success: true,
    configured: status.configured,
    publicKey: status.publicKey,
    subjectConfigured: status.subjectConfigured,
    ...(status.reason ? { reason: status.reason } : {}),
  });
}
