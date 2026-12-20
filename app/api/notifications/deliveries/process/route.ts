import { NextRequest, NextResponse } from 'next/server';
import { verifyCronSecretConstantTime } from '@/lib/auth/cron';
import { ensureAlertsDb } from '@/lib/notifications/alert-api-helper';
import {
  processQueuedDeliveries,
  reconcilePendingTextBeeDeliveries,
} from '@/lib/notifications/delivery-worker';
import type { NotificationChannel } from '@/lib/db/types';

export const dynamic = 'force-dynamic';

/**
 * POST /api/notifications/deliveries/process
 * Unified background delivery worker endpoint for `PUSH`, `SMS`, and `EMAIL` channels.
 * Fails closed when `CRON_SECRET` is unset, missing, or invalid.
 */
export async function POST(req: NextRequest) {
  try {
    const configuredSecret = process.env.CRON_SECRET?.trim();
    const providedSecret = req.headers.get('x-cron-secret')?.trim();

    if (!verifyCronSecretConstantTime(configuredSecret, providedSecret)) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Invalid or unconfigured cron secret' },
        { status: 401 }
      );
    }

    await ensureAlertsDb();

    let body: { alertId?: unknown; limit?: unknown; channel?: unknown } = {};
    try {
      body = (await req.json()) as { alertId?: unknown; limit?: unknown; channel?: unknown };
    } catch {
      body = {};
    }

    const alertId =
      typeof body?.alertId === 'string' && body.alertId.trim() ? body.alertId.trim() : undefined;
    const limit =
      typeof body?.limit === 'number' && Number.isFinite(body.limit) ? body.limit : undefined;
    const rawChannel = typeof body?.channel === 'string' ? body.channel.trim().toUpperCase() : '';
    const channel: NotificationChannel | undefined =
      rawChannel === 'PUSH' || rawChannel === 'SMS' || rawChannel === 'EMAIL'
        ? (rawChannel as NotificationChannel)
        : undefined;

    const summary = await processQueuedDeliveries({ alertId, limit, channel });
    let textbeeReconciliation = null;
    if (!channel || channel === 'SMS') {
      try {
        textbeeReconciliation = await reconcilePendingTextBeeDeliveries({
          limit: 10,
          timeoutMs: 5000,
        });
      } catch (reconcileErr) {
        console.warn('[POST /api/notifications/deliveries/process] TextBee reconcile warning:', reconcileErr);
      }
    }

    const anyChannelConfigured =
      summary.channelsConfigured.push ||
      summary.channelsConfigured.sms ||
      summary.channelsConfigured.email;

    if (!anyChannelConfigured) {
      return NextResponse.json(
        {
          success: false,
          error: 'No notification delivery channels are configured on this server.',
          summary,
          textbeeReconciliation,
        },
        { status: 503 }
      );
    }

    return NextResponse.json({
      success: true,
      summary,
      textbeeReconciliation,
    });
  } catch (err) {
    console.error('[POST /api/notifications/deliveries/process] error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to process notification delivery queue' },
      { status: 500 }
    );
  }
}
