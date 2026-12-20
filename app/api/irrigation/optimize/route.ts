import { NextRequest, NextResponse } from 'next/server';
import { randomUUID } from 'crypto';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { weatherClient } from '@/lib/weather/client';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

type ScheduleSlot = {
  slot_id: string;
  field_id: string;
  field_name: string;
  date: string;
  scheduled_time?: string;
  duration_minutes?: number;
  target_depth_mm: number;
  target_volume_liters: number;
  reason: string;
  priority: 'CRITICAL' | 'HIGH' | 'MEDIUM' | 'LOW';
  prediction_id?: string | null;
  prediction_action?: string | null;
  current_soil_moisture_pct?: number | null;
  predicted_soil_moisture_pct?: number | null;
  expected_rainfall_mm?: number | null;
  data_origin?: string | null;
  configuration_required?: boolean;
  irrigation_method?: string | null;
  cycle_group_id?: string | null;
  cycle_index?: number | null;
  total_cycles?: number | null;
  soak_interval_minutes?: number | null;
  explanation_json?: string | null;
  status: string;
};

/**
 * POST /api/irrigation/optimize
 * Runs the existing Python predictor/optimizer for accessible fields and persists
 * allocated recommendations or an on-demand item awaiting measured-flow
 * configuration. It never actuates a pump or valve.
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

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch (error) {
      console.error('[Irrigation Optimizer] Invalid request JSON:', error);
      return NextResponse.json({ success: false, error: 'Invalid request body' }, { status: 400 });
    }

    const horizonHours = Number(body.horizonHours ?? 48);
    if (![24, 48, 168].includes(horizonHours)) {
      return NextResponse.json(
        { success: false, error: 'horizonHours must be 24, 48, or 168.' },
        { status: 400 }
      );
    }

    const rawWaterAvailable = body.waterAvailableLiters;
    let waterAvailableLiters: number | null = null;
    if (
      rawWaterAvailable !== undefined &&
      rawWaterAvailable !== null &&
      String(rawWaterAvailable).trim() !== ''
    ) {
      const parsedWater = Number(rawWaterAvailable);
      if (!Number.isFinite(parsedWater) || parsedWater <= 0) {
        return NextResponse.json(
          { success: false, error: 'If specified, waterAvailableLiters must be a positive finite number.' },
          { status: 400 }
        );
      }
      waterAvailableLiters = parsedWater;
    }

    const requestedIds = Array.isArray(body.fieldIds)
      ? body.fieldIds.map((value) => String(value).trim()).filter(Boolean)
      : body.fieldId
        ? [String(body.fieldId).trim()]
        : null;
    const onDemand = body.onDemand === true;
    const predictionId = typeof body.predictionId === 'string' ? body.predictionId.trim() : '';
    if (
        onDemand &&
        (!body.fieldId || requestedIds?.length !== 1 || !predictionId || body.replacePending === true)
    ) {
        return NextResponse.json(
          { success: false, error: 'On-demand scheduling requires one field, its saved prediction, and no pending replacement.' },
          { status: 400 }
        );
    }
    const startDate = body.startDate === undefined ? undefined : String(body.startDate);
    if (startDate !== undefined) {
      const parsedStartDate = new Date(`${startDate}T00:00:00.000Z`);
      if (
        !/^\d{4}-\d{2}-\d{2}$/.test(startDate) ||
        !Number.isFinite(parsedStartDate.getTime()) ||
        parsedStartDate.toISOString().slice(0, 10) !== startDate
      ) {
        return NextResponse.json(
          { success: false, error: 'startDate must use a valid YYYY-MM-DD date.' },
          { status: 400 }
        );
      }
    }
    if (requestedIds && new Set(requestedIds).size !== requestedIds.length) {
      return NextResponse.json(
        { success: false, error: 'Duplicate field IDs are not allowed.' },
        { status: 400 }
      );
    }

    const ownedFields = await db.all<{ id: string; name: string }>(
      'SELECT id, name FROM fields WHERE farmer_id = ? ORDER BY id',
      [farmer.id]
    );
    const ownedFieldIds = new Set(ownedFields.map((field) => field.id));
    if (requestedIds && requestedIds.some((fieldId) => !ownedFieldIds.has(fieldId))) {
      return NextResponse.json(
        { success: false, error: 'One or more requested fields are unavailable.' },
        { status: 403 }
      );
    }
    const fields = requestedIds
      ? ownedFields.filter((field) => requestedIds.includes(field.id))
      : ownedFields;
    if (fields.length === 0) {
      return NextResponse.json(
        { success: false, error: 'No accessible fields are available to optimize.' },
        { status: 404 }
      );
    }

    const replacePending = body.replacePending === true;
    const existingRows = await db.all<{
      id: string;
      field_id: string;
      source: string;
      status: string;
      scheduled_time: string | null;
      duration_minutes: number | null;
      water_volume_liters: number;
      data_origin: string | null;
      configuration_required: boolean;
      prediction_id: string | null;
      optimizer_slot_id: string | null;
      water_available_liters: number | null;
    }>(
      `SELECT id, field_id, source, status, scheduled_time, duration_minutes, water_volume_liters,
              data_origin, configuration_required, prediction_id, optimizer_slot_id, water_available_liters
       FROM irrigation_schedules
       WHERE farmer_id = ? AND status IN ('SCHEDULED', 'ACTIVE', 'RECOMMENDED')
       ORDER BY scheduled_time`,
      [farmer.id]
    );
    const schedulesForOptimizer = existingRows
      .filter((schedule) =>
        Boolean(schedule.scheduled_time && schedule.duration_minutes) &&
        !(replacePending && schedule.source === 'AI_OPTIMIZER' && schedule.status === 'RECOMMENDED')
      )
      .map((schedule) => ({
        scheduled_time: schedule.scheduled_time,
        duration_minutes: schedule.duration_minutes,
        water_volume_liters: schedule.water_volume_liters,
        status: schedule.status,
        data_origin: schedule.data_origin,
      }));

    // Reuse fresh cached weather (< 30 min) instead of forcing external weather HTTP calls on every click
    const weatherRefreshResults = await Promise.all(
      fields.map(async (field) => {
        try {
          await weatherClient.getForecastForField(field.id, false);
          return null;
        } catch (error) {
          console.warn(`[Irrigation Optimizer] Weather lookup failed for ${field.id}:`, error);
          return field.id;
        }
      })
    );

    const apiBase = process.env.SMART_IRRIGATION_API_URL || 'http://127.0.0.1:8000';
    let response: Response;
    try {
      response = await fetch(
        new URL('/api/v1/schedule/optimize/batch', apiBase),
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          cache: 'no-store',
          signal: AbortSignal.timeout(30000),
          body: JSON.stringify({
            field_ids: fields.map((field) => field.id),
            horizon_hours: horizonHours,
            water_available_liters: waterAvailableLiters,
            allow_unbudgeted: waterAvailableLiters === null,
            existing_schedules: schedulesForOptimizer,
            start_date: startDate,
            on_demand: onDemand,
            prediction_ids: onDemand && requestedIds ? { [requestedIds[0]]: predictionId } : undefined,
            operating_windows: Array.isArray(body.operatingWindows) ? body.operatingWindows : undefined,
            restricted_windows: Array.isArray(body.restrictedWindows) ? body.restrictedWindows : undefined,
          }),
        }
      );
    } catch (fetchError: any) {
      const isTimeout = fetchError?.name === 'TimeoutError' || fetchError?.name === 'AbortError';
      console.error(`[Irrigation Optimizer] Python service ${isTimeout ? 'timeout' : 'connection'} error:`, fetchError);
      return NextResponse.json(
        {
          success: false,
          error: isTimeout
            ? 'The Python schedule optimizer timed out before completing allocation. Please retry.'
            : 'Unable to reach the Python schedule optimizer service. Ensure smart_irrigation_api.py is running on port 8000.',
        },
        { status: isTimeout ? 504 : 503 }
      );
    }
    if (!response.headers.get('content-type')?.includes('application/json')) {
      console.error(`[Irrigation Optimizer] Python service returned non-JSON response (${response.status})`);
      return NextResponse.json(
        { success: false, error: 'The Python irrigation service returned an unexpected response.' },
        { status: 502 }
      );
    }
    const result = await response.json();
    if (!response.ok) {
      return NextResponse.json(
        { success: false, error: result.detail || 'Schedule optimization failed.' },
        { status: response.status >= 400 && response.status < 500 ? response.status : 502 }
      );
    }

    const plan = result.optimized_plan;
    const slots = Array.isArray(plan?.scheduled_slots) ? (plan.scheduled_slots as ScheduleSlot[]) : [];
    const plannedSlots = slots.filter(
      (slot) =>
        slot.status === 'RECOMMENDED' &&
        Boolean(slot.scheduled_time) &&
        typeof slot.duration_minutes === 'number' &&
        slot.duration_minutes > 0
    );
    const flowRateRequiredSlots = onDemand
      ? slots.filter(
          (slot) =>
            slot.status === 'FLOW_RATE_REQUIRED' &&
            Number.isFinite(slot.target_volume_liters) &&
            slot.target_volume_liters > 0
        )
      : [];
    const slotsToPersist = onDemand
      ? [...plannedSlots, ...flowRateRequiredSlots]
      : plannedSlots;
    const batchId = randomUUID();

    const persistence = await db.transaction(async (transaction) => {
      let cancelledCount = 0;
      if (replacePending && slotsToPersist.length > 0) {
        const cancelled = await transaction.run(
          `UPDATE irrigation_schedules
           SET status = 'CANCELLED', reason = ?, updated_at = CURRENT_TIMESTAMP
           WHERE farmer_id = ? AND source = 'AI_OPTIMIZER'
             AND status = 'RECOMMENDED'`,
          [`Superseded by optimizer run ${batchId}; no active or completed schedule was changed.`, farmer.id]
        );
        cancelledCount = cancelled.changes;
      }

      let insertedCount = 0;
      let updatedCount = 0;
      const touchedIds = new Set<string>();
      const touchedFieldIds = new Set<string>();
      const measuredFlowFieldIds = new Set<string>();
      for (const slot of slotsToPersist) {
        touchedFieldIds.add(slot.field_id);
        const slotKey = onDemand
          ? `on-demand:${slot.field_id}:${slot.slot_id}`
          : `optimizer:${slot.field_id}:${slot.slot_id}`;
        const id = `sched-opt-${randomUUID()}`;
        const config = onDemand
          ? await transaction.get<{
              flow_rate_liters_per_min: number | null;
              flow_rate_origin: string | null;
            }>(
              'SELECT flow_rate_liters_per_min, flow_rate_origin FROM fields WHERE id = ? AND farmer_id = ?',
              [slot.field_id, farmer.id]
            )
          : undefined;
        const measuredFlowRate =
          config?.flow_rate_origin === 'MEASURED' && Number(config.flow_rate_liters_per_min) > 0
            ? Number(config.flow_rate_liters_per_min)
            : null;
        if (measuredFlowRate !== null) {
          measuredFlowFieldIds.add(slot.field_id);
        }
        const configurationRequired = slot.status === 'FLOW_RATE_REQUIRED';
        const cycleExplanationJson =
          typeof slot.explanation_json === 'string'
            ? slot.explanation_json
            : slot.explanation_json
              ? JSON.stringify(slot.explanation_json)
              : null;

        // Check for existing active pending on-demand schedule (by slotKey OR legacy prediction-scoped slotKey)
        const existing = onDemand
          ? await transaction.get<{ id: string }>(
              `SELECT id FROM irrigation_schedules
               WHERE farmer_id = ? AND field_id = ? AND source = 'AI_ON_DEMAND'
                 AND status = 'RECOMMENDED'
                 AND (optimizer_slot_id = ? OR optimizer_slot_id LIKE ?)
               ORDER BY updated_at DESC LIMIT 1`,
              [farmer.id, slot.field_id, slotKey, `on-demand:${slot.field_id}:%:${slot.slot_id}`]
            )
          : undefined;

        if (existing) {
          const upd = await transaction.run(
            `UPDATE irrigation_schedules
             SET scheduled_time = ?,
                 duration_minutes = ?,
                 water_depth_mm = ?,
                 water_volume_liters = ?,
                 reason = ?,
                 prediction_id = ?,
                 optimizer_slot_id = ?,
                 prediction_action = ?,
                 current_soil_moisture_pct = ?,
                 predicted_soil_moisture_pct = ?,
                 expected_rainfall_mm = ?,
                 priority = ?,
                 data_origin = ?,
                 configuration_required = ?,
                 flow_rate_snapshot_lpm = ?,
                 water_available_liters = ?,
                 irrigation_method = ?,
                 cycle_group_id = ?,
                 cycle_index = ?,
                 total_cycles = ?,
                 soak_interval_minutes = ?,
                 explanation_json = ?,
                 updated_at = CURRENT_TIMESTAMP
             WHERE id = ? AND status = 'RECOMMENDED'`,
            [
              slot.scheduled_time || null,
              slot.duration_minutes || null,
              slot.target_depth_mm,
              slot.target_volume_liters,
              slot.reason,
              slot.prediction_id || null,
              slotKey,
              slot.prediction_action || null,
              slot.current_soil_moisture_pct ?? null,
              slot.predicted_soil_moisture_pct ?? null,
              slot.expected_rainfall_mm ?? null,
              slot.priority || 'LOW',
              slot.data_origin || 'UNVERIFIED',
              configurationRequired,
              measuredFlowRate,
              waterAvailableLiters,
              slot.irrigation_method || null,
              slot.cycle_group_id || null,
              slot.cycle_index ?? null,
              slot.total_cycles ?? null,
              slot.soak_interval_minutes ?? null,
              cycleExplanationJson,
              existing.id,
            ]
          );
          updatedCount += upd.changes;
          touchedIds.add(existing.id);
        } else {
          const insert = await transaction.run(
            `INSERT INTO irrigation_schedules (
               id, farmer_id, field_id, source, status, scheduled_time, duration_minutes,
               water_depth_mm, water_volume_liters, reason, prediction_id, optimizer_slot_id,
               prediction_action, current_soil_moisture_pct, predicted_soil_moisture_pct,
               expected_rainfall_mm, priority, data_origin, requires_confirmation,
               configuration_required, flow_rate_snapshot_lpm, water_available_liters,
               irrigation_method, cycle_group_id, cycle_index, total_cycles,
               soak_interval_minutes, explanation_json,
               created_at, updated_at
             )
             VALUES (?, ?, ?, ?, 'RECOMMENDED', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, TRUE, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
             ON CONFLICT (optimizer_slot_id)
             WHERE optimizer_slot_id IS NOT NULL AND status <> 'CANCELLED'
             DO UPDATE SET
               scheduled_time = excluded.scheduled_time,
               duration_minutes = excluded.duration_minutes,
               water_depth_mm = excluded.water_depth_mm,
               water_volume_liters = excluded.water_volume_liters,
               reason = excluded.reason,
               prediction_id = excluded.prediction_id,
               prediction_action = excluded.prediction_action,
               current_soil_moisture_pct = excluded.current_soil_moisture_pct,
               predicted_soil_moisture_pct = excluded.predicted_soil_moisture_pct,
               expected_rainfall_mm = excluded.expected_rainfall_mm,
               priority = excluded.priority,
               data_origin = excluded.data_origin,
               configuration_required = excluded.configuration_required,
               flow_rate_snapshot_lpm = excluded.flow_rate_snapshot_lpm,
               water_available_liters = excluded.water_available_liters,
               irrigation_method = excluded.irrigation_method,
               cycle_group_id = excluded.cycle_group_id,
               cycle_index = excluded.cycle_index,
               total_cycles = excluded.total_cycles,
               soak_interval_minutes = excluded.soak_interval_minutes,
               explanation_json = excluded.explanation_json,
               updated_at = CURRENT_TIMESTAMP
             WHERE irrigation_schedules.source IN ('AI_ON_DEMAND', 'AI_OPTIMIZER')
               AND irrigation_schedules.status = 'RECOMMENDED'`,
            [
              id,
              farmer.id,
              slot.field_id,
              onDemand ? 'AI_ON_DEMAND' : 'AI_OPTIMIZER',
              slot.scheduled_time || null,
              slot.duration_minutes || null,
              slot.target_depth_mm,
              slot.target_volume_liters,
              slot.reason,
              slot.prediction_id || null,
              slotKey,
              slot.prediction_action || null,
              slot.current_soil_moisture_pct ?? null,
              slot.predicted_soil_moisture_pct ?? null,
              slot.expected_rainfall_mm ?? null,
              slot.priority || 'LOW',
              slot.data_origin || 'UNVERIFIED',
              configurationRequired,
              measuredFlowRate,
              waterAvailableLiters,
              slot.irrigation_method || null,
              slot.cycle_group_id || null,
              slot.cycle_index ?? null,
              slot.total_cycles ?? null,
              slot.soak_interval_minutes ?? null,
              cycleExplanationJson,
            ]
          );
          insertedCount += insert.changes;
          touchedIds.add(id);
        }
      }

      if (onDemand && touchedFieldIds.size > 0) {
        for (const fid of Array.from(touchedFieldIds)) {
          const leftoverPending = await transaction.all<{ id: string; configuration_required: boolean }>(
            `SELECT id, configuration_required FROM irrigation_schedules
             WHERE farmer_id = ? AND field_id = ? AND source = 'AI_ON_DEMAND'
               AND status = 'RECOMMENDED'`,
            [farmer.id, fid]
          );
          for (const staleRow of leftoverPending) {
            if (!touchedIds.has(staleRow.id) && (measuredFlowFieldIds.has(fid) || !staleRow.configuration_required)) {
              const cancelled = await transaction.run(
                `UPDATE irrigation_schedules
                 SET status = 'CANCELLED',
                     reason = ?,
                     updated_at = CURRENT_TIMESTAMP
                 WHERE id = ?`,
                [`Superseded by updated on-demand schedule batch ${batchId}.`, staleRow.id]
              );
              cancelledCount += cancelled.changes;
            }
          }
        }
      }

      return { insertedCount, updatedCount, cancelledCount };
    });

    return NextResponse.json({
      success: true,
      batchId,
      horizonHours,
      waterAvailableLiters,
      onDemand,
      predictionId: onDemand ? predictionId : null,
      replacePending,
      ...persistence,
      weatherRefreshFailedFor: weatherRefreshResults.filter(Boolean),
      ...result,
    });
  } catch (error) {
    console.error('[/api/irrigation/optimize POST Error]:', error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : 'Schedule optimization failed.',
      },
      { status: 500 }
    );
  }
}
