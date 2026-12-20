import { NextRequest, NextResponse } from 'next/server';
import { ensureAlertsDb } from '@/lib/notifications/alert-api-helper';
import { verifySignedUnsubscribeToken } from '@/lib/notifications/sendgrid-email-service';
import { processSignedUnsubscribeToken } from '@/lib/notifications/webhook-handlers';

export const dynamic = 'force-dynamic';

/**
 * GET /api/notifications/unsubscribe?token=...
 * Renders a confirmation page requiring explicit POST submission so link scanners/prefetchers
 * cannot trigger opt-out silently via bare GET.
 */
export async function GET(req: NextRequest) {
  const token = req.nextUrl.searchParams.get('token')?.trim() || '';
  const check = verifySignedUnsubscribeToken(token);
  if (!check.valid) {
    return new NextResponse(
      '<!DOCTYPE html><html lang="en"><body><h2>Invalid or Expired Link</h2><p>This unsubscribe link is invalid or expired. Manage notification settings inside Sasyam AI.</p></body></html>',
      { status: 401, headers: { 'Content-Type': 'text/html; charset=utf-8' } }
    );
  }

  const escapedToken = token
    .replace(/&/g, '&amp;')
    .replace(/"/g, '&quot;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const html = [
    '<!DOCTYPE html><html lang="en"><body style="font-family:Arial,sans-serif;max-width:480px;margin:40px auto;padding:20px;">',
    '<h2>Unsubscribe from Sasyam AI Alert Emails</h2>',
    '<p>Click below to confirm opting out your account from irrigation alert emails.</p>',
    '<form method="POST" action="/api/notifications/unsubscribe">',
    `<input type="hidden" name="token" value="${escapedToken}" />`,
    '<button type="submit" style="padding:10px 18px;border-radius:999px;background:#1d281f;color:#fff;border:none;cursor:pointer;">Confirm Email Unsubscribe</button>',
    '</form></body></html>',
  ].join('');

  return new NextResponse(html, {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8' },
  });
}

/**
 * POST /api/notifications/unsubscribe
 * Executes verified single-use HMAC-signed email opt-out (JSON or form POST / RFC 8058).
 */
export async function POST(req: NextRequest) {
  try {
    await ensureAlertsDb();

    let token = req.nextUrl.searchParams.get('token')?.trim() || '';
    const contentType = (req.headers.get('content-type') || '').toLowerCase();

    if (!token) {
      if (contentType.includes('application/json')) {
        const body = (await req.json().catch(() => ({}))) as { token?: unknown };
        if (typeof body?.token === 'string') token = body.token.trim();
      } else if (contentType.includes('application/x-www-form-urlencoded')) {
        const raw = await req.text();
        const params = new URLSearchParams(raw);
        token = (params.get('token') || '').trim();
      }
    }

    const result = await processSignedUnsubscribeToken(token);
    return NextResponse.json(result.body, { status: result.statusCode });
  } catch (err) {
    console.error('[POST /api/notifications/unsubscribe] error:', err);
    return NextResponse.json(
      { success: false, error: 'Failed to process unsubscribe request.' },
      { status: 500 }
    );
  }
}
