import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { ingestionQueue } from '@/lib/pipeline/queue';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// GET /api/ingest/events - Live Ingestion Audit Log Event Stream
export async function GET(req: NextRequest) {
  try {
    await ensureDb();

    const { searchParams } = new URL(req.url);
    const limit = Math.min(200, Math.max(1, parseInt(searchParams.get('limit') || '50', 10)));
    const offset = Math.max(0, parseInt(searchParams.get('offset') || '0', 10));
    const status = searchParams.get('status')?.toUpperCase();
    const sensorId = searchParams.get('sensorId')?.toUpperCase();
    const fieldId = searchParams.get('fieldId');

    let query = 'SELECT * FROM ingestion_log WHERE 1=1';
    const params: any[] = [];

    if (status) {
      query += ' AND status = ?';
      params.push(status);
    }
    if (sensorId) {
      query += ' AND sensor_id = ?';
      params.push(sensorId);
    }
    if (fieldId) {
      query += ' AND field_id = ?';
      params.push(fieldId);
    }

    query += ' ORDER BY id DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);

    const logs = await db.all(query, params);
    const queueStats = ingestionQueue.getStats();

    return NextResponse.json({
      success: true,
      data: logs,
      queueStats,
      count: logs.length,
    });
  } catch (error: any) {
    console.error('[API /api/ingest/events GET] Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

