import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';
import {
  evaluateOutcomeEligibility,
  RawOutcomeRow,
} from '@/lib/irrigation/execution-service';
import type { DataProvenanceOrigin, ExecutionStatus } from '@/lib/db/types';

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
 * POST /api/irrigation/outcomes/[id]/review
 * Field OWNER (ADMIN) review endpoint that updates operational validation status while preserving
 * strict ml/training_data_guard.py eligibility gates.
 */
export async function POST(req: NextRequest, { params }: RouteContext) {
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
    const reviewStatus = body.reviewStatus;
    if (reviewStatus !== 'APPROVED' && reviewStatus !== 'REJECTED') {
      return NextResponse.json(
        { success: false, error: 'reviewStatus must be APPROVED or REJECTED.' },
        { status: 400 }
      );
    }

    const outcome = await db.get<RawOutcomeRow>(
      'SELECT * FROM irrigation_outcomes WHERE id = ?',
      [params.id]
    );
    if (!outcome) {
      return NextResponse.json({ success: false, error: 'Outcome not found.' }, { status: 404 });
    }

    const access = await checkFieldAccess(farmer.id, outcome.field_id, 'ADMIN');
    if (!access.allowed) {
      return NextResponse.json(
        { success: false, error: access.error || 'Field owner review permission required.' },
        { status: 403 }
      );
    }

    let executionStatus: ExecutionStatus | null = null;
    if (outcome.execution_id) {
      const exec = await db.get<{ execution_status: ExecutionStatus }>(
        'SELECT execution_status FROM irrigation_executions WHERE id = ?',
        [outcome.execution_id]
      );
      executionStatus = exec?.execution_status ?? null;
    }

    const dataOrigin: DataProvenanceOrigin =
      (outcome.data_origin as DataProvenanceOrigin) ||
      ((outcome.source as DataProvenanceOrigin) || 'FARMER_REPORTED');

    const evalResult = evaluateOutcomeEligibility({
      outcomeId: outcome.id,
      actualIrrigationAt: outcome.actual_irrigation_at,
      actualVolumeLiters: outcome.actual_volume_liters ?? null,
      actualDurationMinutes: outcome.actual_duration_minutes ?? null,
      dataOrigin,
      volumeSource: outcome.volume_source ?? null,
      measurementReference: outcome.measurement_reference ?? null,
      reviewStatus,
      observedMoistureBeforePct: outcome.observed_moisture_before_pct ?? null,
      observedMoistureAfterPct: outcome.observed_moisture_after_pct ?? null,
      executionStatus,
    });

    const callerNote =
      typeof body.validationNotes === 'string' && body.validationNotes.trim()
        ? body.validationNotes.trim()
        : null;
    const isUnverifiedLiveClaim = String(outcome.source || '').toUpperCase() === 'UNVERIFIED_LIVE_CLAIM';
    const finalEligibilityStatus =
      isUnverifiedLiveClaim && reviewStatus === 'APPROVED'
        ? 'NOT_ELIGIBLE'
        : evalResult.eligibilityStatus;
    const finalMlEligible = isUnverifiedLiveClaim ? false : evalResult.mlTrainingEligible;
    const baseNote = isUnverifiedLiveClaim
      ? 'Approved by owner for operational record only; original LIVE_INGEST claim lacked telemetry/ingestion proof and remains excluded from ML training.'
      : evalResult.validationNotes;
    const validationNotes = callerNote ? `${baseNote} Reviewer note: ${callerNote}` : baseNote;

    const nowIso = new Date().toISOString();

    await db.run(
      `UPDATE irrigation_outcomes
          SET review_status = ?,
              eligibility_status = ?,
              validation_notes = ?,
              reviewed_by = ?,
              reviewed_at = ?,
              updated_at = ?
        WHERE id = ?`,
      [
        reviewStatus,
        finalEligibilityStatus,
        validationNotes,
        farmer.id,
        nowIso,
        nowIso,
        params.id,
      ]
    );

    return NextResponse.json({
      success: true,
      outcomeId: params.id,
      reviewStatus,
      eligibilityStatus: finalEligibilityStatus,
      mlTrainingEligible: finalMlEligible,
      validationNotes,
    });
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    console.error('[/api/irrigation/outcomes/[id]/review POST Error]:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
