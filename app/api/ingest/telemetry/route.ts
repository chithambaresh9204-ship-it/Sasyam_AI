import { NextRequest, NextResponse } from 'next/server';
import { ingestionQueue } from '@/lib/pipeline/queue';
import { initDatabase } from '@/lib/db/init';
import { CONFIG } from '@/lib/config';
import { authenticateIngestionItem } from '@/lib/pipeline/device-auth';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// POST /api/ingest/telemetry
// Section 2.3: Returns 202 Accepted and writes to an ingestion queue
export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const payload = await req.json();

    // Preliminary synchronous validation to reject and log malformed shapes immediately
    if (!payload || typeof payload !== 'object') {
      return NextResponse.json(
        {
          success: false,
          error: 'Invalid payload: JSON body required',
          code: 'SCHEMA_ERROR',
        },
        { status: 400 }
      );
    }

    const headerToken = req.headers.get('x-device-token');
    const normalizedInput =
      headerToken && !payload.deviceToken && !payload.device_token
        ? { ...payload, deviceToken: headerToken }
        : payload;

    const sensorId = normalizedInput.sensorId ?? normalizedInput.sensor_id;
    const fieldId = normalizedInput.fieldId ?? normalizedInput.field_id;
    const soilMoisturePct = Number(normalizedInput.soilMoisturePct ?? normalizedInput.soil_moisture_pct ?? normalizedInput.moisture);
    const batteryPct = Number(normalizedInput.batteryPct ?? normalizedInput.battery_pct);
    const soilTempC = Number(normalizedInput.soilTempC ?? normalizedInput.soil_temp_c ?? normalizedInput.temperature);

    if (!sensorId || !fieldId) {
      return NextResponse.json(
        {
          success: false,
          error: 'sensorId and fieldId are required fields',
          code: 'SCHEMA_ERROR',
        },
        { status: 400 }
      );
    }

    // Fail-closed device credential and sensor-to-field binding verification
    const deviceAuth = await authenticateIngestionItem(normalizedInput, headerToken);
    if (!deviceAuth.authenticated) {
      return NextResponse.json(
        {
          success: false,
          error: deviceAuth.detail,
          code: deviceAuth.reasonCode,
        },
        { status: deviceAuth.statusCode }
      );
    }

    // Check physical bounds to prevent malformed telemetry from polluting the buffer
    const { SOIL_MOISTURE_MIN, SOIL_MOISTURE_MAX, SOIL_TEMP_MIN, SOIL_TEMP_MAX, BATTERY_MIN, BATTERY_MAX } =
      CONFIG.BOUNDS;

    if (
      Number.isFinite(soilMoisturePct) &&
      (soilMoisturePct < SOIL_MOISTURE_MIN || soilMoisturePct > SOIL_MOISTURE_MAX)
    ) {
      ingestionQueue.enqueue(normalizedInput, 'rest');
      return NextResponse.json(
        {
          success: false,
          error: `soilMoisturePct ${soilMoisturePct}% violates physical bounds [${SOIL_MOISTURE_MIN}, ${SOIL_MOISTURE_MAX}]`,
          code: 'BOUNDS_EXCEEDED',
        },
        { status: 422 }
      );
    }

    if (
      (normalizedInput.batteryPct !== undefined || normalizedInput.battery_pct !== undefined) &&
      Number.isFinite(batteryPct) &&
      (batteryPct < BATTERY_MIN || batteryPct > BATTERY_MAX)
    ) {
      ingestionQueue.enqueue(normalizedInput, 'rest');
      return NextResponse.json(
        {
          success: false,
          error: `batteryPct ${batteryPct}% violates physical bounds [${BATTERY_MIN}, ${BATTERY_MAX}]`,
          code: 'BOUNDS_EXCEEDED',
        },
        { status: 422 }
      );
    }

    if (
      Number.isFinite(soilTempC) &&
      (soilTempC < SOIL_TEMP_MIN || soilTempC > SOIL_TEMP_MAX)
    ) {
      ingestionQueue.enqueue(normalizedInput, 'rest');
      return NextResponse.json(
        {
          success: false,
          error: `soilTempC ${soilTempC}°C violates physical bounds [${SOIL_TEMP_MIN}, ${SOIL_TEMP_MAX}]`,
          code: 'BOUNDS_EXCEEDED',
        },
        { status: 422 }
      );
    }

    // Write to Ingestion Queue (Section 2.3)
    const receipt = ingestionQueue.enqueue(normalizedInput, 'rest');

    return NextResponse.json(
      {
        success: true,
        message: 'Telemetry packet accepted for asynchronous normalization and storage',
        receipt,
      },
      { status: 202 }
    );
  } catch (error: any) {
    console.error('[API /api/ingest/telemetry POST] Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

