import { NextRequest, NextResponse } from 'next/server';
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

type RouteContext = { params: { id: string } };

export async function PATCH(req: NextRequest, { params }: RouteContext) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Valid session required' }, { status: 401 });
    }

    const schedule = await db.get<{
      id: string;
      field_id: string;
      farmer_id: string;
      source: string;
      status: string;
      scheduled_time: string | null;
      duration_minutes: number | null;
      water_depth_mm: number;
      water_volume_liters: number;
      reason: string | null;
      data_origin: string | null;
      prediction_id: string | null;
      configuration_required: boolean;
      cycle_group_id: string | null;
      cycle_index: number | null;
      total_cycles: number | null;
      soak_interval_minutes: number | null;
      irrigation_method: string | null;
      explanation_json: string | null;
    }>(
      `SELECT id, field_id, farmer_id, source, status, scheduled_time, duration_minutes, water_depth_mm, water_volume_liters,
              reason, data_origin, prediction_id, configuration_required, cycle_group_id, cycle_index, total_cycles,
              soak_interval_minutes, irrigation_method, explanation_json
       FROM irrigation_schedules WHERE id = ?`,
      [params.id]
    );
    if (!schedule) {
      return NextResponse.json({ success: false, error: 'Schedule not found.' }, { status: 404 });
    }
    if (!['RECOMMENDED', 'SCHEDULED'].includes(schedule.status.toUpperCase())) {
      return NextResponse.json(
        { success: false, error: 'Active or completed schedules cannot be modified here.' },
        { status: 409 }
      );
    }

    const permission = await checkFieldAccess(farmer.id, schedule.field_id, 'OPERATE');
    if (!permission.allowed) {
      return NextResponse.json(
        { success: false, error: permission.error || 'Forbidden: Insufficient permissions to modify this schedule' },
        { status: 403 }
      );
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch (error) {
      console.error('[Irrigation Schedule PATCH] Invalid JSON:', error);
      return NextResponse.json({ success: false, error: 'Invalid request body.' }, { status: 400 });
    }

    const requestedStatus = body.status === undefined ? undefined : String(body.status).toUpperCase();
    if (requestedStatus && !['SCHEDULED', 'CANCELLED'].includes(requestedStatus)) {
      return NextResponse.json(
        { success: false, error: 'status may only be set to SCHEDULED or CANCELLED.' },
        { status: 400 }
      );
    }
    if (
      requestedStatus === 'SCHEDULED' &&
      ['AI_OPTIMIZER', 'AI_ON_DEMAND'].includes(schedule.source) &&
      (
        schedule.configuration_required ||
        !['LIVE_INGEST', 'SIMULATED'].includes(String(schedule.data_origin || '').toUpperCase()) ||
        !schedule.prediction_id
      )
    ) {
      return NextResponse.json(
        { success: false, error: 'Demo or unverified sensor recommendations cannot be confirmed as operational schedules.' },
        { status: 422 }
      );
    }

    if (requestedStatus === 'CANCELLED') {
      const linkedExecution = await db.get<{ id: string; execution_status: string }>(
        `SELECT id, execution_status
         FROM irrigation_executions
         WHERE schedule_id = ? AND execution_status <> 'CANCELLED'
         ORDER BY created_at DESC LIMIT 1`,
        [params.id]
      );
      if (linkedExecution) {
        return NextResponse.json(
          {
            success: false,
            error: `Cannot cancel schedule '${params.id}' while linked execution '${linkedExecution.id}' is '${linkedExecution.execution_status}'. Execution history is preserved.`,
          },
          { status: 409 }
        );
      }

      await db.run(
        `UPDATE irrigation_schedules
         SET status = 'CANCELLED', reason = ?, updated_at = CURRENT_TIMESTAMP
         WHERE id = ? AND farmer_id = ? AND status IN ('RECOMMENDED', 'SCHEDULED')`,
        [`${schedule.reason || 'Irrigation schedule'} Cancelled by farmer.`, params.id, schedule.farmer_id]
      );
      return NextResponse.json({ success: true, id: params.id, status: 'CANCELLED' });
    }

    if (
      schedule.configuration_required ||
      schedule.scheduled_time === null ||
      schedule.duration_minutes === null
    ) {
      return NextResponse.json(
        { success: false, error: 'A measured field flow rate and a regenerated recommendation are required before scheduling.' },
        { status: 422 }
      );
    }

    const requestedTime = body.scheduledTime === undefined ? schedule.scheduled_time : String(body.scheduledTime);
    const targetDate = new Date(requestedTime);
    if (!Number.isFinite(targetDate.getTime()) || targetDate.getTime() <= Date.now()) {
      return NextResponse.json(
        { success: false, error: 'scheduledTime must be a valid future date and time.' },
        { status: 400 }
      );
    }

    const field = await db.get<{
      area_acres: number;
      flow_rate_liters_per_min: number | null;
      flow_rate_origin: string | null;
    }>(
      'SELECT area_acres, flow_rate_liters_per_min, flow_rate_origin FROM fields WHERE id = ? AND farmer_id = ?',
      [schedule.field_id, schedule.farmer_id]
    );
    if (!field) {
      return NextResponse.json({ success: false, error: 'Field not found.' }, { status: 404 });
    }

    const durationWasUpdated = body.durationMinutes !== undefined;
    const depthWasUpdated = body.waterDepthMm !== undefined;
    let durationMinutes = schedule.duration_minutes;
    let depthMm = schedule.water_depth_mm;

    if (durationWasUpdated) {
      durationMinutes = Number(body.durationMinutes);
      if (!Number.isFinite(durationMinutes) || durationMinutes <= 0 || durationMinutes > 1440) {
        return NextResponse.json(
          { success: false, error: 'durationMinutes must be between 1 and 1440.' },
          { status: 400 }
        );
      }
    }
    if (depthWasUpdated) {
      depthMm = Number(body.waterDepthMm);
      if (!Number.isFinite(depthMm) || depthMm <= 0) {
        return NextResponse.json({ success: false, error: 'waterDepthMm must be positive.' }, { status: 400 });
      }
    }

    if (durationWasUpdated || depthWasUpdated) {
      if (
        field.flow_rate_origin !== 'MEASURED' ||
        !field.flow_rate_liters_per_min ||
        field.flow_rate_liters_per_min <= 0
      ) {
        return NextResponse.json(
          { success: false, error: 'A measured field flow rate is required to recalculate irrigation quantities.' },
          { status: 422 }
        );
      }
      if (depthWasUpdated && !durationWasUpdated) {
        const volume = depthMm * Number(field.area_acres) * 4046.86;
        durationMinutes = Math.ceil(volume / field.flow_rate_liters_per_min);
      } else {
        const volume = durationMinutes * field.flow_rate_liters_per_min;
        depthMm = volume / (Number(field.area_acres) * 4046.86);
      }
      if (!Number.isFinite(durationMinutes) || !Number.isFinite(depthMm) || durationMinutes > 1440) {
        return NextResponse.json(
          { success: false, error: 'Updated water quantity exceeds supported schedule limits.' },
          { status: 400 }
        );
      }
    }

    const volumeLiters = Math.round(depthMm * Number(field.area_acres) * 4046.86);

    if (schedule.cycle_group_id && (body.scheduledTime !== undefined || durationWasUpdated)) {
      const siblings = await db.all<{
        id: string;
        cycle_index: number | null;
        scheduled_time: string | null;
        duration_minutes: number | null;
        soak_interval_minutes: number | null;
      }>(
        `SELECT id, cycle_index, scheduled_time, duration_minutes, soak_interval_minutes
         FROM irrigation_schedules
         WHERE cycle_group_id = ? AND farmer_id = ? AND id <> ? AND status IN ('RECOMMENDED', 'SCHEDULED', 'ACTIVE')`,
        [schedule.cycle_group_id, schedule.farmer_id, params.id]
      );
      const thisIdx = Number(schedule.cycle_index ?? 1);
      const thisStartMs = targetDate.getTime();
      const thisEndMs = thisStartMs + Number(durationMinutes) * 60000;
      const thisSoakMs = Number(schedule.soak_interval_minutes || 0) * 60000;

      for (const sib of siblings) {
        if (!sib.scheduled_time || sib.duration_minutes == null) continue;
        const sibStartMs = new Date(sib.scheduled_time).getTime();
        const sibEndMs = sibStartMs + Number(sib.duration_minutes) * 60000;
        const sibSoakMs = Number(sib.soak_interval_minutes || 0) * 60000;
        const sibIdx = Number(sib.cycle_index ?? 1);

        if (sibIdx < thisIdx && thisStartMs < sibEndMs + sibSoakMs) {
          return NextResponse.json(
            {
              success: false,
              error: `Cycle ${thisIdx} cannot start before Cycle ${sibIdx} and its ${Math.round(sibSoakMs / 60000)}m absorption interval complete.`,
            },
            { status: 409 }
          );
        }
        if (sibIdx > thisIdx && sibStartMs < thisEndMs + thisSoakMs) {
          return NextResponse.json(
            {
              success: false,
              error: `Cycle ${thisIdx} (+ absorption interval) would overlap Cycle ${sibIdx}.`,
            },
            { status: 409 }
          );
        }
      }
    }

    const reason = body.reason === undefined ? schedule.reason : String(body.reason).trim();
    await db.run(
      `UPDATE irrigation_schedules
       SET status = ?, scheduled_time = ?, duration_minutes = ?, water_depth_mm = ?,
           water_volume_liters = ?, reason = ?,
           configuration_required = FALSE, flow_rate_snapshot_lpm = ?,
           requires_confirmation = CASE WHEN ? = 'RECOMMENDED' THEN TRUE ELSE FALSE END,
           updated_at = CURRENT_TIMESTAMP
           WHERE id = ? AND farmer_id = ? AND status IN ('RECOMMENDED', 'SCHEDULED')`,
      [
        requestedStatus || schedule.status,
        targetDate.toISOString(),
        durationMinutes,
        depthMm,
        volumeLiters,
        reason,
        field.flow_rate_liters_per_min,
        requestedStatus || schedule.status,
        params.id,
        schedule.farmer_id,
      ]
    );

    try {
      await evaluateScheduleDelayAlerts({ fieldId: schedule.field_id, scheduleId: params.id });
    } catch (alertErr) {
      console.error('[AlertEngine] Non-fatal schedule PATCH alert evaluation error:', alertErr);
    }

    return NextResponse.json({
      success: true,
      id: params.id,
      status: requestedStatus || schedule.status,
      scheduledTime: targetDate.toISOString(),
      durationMinutes,
      waterDepthMm: depthMm,
      waterVolumeLiters: volumeLiters,
      cycleGroupId: schedule.cycle_group_id,
      cycleIndex: schedule.cycle_index,
      totalCycles: schedule.total_cycles,
      soakIntervalMinutes: schedule.soak_interval_minutes,
    });
  } catch (error) {
    console.error('[/api/irrigation/schedules/[id] PATCH Error]:', error);
    return NextResponse.json(
      { success: false, error: error instanceof Error ? error.message : 'Schedule update failed.' },
      { status: 500 }
    );
  }
}
