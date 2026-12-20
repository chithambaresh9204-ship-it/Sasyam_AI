import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// GET /api/ingest/dead-letter - Dead Letter Queue Inspection
export async function GET(req: NextRequest) {
  try {
    await ensureDb();
    const { searchParams } = new URL(req.url);
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '50', 10)));

    const deadLetters = await db.all(
      'SELECT * FROM dead_letter_queue ORDER BY id DESC LIMIT ?',
      [limit]
    );

    return NextResponse.json({
      success: true,
      data: deadLetters,
      count: deadLetters.length,
    });
  } catch (error: any) {
    console.error('[API /api/ingest/dead-letter GET] Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

