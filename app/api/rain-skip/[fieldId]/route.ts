import { NextRequest, NextResponse } from 'next/server';
import { evaluateRainSkip } from '@/lib/weather/rain-skip';
import { initDatabase } from '@/lib/db/init';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// GET /api/rain-skip/:fieldId - Rain-Skip Compensation Recommendation
export async function GET(req: NextRequest, { params }: { params: { fieldId: string } }) {
  try {
    await ensureDb();
    const { fieldId } = params;

    const evaluation = await evaluateRainSkip(fieldId);
    return NextResponse.json({ success: true, data: evaluation });
  } catch (error: any) {
    console.error(`[API /api/rain-skip/${params.fieldId} GET] Error:`, error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

