import { NextRequest, NextResponse } from 'next/server';
import { ensureAlertsDb } from '@/lib/notifications/alert-api-helper';
import { handleTwilioWebhookRequest } from '@/lib/notifications/webhook-handlers';

export const dynamic = 'force-dynamic';

/**
 * POST /api/notifications/webhooks/twilio
 * Receives verified Twilio StatusCallback and inbound SMS (STOP / START) webhooks.
 */
export async function POST(req: NextRequest) {
  try {
    await ensureAlertsDb();

    const contentType = req.headers.get('content-type') || '';
    if (!contentType.toLowerCase().includes('application/x-www-form-urlencoded')) {
      return NextResponse.json(
        { success: false, error: 'Expected application/x-www-form-urlencoded Twilio webhook body.' },
        { status: 400 }
      );
    }

    const rawBody = await req.text();
    const search = new URLSearchParams(rawBody);
    const formParams: Record<string, string> = {};
    search.forEach((value, key) => {
      formParams[key] = value;
    });

    const queryParams: Record<string, string> = {};
    req.nextUrl.searchParams.forEach((value, key) => {
      queryParams[key] = value;
    });

    const result = await handleTwilioWebhookRequest({
      formParams,
      rawQuery: req.nextUrl.search || '',
      queryParams,
      providedSignature: req.headers.get('x-twilio-signature'),
    });

    return NextResponse.json(result.body, { status: result.statusCode });
  } catch (err) {
    console.error('[POST /api/notifications/webhooks/twilio] error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to process Twilio webhook.' },
      { status: 500 }
    );
  }
}
