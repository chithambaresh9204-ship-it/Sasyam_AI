import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';
import {
  isValidExecutionStatus,
  mapExecutionRow,
  parseDataProvenance,
  RawExecutionRow,
  summarizeCycleGroupExecutions,
  validateChronologyAndMeasurements,
  validateScheduleExecutable,
} from '@/lib/irrigation/execution-service';
import type { ExecutionStatus } from '@/lib/db/types';
import { evaluateExecutionIssueAlerts } from '@/lib/notifications/alert-engine';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

interface ExecutionJoinedRow extends RawExecutionRow {
  field_name: string;
  crop_type: string;
  area_acres: number;
  schedule_status: string;
  total_cycles: number | null;
  outcome_id: string | null;
  outcome_review_status: string | null;
  outcome_eligibility_status: string | null;
  outcome_volume_liters: number | null;
  outcome_moisture_before_pct: number | null;
  outcome_moisture_after_pct: number | null;
}

/**
 * GET /api/irrigation/executions
 * Lists execution records accessible to the authenticated farmer, with Planned vs. Actual comparisons.
 */
export async function GET(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(req.url);
    const fieldId = searchParams.get('fieldId');
    const scheduleId = searchParams.get('scheduleId');
    const status = searchParams.get('status')?.toUpperCase();

    if (status && !isValidExecutionStatus(status)) {
      return NextResponse.json(
        { success: false, error: `Invalid execution status '${status}'.` },
        { status: 400 }
      );
    }

    if (fieldId) {
      const access = await checkFieldAccess(farmer.id, fieldId, 'VIEW');
      if (!access.allowed) {
        const code = access.error === 'Field not found' ? 404 : 403;
        return NextResponse.json({ success: false, error: access.error }, { status: code });
      }
    }

    let query = `
      SELECT
        e.*,
        f.name AS field_name,
        f.crop_type,
        f.area_acres,
        s.status AS schedule_status,
        s.total_cycles,
        o.id AS outcome_id,
        o.review_status AS outcome_review_status,
        o.eligibility_status AS outcome_eligibility_status,
        o.actual_volume_liters AS outcome_volume_liters,
        o.observed_moisture_before_pct AS outcome_moisture_before_pct,
        o.observed_moisture_after_pct AS outcome_moisture_after_pct
      FROM irrigation_executions e
      JOIN irrigation_schedules s ON e.schedule_id = s.id
      JOIN fields f ON e.field_id = f.id
      LEFT JOIN irrigation_outcomes o
        ON o.execution_id = e.id
       AND o.review_status <> 'REJECTED'
       AND o.eligibility_status <> 'REJECTED'
      WHERE 1 = 1
    `;
    const params: unknown[] = [];

    if (fieldId) {
      query += ' AND e.field_id = ?';
      params.push(fieldId);
    }
    if (scheduleId) {
      query += ' AND e.schedule_id = ?';
      params.push(scheduleId);
    }
    if (status) {
      query += ' AND e.execution_status = ?';
      params.push(status);
    }

    query += ' ORDER BY e.created_at DESC LIMIT 300';

    const rows = await db.all<ExecutionJoinedRow>(query, params);
    const accessCache = new Map<string, boolean>();
    const visibleRows: ExecutionJoinedRow[] = [];

    for (const row of rows) {
      let allowed = accessCache.get(row.field_id);
      if (allowed === undefined) {
        const perm = await checkFieldAccess(farmer.id, row.field_id, 'VIEW');
        allowed = perm.allowed;
        accessCache.set(row.field_id, allowed);
      }
      if (allowed) {
        visibleRows.push(row);
      }
    }

    const data = visibleRows.map((row) => ({
      ...mapExecutionRow(row),
      fieldName: row.field_name,
      cropType: row.crop_type,
      areaAcres: row.area_acres,
      scheduleStatus: row.schedule_status,
      totalCycles: row.total_cycles ?? null,
      linkedOutcome: row.outcome_id
        ? {
            id: row.outcome_id,
            reviewStatus: row.outcome_review_status,
            eligibilityStatus: row.outcome_eligibility_status,
            actualVolumeLiters: row.outcome_volume_liters,
            observedMoistureBeforePct: row.outcome_moisture_before_pct,
            observedMoistureAfterPct: row.outcome_moisture_after_pct,
          }
        : null,
    }));

    const groupIds = Array.from(
      new Set(data.map((item) => item.cycleGroupId).filter((g): g is string => Boolean(g)))
    );
    const scheduleTotalsByGroup = new Map<string, number>();
    if (groupIds.length > 0) {
      const placeholders = groupIds.map(() => '?').join(',');
      const groupCounts = await db.all<{ cycle_group_id: string; cnt: number }>(
        `SELECT cycle_group_id, COUNT(*) AS cnt
         FROM irrigation_schedules
         WHERE cycle_group_id IN (${placeholders})
           AND status <> 'CANCELLED'
         GROUP BY cycle_group_id`,
        groupIds
      );
      for (const row of groupCounts) {
        scheduleTotalsByGroup.set(row.cycle_group_id, Number(row.cnt));
      }
    }

    const cycleGroups = summarizeCycleGroupExecutions(data, scheduleTotalsByGroup);

    return NextResponse.json({ success: true, data, cycleGroups });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    console.error('[/api/irrigation/executions GET Error]:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

/**
 * POST /api/irrigation/executions
 * Creates an execution tracking record linked strictly to an approved ('SCHEDULED') schedule.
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
    const scheduleId = typeof body.scheduleId === 'string' ? body.scheduleId.trim() : '';
    if (!scheduleId) {
      return NextResponse.json(
        { success: false, error: 'scheduleId is required.' },
        { status: 400 }
      );
    }

    const schedule = await db.get<{
      id: string;
      field_id: string;
      farmer_id: string;
      prediction_id: string | null;
      scheduled_time: string | null;
      duration_minutes: number | null;
      water_volume_liters: number | null;
      status: string;
      source: string | null;
      data_origin: string | null;
      irrigation_method: string | null;
      cycle_group_id: string | null;
      cycle_index: number | null;
      field_method: string | null;
    }>(
      `SELECT s.id, s.field_id, s.farmer_id, s.prediction_id, s.scheduled_time,
              s.duration_minutes, s.water_volume_liters, s.status, s.source, s.data_origin,
              s.irrigation_method, s.cycle_group_id, s.cycle_index,
              f.irrigation_method AS field_method
       FROM irrigation_schedules s
       JOIN fields f ON s.field_id = f.id
       WHERE s.id = ?`,
      [scheduleId]
    );

    if (!schedule) {
      return NextResponse.json({ success: false, error: 'Schedule not found.' }, { status: 404 });
    }

    const access = await checkFieldAccess(farmer.id, schedule.field_id, 'OPERATE');
    if (!access.allowed) {
      return NextResponse.json(
        { success: false, error: access.error || 'Insufficient permissions for this field.' },
        { status: 403 }
      );
    }

    const isDemo =
      (schedule.data_origin || '').toUpperCase() === 'DEMO' ||
      (schedule.source || '').toUpperCase() === 'DEMO';
    const execCheck = validateScheduleExecutable(schedule.status, { isDemo });
    if (!execCheck.executable) {
      return NextResponse.json(
        { success: false, error: execCheck.reason },
        { status: 422 }
      );
    }

    const duplicate = await db.get<{ id: string; execution_status: string }>(
      `SELECT id, execution_status
       FROM irrigation_executions
       WHERE schedule_id = ? AND execution_status <> 'CANCELLED'`,
      [scheduleId]
    );
    if (duplicate) {
      return NextResponse.json(
        {
          success: false,
          error: `Schedule already has a non-cancelled execution (${duplicate.execution_status}). Update execution ${duplicate.id} instead.`,
          existingExecutionId: duplicate.id,
        },
        { status: 409 }
      );
    }

    let targetStatus: ExecutionStatus = 'PENDING';
    if (body.executionStatus !== undefined && body.executionStatus !== null && body.executionStatus !== '') {
      if (!isValidExecutionStatus(body.executionStatus)) {
        return NextResponse.json(
          { success: false, error: `Invalid executionStatus '${body.executionStatus}'.` },
          { status: 400 }
        );
      }
      targetStatus = body.executionStatus;
      if (targetStatus === 'COMPLETED' || targetStatus === 'PARTIALLY_COMPLETED') {
        return NextResponse.json(
          {
            success: false,
            error: `Cannot create execution directly as '${targetStatus}'. Follow PENDING -> IN_PROGRESS -> ${targetStatus} (or use SKIPPED / CANCELLED).`,
          },
          { status: 409 }
        );
      }
    } else if (body.actualEndTime) {
      return NextResponse.json(
        {
          success: false,
          error: 'Cannot complete an execution directly on POST. Start at PENDING or IN_PROGRESS and complete via PATCH.',
        },
        { status: 409 }
      );
    } else if (body.actualStartTime) {
      targetStatus = 'IN_PROGRESS';
    }

    const originCheck = parseDataProvenance(body.dataOrigin, 'FARMER_REPORTED');
    const volSourceCheck = parseDataProvenance(body.volumeSource, originCheck.origin);
    const durSourceCheck = parseDataProvenance(body.durationSource, originCheck.origin);
    if (!originCheck.valid || !volSourceCheck.valid || !durSourceCheck.valid) {
      return NextResponse.json(
        { success: false, error: 'Invalid dataOrigin, volumeSource, or durationSource value.' },
        { status: 400 }
      );
    }

    const validation = validateChronologyAndMeasurements({
      targetStatus,
      actualStartTime: body.actualStartTime ?? (targetStatus === 'IN_PROGRESS' ? new Date().toISOString() : null),
      actualEndTime: body.actualEndTime ?? null,
      actualDurationMinutes: body.actualDurationMinutes ?? null,
      actualVolumeLiters: body.actualVolumeLiters ?? null,
    });
    if (!validation.valid) {
      return NextResponse.json(
        { success: false, error: validation.errors.join(' ') },
        { status: 400 }
      );
    }

    const id = `exec-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const plannedMethod = schedule.irrigation_method ?? schedule.field_method ?? null;
    const actualMethod =
      typeof body.actualIrrigationMethod === 'string' && body.actualIrrigationMethod.trim()
        ? body.actualIrrigationMethod.trim()
        : plannedMethod;
    if (body.interrupted !== undefined && typeof body.interrupted !== 'boolean') {
      return NextResponse.json(
        { success: false, error: 'interrupted must be a boolean.' },
        { status: 400 }
      );
    }
    const interrupted = body.interrupted === true;
    if (interrupted && targetStatus === 'PENDING') {
      return NextResponse.json(
        {
          success: false,
          error: `Cannot mark execution in status '${targetStatus}' as interrupted.`,
        },
        { status: 409 }
      );
    }
    const deviationReason =
      typeof body.deviationReason === 'string' && body.deviationReason.trim()
        ? body.deviationReason.trim()
        : null;
    const farmerNotes =
      typeof body.farmerNotes === 'string' && body.farmerNotes.trim()
        ? body.farmerNotes.trim()
        : null;

    await db.run(
      `INSERT INTO irrigation_executions (
        id, field_id, farmer_id, schedule_id, prediction_id, cycle_group_id, cycle_index,
        planned_start_time, planned_duration_minutes, planned_volume_liters, planned_irrigation_method,
        actual_start_time, actual_end_time, actual_duration_minutes, actual_volume_liters, actual_irrigation_method,
        execution_status, data_origin, volume_source, duration_source,
        interrupted, deviation_reason, farmer_notes, recorded_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`,
      [
        id,
        schedule.field_id,
        schedule.farmer_id,
        schedule.id,
        schedule.prediction_id,
        schedule.cycle_group_id,
        schedule.cycle_index,
        schedule.scheduled_time,
        schedule.duration_minutes,
        schedule.water_volume_liters,
        plannedMethod,
        validation.normalizedStartTime,
        validation.normalizedEndTime,
        validation.actualDurationMinutes,
        validation.actualVolumeLiters,
        actualMethod,
        targetStatus,
        originCheck.origin,
        validation.actualVolumeLiters !== null ? volSourceCheck.origin : null,
        validation.actualDurationMinutes !== null ? durSourceCheck.origin : null,
        interrupted,
        deviationReason,
        farmerNotes,
        farmer.id,
      ]
    );

    const created = await db.get<RawExecutionRow>(
      'SELECT * FROM irrigation_executions WHERE id = ?',
      [id]
    );

    try {
      await evaluateExecutionIssueAlerts({ executionId: id, fieldId: schedule.field_id });
    } catch (alertErr) {
      console.error('[AlertEngine] Non-fatal execution POST alert evaluation error:', alertErr);
    }

    return NextResponse.json(
      {
        success: true,
        execution: created ? mapExecutionRow(created) : null,
        evidenceClassification: {
          interruptionReported: interrupted,
          evidenceOrigin: 'OPERATOR_REPORTED',
          independentlyVerified: false,
          explanation:
            'Execution interruption and completion states reflect operator-reported observations and are not independently verified by equipment telemetry.',
        },
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    if (message.includes('UNIQUE') || message.includes('23505')) {
      return NextResponse.json(
        { success: false, error: 'Duplicate active execution for schedule.' },
        { status: 409 }
      );
    }
    console.error('[/api/irrigation/executions POST Error]:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
