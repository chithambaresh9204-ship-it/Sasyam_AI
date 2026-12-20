import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { SOIL_PROFILES, CONFIG } from '@/lib/config';
import { weatherClient } from '@/lib/weather/client';
import { evaluateRainSkip } from '@/lib/weather/rain-skip';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';
import { resolveFieldTelemetryState } from '@/lib/pipeline/telemetry-status';
import { generateSensorDeviceToken } from '@/lib/pipeline/device-auth';
import {
  normalizeCropStage,
  resolveSupportedCropType,
  resolveSupportedSoilType,
} from '@/lib/validation/field';
import { IRRIGATION_METHOD_IDS, isValidIrrigationMethodId, type IrrigationMethodId } from '@/lib/agronomy/irrigation-methods';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// GET /api/fields/:id - Field Detail with latest state, weather & rain-skip
export async function GET(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await ensureDb();
    const { id } = params;

    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Valid session required' }, { status: 401 });
    }

    // Role-Based Access Control check (VIEW level)
    const perm = await checkFieldAccess(farmer.id, id, 'VIEW');
    if (!perm.allowed) {
      return NextResponse.json({ success: false, error: perm.error || 'Forbidden' }, { status: 403 });
    }

    const field = await db.get<any>(
      `SELECT f.*, fm.name as farmer_name, fm.phone as farmer_phone, fm.email as farmer_email
       FROM fields f
       LEFT JOIN farmers fm ON f.farmer_id = fm.id
       WHERE f.id = ?`,
      [id]
    );

    if (!field) {
      return NextResponse.json({ success: false, error: `Field '${id}' not found` }, { status: 404 });
    }

    // Latest sensor reading & sensor metadata
    const [currentReadingRow, sensorRow] = await Promise.all([
      db.get('SELECT * FROM current_reading WHERE sensor_id = ? AND field_id = ?', [field.sensor_id, field.id]),
      field.sensor_id
        ? db.get('SELECT * FROM sensors WHERE id = ?', [String(field.sensor_id).trim().toUpperCase()])
        : Promise.resolve(null),
    ]);

    const { sensor, currentReading, telemetryHealth } = await resolveFieldTelemetryState(
      field,
      sensorRow,
      currentReadingRow
    );

    const { weather, weatherDiagnostic } = await weatherClient.resolveFieldWeatherSummary(id);

    // Downstream Rain-Skip evaluation
    let rainSkip = null;
    try {
      rainSkip = await evaluateRainSkip(id);
    } catch (e: any) {
      console.warn(`[Field Detail] Rain-skip evaluation warning for ${id}:`, e.message);
    }

    return NextResponse.json({
      success: true,
      data: {
        field,
        currentReading,
        sensor,
        telemetryHealth,
        weather,
        weatherDiagnostic,
        rainSkip,
      },
    });
  } catch (error: any) {
    console.error(`[API /api/fields/${params.id} GET] Error:`, error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

// PATCH /api/fields/:id - Update crop stage, sensor reassignment, area, etc.
export async function PATCH(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await ensureDb();
    const { id } = params;

    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Valid session required' }, { status: 401 });
    }

    // Role-Based Access Control check (OPERATE level: OWNER & MANAGER allowed, VIEWER denied)
    const perm = await checkFieldAccess(farmer.id, id, 'OPERATE');
    if (!perm.allowed) {
      return NextResponse.json({ success: false, error: perm.error || 'Forbidden' }, { status: 403 });
    }

    const body = await req.json();

    const existingField = await db.get<any>('SELECT * FROM fields WHERE id = ?', [id]);
    if (!existingField) {
      return NextResponse.json({ success: false, error: `Field '${id}' not found` }, { status: 404 });
    }

    const updates: string[] = [];
    const values: any[] = [];
    let agronomyChanged = false;
    let methodMetadataChanged = false;

    let effectiveCropType = String(existingField.crop_type || '');
    let effectiveCropStage = String(existingField.crop_stage || '');
    let effectiveSoilType = String(existingField.soil_type || '');
    let effectiveAreaAcres = Number(existingField.area_acres || 0);

    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || body.name.trim().length < 2) {
        return NextResponse.json(
          { success: false, error: 'Field name must be at least 2 characters' },
          { status: 400 }
        );
      }
      updates.push('name = ?');
      values.push(body.name.trim());
    }

    if (body.cropType !== undefined) {
      const resolvedCrop = resolveSupportedCropType(body.cropType);
      if (!resolvedCrop) {
        return NextResponse.json(
          { success: false, error: `Unsupported crop type '${body.cropType}'` },
          { status: 400 }
        );
      }
      if (resolvedCrop !== existingField.crop_type) {
        agronomyChanged = true;
      }
      effectiveCropType = resolvedCrop;
      updates.push('crop_type = ?');
      values.push(resolvedCrop);
    }

    if (body.cropStage !== undefined) {
      const stageNorm = normalizeCropStage(body.cropStage);
      if (stageNorm.resolution === 'unknown') {
        return NextResponse.json(
          { success: false, error: stageNorm.warning || `Unsupported crop stage '${body.cropStage}'` },
          { status: 400 }
        );
      }
      if (stageNorm.storageStage !== existingField.crop_stage) {
        agronomyChanged = true;
      }
      effectiveCropStage = stageNorm.storageStage;
      updates.push('crop_stage = ?');
      values.push(stageNorm.storageStage);
    }

    if (body.soilType !== undefined) {
      const resolvedSoil = resolveSupportedSoilType(body.soilType);
      const profile = resolvedSoil ? SOIL_PROFILES[resolvedSoil] : null;
      if (!profile) {
        return NextResponse.json(
          { success: false, error: `Unsupported soil type '${body.soilType}'` },
          { status: 400 }
        );
      }
      if (profile.name !== existingField.soil_type) {
        agronomyChanged = true;
      }
      effectiveSoilType = profile.name;
      updates.push('soil_type = ?', 'field_capacity_pct = ?', 'wilting_point_pct = ?');
      values.push(profile.name, profile.fieldCapacityPct, profile.wiltingPointPct);
    }

    if (body.areaAcres !== undefined) {
      const area = parseFloat(body.areaAcres);
      if (isNaN(area) || area < CONFIG.FIELD_RULES.AREA_MIN || area > CONFIG.FIELD_RULES.AREA_MAX) {
        return NextResponse.json(
          { success: false, error: `Area must be between ${CONFIG.FIELD_RULES.AREA_MIN} and ${CONFIG.FIELD_RULES.AREA_MAX} acres` },
          { status: 400 }
        );
      }
      const roundedArea = Number(area.toFixed(2));
      if (Math.abs(roundedArea - Number(existingField.area_acres || 0)) > 0.001) {
        agronomyChanged = true;
      }
      effectiveAreaAcres = roundedArea;
      updates.push('area_acres = ?');
      values.push(roundedArea);
    }

    // Concurrency & context guard for irrigation method updates
    if (body.expectedMethodUpdatedAt !== undefined) {
      const existingIso = existingField.irrigation_method_updated_at
        ? new Date(existingField.irrigation_method_updated_at).toISOString()
        : null;
      const expectedIso = body.expectedMethodUpdatedAt
        ? new Date(body.expectedMethodUpdatedAt).toISOString()
        : null;
      if (existingIso !== expectedIso) {
        return NextResponse.json(
          {
            success: false,
            error: 'Irrigation method state was updated elsewhere. Refresh field details before saving.',
          },
          { status: 409 }
        );
      }
    }

    if (body.recommendationContext && typeof body.recommendationContext === 'object') {
      const ctx = body.recommendationContext;
      const ctxCrop = ctx.cropType ? resolveSupportedCropType(ctx.cropType) : effectiveCropType;
      const ctxSoil = ctx.soilType ? resolveSupportedSoilType(ctx.soilType) : effectiveSoilType;
      const ctxStage = ctx.cropStage ? normalizeCropStage(ctx.cropStage).storageStage : effectiveCropStage;
      const ctxArea = ctx.areaAcres !== undefined ? Number(Number(ctx.areaAcres).toFixed(2)) : Number(effectiveAreaAcres.toFixed(2));
      if (
        ctxCrop !== effectiveCropType ||
        ctxSoil !== effectiveSoilType ||
        ctxStage !== effectiveCropStage ||
        Math.abs(ctxArea - Number(effectiveAreaAcres.toFixed(2))) > 0.01
      ) {
        return NextResponse.json(
          {
            success: false,
            error: 'Recommendation was computed for outdated field details. Please refresh the recommendation.',
          },
          { status: 409 }
        );
      }
    }

    let nextRecommendation: IrrigationMethodId | null = existingField.irrigation_method_recommendation || null;

    if (body.irrigationMethodRecommendation !== undefined) {
      if (body.irrigationMethodRecommendation === null || String(body.irrigationMethodRecommendation).trim() === '') {
        nextRecommendation = null;
        updates.push('irrigation_method_recommendation = ?');
        values.push(null);
        methodMetadataChanged = true;
      } else {
        const candidate = String(body.irrigationMethodRecommendation).trim().toLowerCase();
        if (!isValidIrrigationMethodId(candidate)) {
          return NextResponse.json(
            {
              success: false,
              error: `Invalid recommended irrigation method '${body.irrigationMethodRecommendation}'. Supported methods: ${IRRIGATION_METHOD_IDS.join(', ')}`,
            },
            { status: 400 }
          );
        }
        nextRecommendation = candidate;
        updates.push('irrigation_method_recommendation = ?');
        values.push(candidate);
        methodMetadataChanged = true;
      }
    }

    if (body.irrigationMethod !== undefined || body.irrigationMethodConfirmed !== undefined) {
      if (body.irrigationMethodConfirmed === true) {
        const rawMethod =
          typeof body.irrigationMethod === 'string' ? body.irrigationMethod.trim().toLowerCase() : '';
        if (!isValidIrrigationMethodId(rawMethod)) {
          return NextResponse.json(
            {
              success: false,
              error: `Valid canonical irrigation method required to confirm selection. Supported methods: ${IRRIGATION_METHOD_IDS.join(', ')}`,
            },
            { status: 400 }
          );
        }
        const rawSource =
          typeof body.irrigationMethodSource === 'string'
            ? body.irrigationMethodSource.trim().toUpperCase()
            : '';
        const source =
          rawSource === 'FARMER_SELECTED'
            ? 'FARMER_SELECTED'
            : rawSource === 'AI_RECOMMENDED' && nextRecommendation === rawMethod
              ? 'AI_RECOMMENDED'
              : nextRecommendation && rawMethod === nextRecommendation
                ? 'AI_RECOMMENDED'
                : 'FARMER_SELECTED';

        updates.push(
          'irrigation_method = ?',
          'irrigation_method_confirmed = ?',
          'irrigation_method_source = ?'
        );
        values.push(rawMethod, db.toBool(true), source);
        methodMetadataChanged = true;
      } else if (body.irrigationMethodConfirmed === false && (body.irrigationMethod === null || body.irrigationMethod === undefined)) {
        updates.push(
          'irrigation_method = ?',
          'irrigation_method_confirmed = ?',
          'irrigation_method_source = ?'
        );
        values.push(null, db.toBool(false), null);
        methodMetadataChanged = true;
      } else if (body.irrigationMethod !== undefined && body.irrigationMethod !== null) {
        return NextResponse.json(
          {
            success: false,
            error: 'Farmer must explicitly confirm the irrigation method (irrigationMethodConfirmed: true) before saving a confirmed method.',
          },
          { status: 400 }
        );
      }
    }

    if (methodMetadataChanged) {
      updates.push('irrigation_method_updated_at = ?');
      values.push(new Date().toISOString());
    }

    if (body.flowRateLitersPerMinute !== undefined) {
      const ownerPermission = await checkFieldAccess(farmer.id, id, 'ADMIN');
      if (!ownerPermission.allowed) {
        return NextResponse.json(
          { success: false, error: 'Only the field owner can configure the measured flow rate' },
          { status: 403 }
        );
      }
      if (body.flowRateLitersPerMinute === null || body.flowRateLitersPerMinute === '') {
        updates.push('flow_rate_liters_per_min = ?', 'flow_rate_origin = ?');
        values.push(null, null);
      } else {
        const flowRate = Number(body.flowRateLitersPerMinute);
        const roundedFlowRate = Math.round(flowRate * 100) / 100;
        if (
          !Number.isFinite(flowRate) ||
          flowRate <= 0 ||
          flowRate > 50000 ||
          Math.abs(flowRate - roundedFlowRate) > 1e-8
        ) {
          return NextResponse.json(
            { success: false, error: 'Actual measured flow rate must be between 0.01 and 50,000 L/min (with at most two decimal places).' },
            { status: 400 }
          );
        }

        // Guard against accidentally submitting a predicted irrigation water volume as pump flow rate
        const latestPred = await db.get<{ recommendation_json: string }>(
          'SELECT recommendation_json FROM irrigation_predictions WHERE field_id = ? ORDER BY created_at DESC LIMIT 1',
          [id]
        );
        if (latestPred?.recommendation_json) {
          try {
            const parsed = JSON.parse(latestPred.recommendation_json);
            const predictedVolume = Number(parsed?.recommendedVolumeLiters);
            if (
              Number.isFinite(predictedVolume) &&
              predictedVolume >= 1000 &&
              Math.abs(flowRate - predictedVolume) < 1
            ) {
              return NextResponse.json(
                {
                  success: false,
                  error: `Rejected: ${flowRate.toLocaleString()} matches the predicted irrigation water volume (${predictedVolume.toLocaleString()} L), not a pump discharge rate. Enter the actual measured flow rate in L/min.`,
                },
                { status: 400 }
              );
            }
          } catch {
            // ignore JSON parse warning
          }
        }

        updates.push('flow_rate_liters_per_min = ?', 'flow_rate_origin = ?');
        values.push(roundedFlowRate, 'MEASURED');
      }
    }

    let provisionedCredentials: {
      sensorId: string;
      deviceToken: string;
      prefix: string;
      createdAt: string;
      oneTimeNotice: string;
    } | null = null;

    if (body.sensorId && typeof body.sensorId === 'string') {
      const uppercaseSensor = body.sensorId.trim().toUpperCase();
      if (uppercaseSensor !== existingField.sensor_id) {
        const assignedSensor = await db.get<{ field_id: string }>(
          'SELECT field_id FROM sensors WHERE id = ?',
          [uppercaseSensor]
        );
        if (assignedSensor && assignedSensor.field_id && assignedSensor.field_id !== id) {
          return NextResponse.json(
            { success: false, error: `Sensor '${uppercaseSensor}' is already assigned to field '${assignedSensor.field_id}'` },
            { status: 409 }
          );
        }

        if (!assignedSensor) {
          const deviceCredential = generateSensorDeviceToken(uppercaseSensor);
          await db.run(
            `INSERT INTO sensors (
               id, field_id, model, battery_pct, last_seen, status,
               device_token, device_token_hash, device_token_prefix, device_token_created_at, created_at
             ) VALUES (?, ?, 'Sasyam-Node-v2', 100.0, NULL, 'OFFLINE', NULL, ?, ?, ?, datetime('now'))`,
            [
              uppercaseSensor,
              id,
              deviceCredential.tokenHash,
              deviceCredential.tokenPrefix,
              deviceCredential.createdAt,
            ]
          );
          provisionedCredentials = {
            sensorId: deviceCredential.sensorId,
            deviceToken: deviceCredential.deviceToken,
            prefix: deviceCredential.tokenPrefix,
            createdAt: deviceCredential.createdAt,
            oneTimeNotice: 'Store this device token securely; it is shown only once at provisioning time.',
          };
        } else {
          await db.run('UPDATE sensors SET field_id = ? WHERE id = ?', [id, uppercaseSensor]);
        }

        updates.push('sensor_id = ?');
        values.push(uppercaseSensor);
      }
    }

    if (updates.length === 0) {
      return NextResponse.json({
        success: true,
        message: 'No fields to update',
        data: existingField,
        recommendationOutdated: false,
      });
    }

    updates.push("updated_at = datetime('now')");
    values.push(id);

    await db.run(`UPDATE fields SET ${updates.join(', ')} WHERE id = ?`, values);
    const updated = await db.get('SELECT * FROM fields WHERE id = ?', [id]);
    const recommendationOutdated =
      agronomyChanged &&
      !methodMetadataChanged &&
      Boolean(existingField.irrigation_method_recommendation || existingField.irrigation_method_confirmed);

    return NextResponse.json({
      success: true,
      message: 'Field updated successfully',
      data: updated,
      ...(provisionedCredentials ? { deviceCredentials: provisionedCredentials } : {}),
      recommendationOutdated,
    });
  } catch (error: any) {
    console.error(`[API /api/fields/${params.id} PATCH] Error:`, error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

// DELETE /api/fields/:id - Decommission a field
export async function DELETE(req: NextRequest, { params }: { params: { id: string } }) {
  try {
    await ensureDb();
    const { id } = params;

    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Valid session required' }, { status: 401 });
    }

    // Role-Based Access Control check (ADMIN level - only field OWNER can decommission)
    const perm = await checkFieldAccess(farmer.id, id, 'ADMIN');
    if (!perm.allowed) {
      return NextResponse.json({ success: false, error: perm.error || 'Forbidden: Only field owner can decommission' }, { status: 403 });
    }

    const existingField = await db.get<any>('SELECT * FROM fields WHERE id = ?', [id]);
    if (!existingField) {
      return NextResponse.json({ success: false, error: `Field '${id}' not found` }, { status: 404 });
    }

    await db.run('UPDATE sensors SET field_id = NULL WHERE field_id = ?', [id]);
    await db.run('DELETE FROM fields WHERE id = ?', [id]);

    return NextResponse.json({
      success: true,
      message: `Field '${id}' (${existingField.name}) decommissioned successfully`,
    });
  } catch (error: any) {
    console.error(`[API /api/fields/${params.id} DELETE] Error:`, error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
