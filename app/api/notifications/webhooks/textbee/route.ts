import { NextRequest, NextResponse } from 'next/server';
import { initDatabase } from '@/lib/db/init';
import { handleTextBeeWebhookRequest } from '@/lib/notifications/textbee-webhook';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const rawBody = await req.text();
    const signatureHeader = req.headers.get('x-textbee-signature');
    const result = await handleTextBeeWebhookRequest({
      rawBody,
      signatureHeader,
    });
    return NextResponse.json(result.body, { status: result.statusCode });
  } catch (err: any) {
    console.error('[/api/notifications/webhooks/textbee POST Error]:', err?.message);
    return NextResponse.json(
      { success: false, error: 'Failed to process TextBee webhook.' },
      { status: 500 }
    );
  }
}
