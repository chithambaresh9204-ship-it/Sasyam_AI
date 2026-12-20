import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';
import {
  canTransitionExecutionStatus,
  isValidExecutionStatus,
  mapExecutionRow,
  parseDataProvenance,
  parseVolumeProvenance,
  RawExecutionRow,
  TERMINAL_EXECUTION_STATUSES,
  validateChronologyAndMeasurements,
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

type RouteContext = { params: { id: string } };

/**
 * GET /api/irrigation/executions/[id]
 */
export async function GET(req: NextRequest, { params }: RouteContext) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401 }
      );
    }

    const row = await db.get<RawExecutionRow>(
      'SELECT * FROM irrigation_executions WHERE id = ?',
      [params.id]
    );
    if (!row) {
      return NextResponse.json({ success: false, error: 'Execution record not found.' }, { status: 404 });
    }

    const access = await checkFieldAccess(farmer.id, row.field_id, 'VIEW');
    if (!access.allowed) {
      return NextResponse.json(
        { success: false, error: access.error || 'Access denied.' },
        { status: 403 }
      );
    }

    return NextResponse.json({ success: true, execution: mapExecutionRow(row) });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

/**
 * PATCH /api/irrigation/executions/[id]
 * Advances execution lifecycle and records verified or farmer-reported actual measurements.
 */
export async function PATCH(req: NextRequest, { params }: RouteContext) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401 }
      );
    }

    const existing = await db.get<RawExecutionRow>(
      'SELECT * FROM irrigation_executions WHERE id = ?',
      [params.id]
    );
    if (!existing) {
      return NextResponse.json({ success: false, error: 'Execution record not found.' }, { status: 404 });
    }

    const access = await checkFieldAccess(farmer.id, existing.field_id, 'OPERATE');
    if (!access.allowed) {
      return NextResponse.json(
        { success: false, error: access.error || 'Insufficient permissions for this field.' },
        { status: 403 }
      );
    }

    if (TERMINAL_EXECUTION_STATUSES.has(existing.execution_status)) {
      return NextResponse.json(
        {
          success: false,
          error: `Execution '${existing.id}' is in terminal status '${existing.execution_status}' and is immutable. Record post-irrigation observations in outcomes or start a new execution if cancelled.`,
        },
        { status: 409 }
      );
    }

    const body = await req.json();
    let targetStatus: ExecutionStatus = existing.execution_status;

    if (body.executionStatus !== undefined && body.executionStatus !== null && body.executionStatus !== '') {
      if (!isValidExecutionStatus(body.executionStatus)) {
        return NextResponse.json(
          { success: false, error: `Invalid executionStatus '${body.executionStatus}'.` },
          { status: 400 }
        );
      }
      targetStatus = body.executionStatus;
      if (targetStatus !== existing.execution_status) {
        if (!canTransitionExecutionStatus(existing.execution_status, targetStatus)) {
          return NextResponse.json(
            {
              success: false,
              error: `Invalid lifecycle transition from '${existing.execution_status}' to '${targetStatus}'.`,
            },
            { status: 409 }
          );
        }
      }
    }

    const originCheck = parseDataProvenance(body.dataOrigin, existing.data_origin || 'FARMER_REPORTED');
    const originVolFallback: 'SENSOR_MEASURED' | 'FARMER_REPORTED' | 'OPERATOR_ENTERED' | 'SIMULATED' =
      originCheck.origin === 'LIVE_INGEST' ? 'FARMER_REPORTED' : originCheck.origin;
    const volFallback =
      existing.volume_source && existing.volume_source !== 'VERIFIED_FLOW_METER'
        ? existing.volume_source
        : originVolFallback;
    const volSourceCheck = parseVolumeProvenance(body.volumeSource, volFallback);
    const durSourceCheck = parseDataProvenance(
      body.durationSource,
      existing.duration_source || originCheck.origin
    );
    if (!originCheck.valid || !volSourceCheck.valid || !durSourceCheck.valid) {
      return NextResponse.json(
        { success: false, error: 'Invalid dataOrigin, volumeSource, or durationSource value.' },
        { status: 400 }
      );
    }
    const safeVolumeSource =
      volSourceCheck.source === 'VERIFIED_FLOW_METER' ? 'FARMER_REPORTED' : volSourceCheck.source;

    let mergedStart =
      body.actualStartTime !== undefined ? body.actualStartTime : existing.actual_start_time;
    if (targetStatus === 'IN_PROGRESS' && !mergedStart) {
      mergedStart = new Date().toISOString();
    }

    let mergedEnd =
      body.actualEndTime !== undefined ? body.actualEndTime : existing.actual_end_time;
    if (
      (targetStatus === 'COMPLETED' || targetStatus === 'PARTIALLY_COMPLETED') &&
      body.actualEndTime === undefined &&
      !mergedEnd
    ) {
      mergedEnd = new Date().toISOString();
    }

    const mergedDuration =
      body.actualDurationMinutes !== undefined
        ? body.actualDurationMinutes
        : existing.actual_duration_minutes;
    const mergedVolume =
      body.actualVolumeLiters !== undefined
        ? body.actualVolumeLiters
        : existing.actual_volume_liters;

    const validation = validateChronologyAndMeasurements({
      targetStatus,
      actualStartTime: mergedStart,
      actualEndTime: mergedEnd,
      actualDurationMinutes: mergedDuration,
      actualVolumeLiters: mergedVolume,
    });

    if (!validation.valid) {
      return NextResponse.json(
        { success: false, error: validation.errors.join(' ') },
        { status: 400 }
      );
    }

    const actualMethod =
      body.actualIrrigationMethod !== undefined
        ? (typeof body.actualIrrigationMethod === 'string' && body.actualIrrigationMethod.trim()
            ? body.actualIrrigationMethod.trim()
            : null)
        : existing.actual_irrigation_method;

    if (body.interrupted !== undefined && typeof body.interrupted !== 'boolean') {
      return NextResponse.json(
        { success: false, error: 'interrupted must be a boolean.' },
        { status: 400 }
      );
    }
    const interrupted =
      body.interrupted !== undefined
        ? body.interrupted
        : Boolean(existing.interrupted);
    if (interrupted && (targetStatus === 'PENDING' || targetStatus === 'COMPLETED')) {
      return NextResponse.json(
        {
          success: false,
          error: `Cannot mark execution in status '${targetStatus}' as interrupted.`,
        },
        { status: 409 }
      );
    }

    const deviationReason =
      body.deviationReason !== undefined
        ? (typeof body.deviationReason === 'string' && body.deviationReason.trim()
            ? body.deviationReason.trim()
            : null)
        : existing.deviation_reason;

    const farmerNotes =
      body.farmerNotes !== undefined
        ? (typeof body.farmerNotes === 'string' && body.farmerNotes.trim()
            ? body.farmerNotes.trim()
            : null)
        : existing.farmer_notes;

    await db.run(
      `UPDATE irrigation_executions
          SET execution_status = ?,
              actual_start_time = ?,
              actual_end_time = ?,
              actual_duration_minutes = ?,
              actual_volume_liters = ?,
              actual_irrigation_method = ?,
              data_origin = ?,
              volume_source = ?,
              duration_source = ?,
              interrupted = ?,
              deviation_reason = ?,
              farmer_notes = ?,
              recorded_by = ?,
              updated_at = CURRENT_TIMESTAMP
        WHERE id = ?`,
      [
        targetStatus,
        validation.normalizedStartTime,
        validation.normalizedEndTime,
        validation.actualDurationMinutes,
        validation.actualVolumeLiters,
        actualMethod,
        originCheck.origin,
        validation.actualVolumeLiters !== null ? safeVolumeSource : null,
        validation.actualDurationMinutes !== null ? durSourceCheck.origin : null,
        interrupted,
        deviationReason,
        farmerNotes,
        farmer.id,
        params.id,
      ]
    );

    const updated = await db.get<RawExecutionRow>(
      'SELECT * FROM irrigation_executions WHERE id = ?',
      [params.id]
    );

    try {
      await evaluateExecutionIssueAlerts({ executionId: params.id, fieldId: existing.field_id });
    } catch (alertErr) {
      console.error('[AlertEngine] Non-fatal execution PATCH alert evaluation error:', alertErr);
    }

    return NextResponse.json({
      success: true,
      execution: updated ? mapExecutionRow(updated) : null,
      evidenceClassification: {
        interruptionReported: Boolean(interrupted),
        evidenceOrigin: 'OPERATOR_REPORTED',
        independentlyVerified: false,
        explanation:
          'Execution interruption and completion states reflect operator-reported observations and are not independently verified by equipment telemetry.',
      },
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    console.error('[/api/irrigation/executions/[id] PATCH Error]:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
