import { NextRequest, NextResponse } from 'next/server';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { ensureAlertsDb } from '@/lib/notifications/alert-api-helper';
import { sendTestPushToFarmer } from '@/lib/notifications/web-push-service';

export const dynamic = 'force-dynamic';

/**
 * POST /api/notifications/push/test
 * Sends a test Web Push notification strictly to the authenticated user's own active subscription(s).
 */
export async function POST(req: NextRequest) {
  try {
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    await ensureAlertsDb();

    const result = await sendTestPushToFarmer(farmer.id);
    if (!result.ok) {
      return NextResponse.json(
        {
          success: false,
          error: result.error,
          attemptedCount: result.attemptedCount,
          sentCount: result.sentCount,
          deactivatedCount: result.deactivatedCount,
        },
        { status: result.statusCode }
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Test Web Push handed off to browser push service.',
      attemptedCount: result.attemptedCount,
      sentCount: result.sentCount,
      deactivatedCount: result.deactivatedCount,
    });
  } catch (err) {
    console.error('[POST /api/notifications/push/test] error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to dispatch test Web Push notification.' },
      { status: 500 }
    );
  }
}
