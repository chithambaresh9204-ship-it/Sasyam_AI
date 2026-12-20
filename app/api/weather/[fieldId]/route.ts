import { NextRequest, NextResponse } from 'next/server';
import { weatherClient } from '@/lib/weather/client';
import { initDatabase } from '@/lib/db/init';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// GET /api/weather/:fieldId - Get normalized weather forecast with failover & caching
export async function GET(req: NextRequest, { params }: { params: { fieldId: string } }) {
  try {
    await ensureDb();
    const { fieldId } = params;
    const { searchParams } = new URL(req.url);
    const refresh = searchParams.get('refresh') === 'true';

    const weather = await weatherClient.getForecastForField(fieldId, refresh);
    return NextResponse.json({ success: true, data: weather });
  } catch (error: any) {
    console.error(`[API /api/weather/${params.fieldId} GET] Error:`, error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

// POST /api/weather/:fieldId - Force fresh forecast pull
export async function POST(req: NextRequest, { params }: { params: { fieldId: string } }) {
  try {
    await ensureDb();
    const { fieldId } = params;

    const weather = await weatherClient.getForecastForField(fieldId, true);
    return NextResponse.json({
      success: true,
      message: 'Weather forecast refreshed from provider',
      data: weather,
    });
  } catch (error: any) {
    console.error(`[API /api/weather/${params.fieldId} POST] Error:`, error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

