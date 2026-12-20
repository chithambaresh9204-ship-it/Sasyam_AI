import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';
import { evaluateScheduleDelayAlerts } from '@/lib/notifications/alert-engine';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

/**
 * POST /api/irrigation/schedule
 * Specific time irrigation scheduling endpoint.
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
      scheduledTime,
      durationMinutes = 60,
      waterDepthMm,
      source = 'AI_COPILOT',
      reason,
    } = body;

    if (!fieldId || !scheduledTime) {
      return NextResponse.json(
        { success: false, error: 'fieldId and scheduledTime are required' },
        { status: 400 }
      );
    }

    const targetDate = new Date(scheduledTime);
    if (isNaN(targetDate.getTime())) {
      return NextResponse.json(
        { success: false, error: 'Invalid scheduledTime format' },
        { status: 400 }
      );
    }

    // Verify field scheduling permission via RBAC
    const perm = await checkFieldAccess(farmer.id, fieldId, 'OPERATE');
    if (!perm.allowed) {
      return NextResponse.json(
        { success: false, error: perm.error || 'Forbidden: Insufficient permissions to schedule irrigation' },
        { status: 403 }
      );
    }

    const field = await db.get<{
      id: string;
      name: string;
      area_acres: number;
      flow_rate_liters_per_min: number | null;
      flow_rate_origin: string | null;
    }>(
      'SELECT id, name, area_acres, flow_rate_liters_per_min, flow_rate_origin FROM fields WHERE id = ?',
      [fieldId]
    );

    if (!field) {
      return NextResponse.json(
        { success: false, error: 'Field not found' },
        { status: 404 }
      );
    }

    if (
      field.flow_rate_origin !== 'MEASURED' ||
      !field.flow_rate_liters_per_min ||
      field.flow_rate_liters_per_min <= 0
    ) {
      return NextResponse.json(
        { success: false, error: 'A measured field flow rate is required to calculate a safe irrigation duration.' },
        { status: 422 }
      );
    }

    const requestedDuration = Number(durationMinutes);
    if (!Number.isFinite(requestedDuration) || requestedDuration <= 0 || requestedDuration > 1440) {
      return NextResponse.json(
        { success: false, error: 'durationMinutes must be between 1 and 1440.' },
        { status: 400 }
      );
    }
    const requestedDepth = waterDepthMm === undefined || waterDepthMm === null || waterDepthMm === ''
      ? null
      : Number(waterDepthMm);
    if (requestedDepth !== null && (!Number.isFinite(requestedDepth) || requestedDepth <= 0)) {
      return NextResponse.json(
        { success: false, error: 'waterDepthMm must be a positive finite value.' },
        { status: 400 }
      );
    }

    const volumeFromDuration = requestedDuration * field.flow_rate_liters_per_min;
    const depthMm = requestedDepth === null
      ? Number((volumeFromDuration / (field.area_acres * 4046.86)).toFixed(2))
      : requestedDepth;
    const volumeLiters = Math.round(depthMm * field.area_acres * 4046.86);
    const calculatedDurationMinutes = requestedDepth === null
      ? requestedDuration
      : Math.ceil(volumeLiters / field.flow_rate_liters_per_min);

    const scheduleId = `sched-custom-${Date.now()}-${crypto.randomBytes(3).toString('hex')}`;
    const scheduleReason =
      reason ||
      `Scheduled for ${targetDate.toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })} via ${source}`;

    await db.run(
      `INSERT INTO irrigation_schedules (id, farmer_id, field_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters, reason, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'SCHEDULED', ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [
        scheduleId,
        farmer.id,
        fieldId,
        source,
        targetDate.toISOString(),
        calculatedDurationMinutes,
        depthMm,
        volumeLiters,
        scheduleReason,
      ]
    );

    try {
      await evaluateScheduleDelayAlerts({ fieldId, scheduleId });
    } catch (alertErr) {
      console.error('[AlertEngine] Non-fatal schedule delay evaluation error:', alertErr);
    }

    return NextResponse.json({
      success: true,
      message: `Irrigation scheduled for ${targetDate.toLocaleString()}`,
      schedule: {
        id: scheduleId,
        fieldId,
        fieldName: field.name,
        source,
        status: 'SCHEDULED',
        scheduledTime: targetDate.toISOString(),
        scheduledTimeFormatted: targetDate.toLocaleString([], {
          dateStyle: 'medium',
          timeStyle: 'short',
        }),
        durationMinutes: calculatedDurationMinutes,
        waterDepthMm: depthMm,
        waterVolumeLiters: volumeLiters,
        reason: scheduleReason,
      },
    });
  } catch (err: any) {
    console.error('[/api/irrigation/schedule POST Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Internal Server Error' },
      { status: 500 }
    );
  }
}
