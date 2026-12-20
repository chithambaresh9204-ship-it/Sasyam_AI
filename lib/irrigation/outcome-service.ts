import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';
import {
  evaluateOutcomeEligibility,
  failClosedFlowMeterVerifier,
  FlowMeterEvidenceVerifier,
  mapOutcomeRow,
  parseDataProvenance,
  parseVolumeProvenance,
  RawOutcomeRow,
  validateChronologyAndMeasurements,
} from '@/lib/irrigation/execution-service';
import type {
  DataProvenanceOrigin,
  ExecutionStatus,
  VolumeProvenanceSource,
} from '@/lib/db/types';

let outcomeDbInitialized = false;
async function ensureOutcomeDb() {
  if (!outcomeDbInitialized) {
    await initDatabase();
    outcomeDbInitialized = true;
  }
}

export async function processOutcomePost(
  req: NextRequest,
  options?: { flowMeterVerifier?: FlowMeterEvidenceVerifier }
) {
  const flowMeterVerifier = options?.flowMeterVerifier ?? failClosedFlowMeterVerifier;

  try {
    await ensureOutcomeDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401 }
      );
    }

    const body = await req.json();
    const fieldId = typeof body.fieldId === 'string' ? body.fieldId.trim() : '';
    if (!fieldId) {
      return NextResponse.json({ success: false, error: 'fieldId is required.' }, { status: 400 });
    }

    const access = await checkFieldAccess(farmer.id, fieldId, 'OPERATE');
    if (!access.allowed) {
      const code = access.error === 'Field not found' ? 404 : 403;
      return NextResponse.json(
        { success: false, error: access.error || 'Insufficient permissions for this field.' },
        { status: code }
      );
    }

    let predictionId: string | null =
      typeof body.predictionId === 'string' && body.predictionId.trim()
        ? body.predictionId.trim()
        : null;
    let scheduleId: string | null =
      typeof body.scheduleId === 'string' && body.scheduleId.trim()
        ? body.scheduleId.trim()
        : null;
    const executionId: string | null =
      typeof body.executionId === 'string' && body.executionId.trim()
        ? body.executionId.trim()
        : null;

    let linkedExecutionStatus: ExecutionStatus | null = null;
    let linkedExecutionAt: string | null = null;
    let linkedMethod: string | null = null;

    if (executionId) {
      const exec = await db.get<{
        id: string;
        field_id: string;
        schedule_id: string;
        prediction_id: string | null;
        execution_status: ExecutionStatus;
        actual_end_time: string | null;
        actual_start_time: string | null;
        actual_irrigation_method: string | null;
        planned_irrigation_method: string | null;
      }>(
        `SELECT id, field_id, schedule_id, prediction_id, execution_status,
                actual_end_time, actual_start_time, actual_irrigation_method, planned_irrigation_method
         FROM irrigation_executions WHERE id = ?`,
        [executionId]
      );
      if (!exec) {
        return NextResponse.json({ success: false, error: 'Execution not found.' }, { status: 404 });
      }
      if (exec.field_id !== fieldId) {
        return NextResponse.json(
          { success: false, error: 'executionId does not belong to the specified field.' },
          { status: 400 }
        );
      }
      if (scheduleId && exec.schedule_id !== scheduleId) {
        return NextResponse.json(
          { success: false, error: 'executionId does not match the specified scheduleId.' },
          { status: 400 }
        );
      }
      if (['PENDING', 'IN_PROGRESS', 'CANCELLED'].includes(exec.execution_status)) {
        return NextResponse.json(
          {
            success: false,
            error: `Cannot record an outcome while execution status is '${exec.execution_status}'.`,
          },
          { status: 422 }
        );
      }
      scheduleId = scheduleId ?? exec.schedule_id;
      predictionId = predictionId ?? exec.prediction_id;
      linkedExecutionStatus = exec.execution_status;
      linkedExecutionAt = exec.actual_end_time ?? exec.actual_start_time ?? null;
      linkedMethod = exec.actual_irrigation_method ?? exec.planned_irrigation_method ?? null;

      const duplicateExecOutcome = await db.get<{ id: string }>(
        `SELECT id FROM irrigation_outcomes
         WHERE execution_id = ? AND review_status <> 'REJECTED' AND eligibility_status <> 'REJECTED'`,
        [executionId]
      );
      if (duplicateExecOutcome) {
        return NextResponse.json(
          {
            success: false,
            error: `An outcome (${duplicateExecOutcome.id}) already exists for this execution.`,
          },
          { status: 409 }
        );
      }
    }

    if (scheduleId) {
      const sched = await db.get<{
        id: string;
        field_id: string;
        prediction_id: string | null;
        status: string;
        source: string | null;
        data_origin: string | null;
        irrigation_method: string | null;
      }>(
        `SELECT id, field_id, prediction_id, status, source, data_origin, irrigation_method
         FROM irrigation_schedules WHERE id = ?`,
        [scheduleId]
      );
      if (!sched) {
        return NextResponse.json({ success: false, error: 'Schedule not found.' }, { status: 404 });
      }
      if (sched.field_id !== fieldId) {
        return NextResponse.json(
          { success: false, error: 'scheduleId does not belong to the specified field.' },
          { status: 400 }
        );
      }
      if (
        sched.status === 'RECOMMENDED' ||
        (sched.data_origin || '').toUpperCase() === 'DEMO' ||
        (sched.source || '').toUpperCase() === 'DEMO'
      ) {
        return NextResponse.json(
          {
            success: false,
            error: `Cannot link an outcome to an unapproved or demo schedule ('${sched.status}').`,
          },
          { status: 422 }
        );
      }
      predictionId = predictionId ?? sched.prediction_id;
      linkedMethod = linkedMethod ?? sched.irrigation_method ?? null;

      if (!executionId) {
        const duplicateSchedOutcome = await db.get<{ id: string }>(
          `SELECT id FROM irrigation_outcomes
           WHERE schedule_id = ? AND execution_id IS NULL AND review_status <> 'REJECTED' AND eligibility_status <> 'REJECTED'`,
          [scheduleId]
        );
        if (duplicateSchedOutcome) {
          return NextResponse.json(
            {
              success: false,
              error: `An outcome (${duplicateSchedOutcome.id}) already exists for this schedule.`,
            },
            { status: 409 }
          );
        }
      }
    }

    if (predictionId) {
      const pred = await db.get<{ id: string; field_id: string }>(
        'SELECT id, field_id FROM irrigation_predictions WHERE id = ?',
        [predictionId]
      );
      if (!pred || pred.field_id !== fieldId) {
        return NextResponse.json(
          { success: false, error: 'predictionId not found for the specified field.' },
          { status: 400 }
        );
      }
    }

    const originInput = body.dataOrigin ?? body.source;
    const originCheck = parseDataProvenance(originInput, 'FARMER_REPORTED');
    if (!originCheck.valid) {
      return NextResponse.json(
        { success: false, error: `Invalid dataOrigin '${String(originInput)}'.` },
        { status: 400 }
      );
    }

    const volFallback: VolumeProvenanceSource =
      originCheck.origin === 'LIVE_INGEST' ? 'FARMER_REPORTED' : originCheck.origin;
    const volSourceCheck = parseVolumeProvenance(body.volumeSource, volFallback);
    const durSourceCheck = parseDataProvenance(body.durationSource, originCheck.origin);
    if (!volSourceCheck.valid || !durSourceCheck.valid) {
      return NextResponse.json(
        { success: false, error: 'Invalid volumeSource or durationSource.' },
        { status: 400 }
      );
    }

    const callerMeasurementRef =
      typeof body.measurementReference === 'string' && body.measurementReference.trim()
        ? body.measurementReference.trim().slice(0, 128)
        : null;

    if (body.isSimulated === true || String(body.source || '').toUpperCase() === 'SIMULATED') {
      if (originCheck.origin === 'LIVE_INGEST' || volSourceCheck.source === 'VERIFIED_FLOW_METER') {
        return NextResponse.json(
          {
            success: false,
            error: 'Simulated records cannot claim LIVE_INGEST or VERIFIED_FLOW_METER provenance.',
          },
          { status: 400 }
        );
      }
    }

    const rawActualIrrigationAt =
      typeof body.actualIrrigationAt === 'string' && body.actualIrrigationAt.trim()
        ? body.actualIrrigationAt.trim()
        : linkedExecutionAt ?? new Date().toISOString();

    const measureValidation = validateChronologyAndMeasurements({
      actualStartTime: rawActualIrrigationAt,
      actualDurationMinutes: body.actualDurationMinutes ?? null,
      actualVolumeLiters: body.actualVolumeLiters ?? null,
      observedMoistureBeforePct: body.observedMoistureBeforePct ?? null,
      observedMoistureAfterPct: body.observedMoistureAfterPct ?? null,
    });
    if (!measureValidation.valid || !measureValidation.normalizedStartTime) {
      return NextResponse.json(
        { success: false, error: measureValidation.errors.join(' ') },
        { status: 400 }
      );
    }

    let dataOrigin: DataProvenanceOrigin = originCheck.origin;
    let resolvedVolumeSource: VolumeProvenanceSource | null =
      measureValidation.actualVolumeLiters !== null ? volSourceCheck.source : null;
    let resolvedMeasurementRef: string | null = null;
    let unprovenLiveClaim = false;
    let unprovenReason = '';

    if (body.isSimulated === true || String(body.source || '').toUpperCase() === 'SIMULATED') {
      dataOrigin = 'SIMULATED';
      if (measureValidation.actualVolumeLiters !== null) {
        resolvedVolumeSource = 'SIMULATED';
      }
    } else if (dataOrigin === 'LIVE_INGEST' || resolvedVolumeSource === 'VERIFIED_FLOW_METER') {
      const verification = await flowMeterVerifier({
        fieldId,
        executionId,
        scheduleId,
        actualIrrigationAt: measureValidation.normalizedStartTime,
        actualVolumeLiters: measureValidation.actualVolumeLiters,
        measurementReference: callerMeasurementRef,
        dataOrigin,
        volumeSource: resolvedVolumeSource,
      });

      const verifiedRef = verification.measurementReference ?? callerMeasurementRef;
      if (
        verification.verified &&
        measureValidation.actualVolumeLiters !== null &&
        measureValidation.actualVolumeLiters > 0 &&
        typeof verifiedRef === 'string' &&
        verifiedRef.trim().length > 0
      ) {
        dataOrigin = 'LIVE_INGEST';
        resolvedVolumeSource = 'VERIFIED_FLOW_METER';
        resolvedMeasurementRef = verifiedRef.trim().slice(0, 128);
      } else {
        // Fail closed: preserve operational observation safely while preventing LIVE_INGEST / VERIFIED_FLOW_METER promotion.
        unprovenLiveClaim = true;
        unprovenReason =
          verification.reason ||
          'No verified irrigation flow-meter measurement reference exists for this outcome.';
        if (dataOrigin === 'LIVE_INGEST') {
          dataOrigin = 'FARMER_REPORTED';
        }
        if (measureValidation.actualVolumeLiters !== null) {
          resolvedVolumeSource =
            volSourceCheck.source === 'OPERATOR_ENTERED' || volSourceCheck.source === 'SENSOR_MEASURED'
              ? volSourceCheck.source
              : 'FARMER_REPORTED';
        } else {
          resolvedVolumeSource = null;
        }
        resolvedMeasurementRef = null;
      }
    }

    const id = `outcome-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
    const evalResult = evaluateOutcomeEligibility({
      outcomeId: id,
      actualIrrigationAt: measureValidation.normalizedStartTime,
      actualVolumeLiters: measureValidation.actualVolumeLiters,
      actualDurationMinutes: measureValidation.actualDurationMinutes,
      dataOrigin,
      volumeSource: resolvedVolumeSource,
      measurementReference: resolvedMeasurementRef,
      reviewStatus: 'PENDING',
      observedMoistureBeforePct: measureValidation.observedMoistureBeforePct,
      observedMoistureAfterPct: measureValidation.observedMoistureAfterPct,
      executionStatus: linkedExecutionStatus,
    });

    if (!evalResult.valid) {
      return NextResponse.json(
        { success: false, error: evalResult.errors.join(' ') },
        { status: 400 }
      );
    }

    const effectiveEligibility = unprovenLiveClaim ? 'NOT_ELIGIBLE' : evalResult.eligibilityStatus;
    const effectiveValidationNotes = unprovenLiveClaim
      ? `Unverified LIVE_INGEST / flow-meter claim (${unprovenReason}). Preserved as ${dataOrigin} observation and excluded from ML training.`
      : evalResult.validationNotes;
    const rawSourceForRecord = unprovenLiveClaim ? 'UNVERIFIED_LIVE_CLAIM' : dataOrigin;

    const irrigationMethod =
      typeof body.irrigationMethod === 'string' && body.irrigationMethod.trim()
        ? body.irrigationMethod.trim()
        : linkedMethod;
    const farmerFeedback =
      typeof body.farmerFeedback === 'string' && body.farmerFeedback.trim()
        ? body.farmerFeedback.trim()
        : null;
    const notes =
      typeof body.notes === 'string' && body.notes.trim() ? body.notes.trim() : null;
    const nowIso = new Date().toISOString();

    await db.run(
      `INSERT INTO irrigation_outcomes (
        id, prediction_id, schedule_id, execution_id, field_id, farmer_id,
        irrigation_method, actual_irrigation_at, actual_volume_liters, actual_duration_minutes,
        source, data_origin, volume_source, duration_source, measurement_reference,
        review_status, eligibility_status, validation_notes,
        observed_moisture_before_pct, observed_moisture_after_pct,
        farmer_feedback, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'PENDING', ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        predictionId,
        scheduleId,
        executionId,
        fieldId,
        farmer.id,
        irrigationMethod,
        measureValidation.normalizedStartTime,
        measureValidation.actualVolumeLiters,
        measureValidation.actualDurationMinutes,
        rawSourceForRecord,
        dataOrigin,
        resolvedVolumeSource,
        measureValidation.actualDurationMinutes !== null ? durSourceCheck.origin : null,
        resolvedMeasurementRef,
        effectiveEligibility,
        effectiveValidationNotes,
        measureValidation.observedMoistureBeforePct,
        measureValidation.observedMoistureAfterPct,
        farmerFeedback,
        notes,
        nowIso,
        nowIso,
      ]
    );

    const created = await db.get<RawOutcomeRow>(
      'SELECT * FROM irrigation_outcomes WHERE id = ?',
      [id]
    );

    return NextResponse.json(
      {
        success: true,
        outcomeId: id,
        reviewStatus: 'PENDING',
        eligibilityStatus: effectiveEligibility,
        mlTrainingEligible: unprovenLiveClaim ? false : evalResult.mlTrainingEligible,
        unprovenLiveClaim,
        outcome: created ? mapOutcomeRow(created) : null,
      },
      { status: 201 }
    );
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Internal Server Error';
    if (message.includes('UNIQUE') || message.includes('23505')) {
      return NextResponse.json(
        { success: false, error: 'Duplicate active outcome for execution or schedule.' },
        { status: 409 }
      );
    }
    console.error('[/api/irrigation/outcomes POST Error]:', err);
    return NextResponse.json({ success: false, error: message }, { status: 500 });
  }
}
