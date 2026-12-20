import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

/**
 * POST /api/irrigation/valve
 * Direct pump/valve actuation endpoint for "Irrigate Now" commands.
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
      action = 'OPEN',
      durationMinutes = 60,
      source = 'AI_COPILOT',
      reason = 'Immediate irrigation cycle triggered from AI Copilot',
    } = body;

    if (!fieldId) {
      return NextResponse.json(
        { success: false, error: 'fieldId is required' },
        { status: 400 }
      );
    }

    // Verify field operation permission via RBAC
    const perm = await checkFieldAccess(farmer.id, fieldId, 'OPERATE');
    if (!perm.allowed) {
      return NextResponse.json(
        { success: false, error: perm.error || 'Forbidden: Insufficient permissions to operate valve' },
        { status: 403 }
      );
    }

    const field = await db.get<{
      id: string;
      name: string;
      sensor_id: string;
      area_acres: number;
    }>('SELECT id, name, sensor_id, area_acres FROM fields WHERE id = ?', [fieldId]);

    if (!field) {
      return NextResponse.json(
        { success: false, error: 'Field not found' },
        { status: 404 }
      );
    }

    const pumpState = action === 'CLOSE' ? 'OFF' : 'ON';

    // 1. Update current_reading
    await db.run(
      'UPDATE current_reading SET pump_state = ?, updated_at = CURRENT_TIMESTAMP WHERE sensor_id = ?',
      [pumpState, field.sensor_id]
    );

    let scheduleId: string | null = null;

    if (pumpState === 'ON') {
      scheduleId = `sched-now-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
      // Do NOT fabricate verified water volume from a fixed nominal discharge rate (e.g., 4.5 mm/hr).
      // Actual volume/duration must be recorded via /api/irrigation/executions or /api/irrigation/outcomes.
      const depthMm = 0;
      const volumeLiters = 0;

      await db.run(
        `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, reason, created_at, updated_at)
         VALUES (?, ?, ?, ?, 'ACTIVE', CURRENT_TIMESTAMP, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
        [
          scheduleId,
          farmer.id,
          fieldId,
          source,
          durationMinutes,
          depthMm,
          volumeLiters,
          reason,
        ]
      );

      // Log event
      await db.run(
        `INSERT INTO ingestion_log (timestamp, source, sensor_id, field_id, status, reason_code, reason_detail, raw_payload)
         VALUES (CURRENT_TIMESTAMP, 'COPILOT_ACTUATION', ?, ?, 'ACCEPTED', 'VALVE_OPENED', ?, ?)`,
        [
          field.sensor_id,
          fieldId,
          `Solenoid valve opened for ${durationMinutes}m via ${source}`,
          JSON.stringify({ action: 'OPEN', durationMinutes, scheduleId, depthMm, volumeLiters }),
        ]
      );
    } else {
      // Do NOT mark irrigation as COMPLETED solely from a valve CLOSE command or fabricate volume.
      // Close active unmetered command rows cleanly and annotate any open execution for farmer confirmation.
      await db.run(
        "UPDATE irrigation_schedules SET status = 'CANCELLED', reason = COALESCE(reason || ' | ', '') || 'Valve CLOSE command sent (unmetered command; confirm execution separately)', updated_at = CURRENT_TIMESTAMP WHERE field_id = ? AND status = 'ACTIVE'",
        [fieldId]
      );
      await db.run(
        "UPDATE irrigation_executions SET farmer_notes = COALESCE(farmer_notes || ' | ', '') || 'Valve CLOSE command sent; verify completion status and measured volume.', updated_at = CURRENT_TIMESTAMP WHERE field_id = ? AND execution_status = 'IN_PROGRESS'",
        [fieldId]
      );
    }

    return NextResponse.json({
      success: true,
      action,
      pumpState,
      fieldId,
      fieldName: field.name,
      scheduleId,
      message:
        pumpState === 'ON'
          ? `Irrigation started on ${field.name}. Running for ${durationMinutes} minutes.`
          : `Irrigation halted on ${field.name}. Pump set to idle.`,
    });
  } catch (err: any) {
    console.error('[/api/irrigation/valve POST Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Internal Server Error' },
      { status: 500 }
    );
  }
}
