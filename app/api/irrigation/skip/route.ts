import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

/**
 * POST /api/irrigation/skip
 * Records rain-skip compensation audit entry (source: AI_COPILOT, status: SKIPPED_RAIN).
 */
export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401 }
      );
    }

    const body = await req.json();
    const {
      fieldId,
      rainForecastMm = 12.0,
      rainProbPct = 75,
      source = 'AI_COPILOT',
      reason,
    } = body;

    if (!fieldId) {
      return NextResponse.json(
        { success: false, error: 'fieldId is required' },
        { status: 400 }
      );
    }

    const field = await db.get<{
      id: string;
      name: string;
      area_acres: number;
    }>('SELECT id, name, area_acres FROM fields WHERE id = ? AND farmer_id = ?', [
      fieldId,
      farmer.id,
    ]);

    if (!field) {
      return NextResponse.json(
        { success: false, error: 'Field not found or access denied' },
        { status: 403 }
      );
    }

    const scheduleId = `sched-skip-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const estimatedSavedLiters = Math.round(Number(rainForecastMm) * field.area_acres * 4046.86);
    const skipReason =
      reason ||
      `Rain-skip compensation: Forecast projects ${rainForecastMm}mm (${rainProbPct}% probability) in 48h. Irrigation withheld to prevent waterlogging; ~${estimatedSavedLiters.toLocaleString()} L groundwater preserved.`;

    await db.run(
      `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'SKIPPED_RAIN', CURRENT_TIMESTAMP, 0, 0.0, 0, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [scheduleId, farmer.id, fieldId, source, skipReason]
    );

    return NextResponse.json({
      success: true,
      message: 'Irrigation skipped due to expected rainfall',
      schedule: {
        id: scheduleId,
        fieldId,
        fieldName: field.name,
        source,
        status: 'SKIPPED_RAIN',
        rainForecastMm,
        rainProbPct,
        savedLiters: estimatedSavedLiters,
        reason: skipReason,
      },
    });
  } catch (err: any) {
    console.error('[/api/irrigation/skip POST Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Internal Server Error' },
      { status: 500 }
    );
  }
}
