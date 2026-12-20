import { NextRequest, NextResponse } from 'next/server';
import { ingestionQueue } from '@/lib/pipeline/queue';
import { initDatabase } from '@/lib/db/init';
import { authenticateIngestionItem } from '@/lib/pipeline/device-auth';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// POST /api/ingest/batch - Ingest array of authenticated telemetry payloads for backfill
export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const body = await req.json();

    if (!Array.isArray(body)) {
      return NextResponse.json(
        {
          success: false,
          error: 'Expected JSON array of telemetry payloads for batch ingestion',
        },
        { status: 400 }
      );
    }

    if (body.length === 0) {
      return NextResponse.json(
        { success: false, error: 'Empty batch array provided' },
        { status: 400 }
      );
    }

    const headerToken = req.headers.get('x-device-token');
    const authenticatedItems: any[] = [];

    for (let i = 0; i < body.length; i++) {
      const rawItem = body[i];
      if (!rawItem || typeof rawItem !== 'object' || Array.isArray(rawItem)) {
        return NextResponse.json(
          {
            success: false,
            error: `Batch item at index ${i} must be a JSON object.`,
            code: 'SCHEMA_ERROR',
            failedIndex: i,
          },
          { status: 400 }
        );
      }

      const itemWithToken =
        headerToken && !rawItem.deviceToken && !rawItem.device_token
          ? { ...rawItem, deviceToken: headerToken }
          : rawItem;

      const deviceAuth = await authenticateIngestionItem(itemWithToken, headerToken);
      if (!deviceAuth.authenticated) {
        return NextResponse.json(
          {
            success: false,
            error: `Batch authentication failed at index ${i}: ${deviceAuth.detail}`,
            code: deviceAuth.reasonCode,
            failedIndex: i,
          },
          { status: deviceAuth.statusCode }
        );
      }

      authenticatedItems.push(itemWithToken);
    }

    const receipts = [];
    for (const item of authenticatedItems) {
      const receipt = ingestionQueue.enqueue(item, 'batch', 'LIVE_INGEST');
      receipts.push(receipt);
    }

    return NextResponse.json(
      {
        success: true,
        message: `Accepted ${authenticatedItems.length} packets for batch ingestion`,
        count: authenticatedItems.length,
        receipts: receipts.slice(0, 5), // Return first 5 receipts as sample
      },
      { status: 202 }
    );
  } catch (error: any) {
    console.error('[API /api/ingest/batch POST] Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
