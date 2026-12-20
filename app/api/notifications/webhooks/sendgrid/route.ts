import { NextRequest, NextResponse } from 'next/server';
import { ensureAlertsDb } from '@/lib/notifications/alert-api-helper';
import { handleSendGridWebhookRequest } from '@/lib/notifications/webhook-handlers';

export const dynamic = 'force-dynamic';

/**
 * POST /api/notifications/webhooks/sendgrid
 * Receives cryptographically signed SendGrid Event Webhook batches.
 * Verifies the ECDSA P-256 signature against the exact raw request bytes.
 */
export async function POST(req: NextRequest) {
  try {
    await ensureAlertsDb();

    const rawBody = await req.text();
    const signature = req.headers.get('x-twilio-email-event-webhook-signature');
    const timestamp = req.headers.get('x-twilio-email-event-webhook-timestamp');

    const result = await handleSendGridWebhookRequest({
      rawBody,
      signature,
      timestamp,
    });

    return NextResponse.json(result.body, { status: result.statusCode });
  } catch (err) {
    console.error('[POST /api/notifications/webhooks/sendgrid] error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to process SendGrid Event Webhook.' },
      { status: 500 }
    );
  }
}
