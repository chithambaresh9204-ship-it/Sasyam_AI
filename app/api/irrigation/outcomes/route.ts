import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';
import {
  buildPlannedVsActualComparison,
  mapOutcomeRow,
  RawOutcomeRow,
} from '@/lib/irrigation/execution-service';
import { processOutcomePost } from '@/lib/irrigation/outcome-service';
import type { ExecutionStatus } from '@/lib/db/types';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

interface OutcomeJoinedRow extends RawOutcomeRow {
  field_name?: string | null;
  crop_type?: string | null;
  planned_start_time?: string | null;
  planned_duration_minutes?: number | null;
  planned_volume_liters?: number | null;
  planned_irrigation_method?: string | null;
  exec_start_time?: string | null;
  exec_end_time?: string | null;
  exec_duration_minutes?: number | null;
  exec_volume_liters?: number | null;
  exec_irrigation_method?: string | null;
  exec_status?: ExecutionStatus | null;
  sched_time?: string | null;
  sched_duration_minutes?: number | null;
  sched_volume_liters?: number | null;
  sched_method?: string | null;
  sched_status?: string | null;
}

/**
 * GET /api/irrigation/outcomes
 * Lists irrigation outcomes accessible to the authenticated farmer with provenance, review status,
 * eligibility status, ML-training flag, and Planned vs. Actual comparisons.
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
    const executionId = searchParams.get('executionId');
    const reviewStatus = searchParams.get('reviewStatus')?.toUpperCase();
    const eligibilityStatus = searchParams.get('eligibilityStatus')?.toUpperCase();

    if (fieldId) {
      const access = await checkFieldAccess(farmer.id, fieldId, 'VIEW');
      if (!access.allowed) {
        const code = access.error === 'Field not found' ? 404 : 403;
        return NextResponse.json({ success: false, error: access.error }, { status: code });
      }
    }

    let query = `
      SELECT
        o.*,
        f.name AS field_name,
        f.crop_type,
        e.planned_start_time,
        e.planned_duration_minutes,
        e.planned_volume_liters,
        e.planned_irrigation_method,
        e.actual_start_time AS exec_start_time,
        e.actual_end_time AS exec_end_time,
        e.actual_duration_minutes AS exec_duration_minutes,
        e.actual_volume_liters AS exec_volume_liters,
        e.actual_irrigation_method AS exec_irrigation_method,
        e.execution_status AS exec_status,
        s.scheduled_time AS sched_time,
        s.duration_minutes AS sched_duration_minutes,
        s.water_volume_liters AS sched_volume_liters,
        s.irrigation_method AS sched_method,
        s.status AS sched_status
      FROM irrigation_outcomes o
      LEFT JOIN fields f ON o.field_id = f.id
      LEFT JOIN irrigation_executions e ON o.execution_id = e.id
      LEFT JOIN irrigation_schedules s ON COALESCE(o.schedule_id, e.schedule_id) = s.id
      WHERE 1 = 1
    `;
    const params: unknown[] = [];

    if (fieldId) {
      query += ' AND o.field_id = ?';
      params.push(fieldId);
    }
    if (scheduleId) {
      query += ' AND o.schedule_id = ?';
      params.push(scheduleId);
    }
    if (executionId) {
      query += ' AND o.execution_id = ?';
      params.push(executionId);
    }
    if (reviewStatus) {
      query += ' AND o.review_status = ?';
      params.push(reviewStatus);
    }
    if (eligibilityStatus) {
      query += ' AND o.eligibility_status = ?';
      params.push(eligibilityStatus);
    }

    query += ' ORDER BY o.created_at DESC LIMIT 300';

    const rows = await db.all<OutcomeJoinedRow>(query, params);
    const accessCache = new Map<string, boolean>();
    const visibleRows: OutcomeJoinedRow[] = [];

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
      ...mapOutcomeRow(row),
      fieldName: row.field_name ?? null,
      cropType: row.crop_type ?? null,
      executionStatus: row.exec_status ?? null,
      scheduleStatus: row.sched_status ?? null,
      comparison: buildPlannedVsActualComparison({
        plannedStartTime: row.planned_start_time ?? row.sched_time ?? null,
        plannedDurationMinutes: row.planned_duration_minutes ?? row.sched_duration_minutes ?? null,
        plannedVolumeLiters: row.planned_volume_liters ?? row.sched_volume_liters ?? null,
        plannedIrrigationMethod: row.planned_irrigation_method ?? row.sched_method ?? null,
        actualStartTime: row.exec_start_time ?? row.actual_irrigation_at ?? null,
        actualEndTime: row.exec_end_time ?? null,
        actualDurationMinutes: row.actual_duration_minutes ?? row.exec_duration_minutes ?? null,
        actualVolumeLiters: row.actual_volume_liters ?? row.exec_volume_liters ?? null,
        actualIrrigationMethod: row.irrigation_method ?? row.exec_irrigation_method ?? null,
      }),
    }));

    return NextResponse.json({ success: true, data });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    console.error('[/api/irrigation/outcomes GET Error]:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}

/**
 * POST /api/irrigation/outcomes
 * Fail-closed LIVE_INGEST volume provenance endpoint.
 */
export async function POST(req: NextRequest) {
  return processOutcomePost(req);
}
