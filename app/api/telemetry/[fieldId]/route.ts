import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { interpolateTelemetryPoints, TelemetryPoint } from '@/lib/pipeline/normalizer';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// GET /api/telemetry/:fieldId - Time-Series Query with optional linear interpolation
export async function GET(req: NextRequest, { params }: { params: { fieldId: string } }) {
  try {
    await ensureDb();
    const { fieldId } = params;
    const { searchParams } = new URL(req.url);

    const hours = Math.min(720, Math.max(1, parseInt(searchParams.get('hours') || '168', 10))); // Default 7 days
    const shouldInterpolate = searchParams.get('interpolate') === 'true';

    // Fetch field to get assigned sensor and soil thresholds
    const field = await db.get<any>('SELECT * FROM fields WHERE id = ?', [fieldId]);
    if (!field) {
      return NextResponse.json({ success: false, error: `Field '${fieldId}' not found` }, { status: 404 });
    }

    const cutoffIso = new Date(Date.now() - hours * 60 * 60 * 1000).toISOString();

    const rawRows = await db.all<any>(
      `SELECT 
         id,
         timestamp,
         soil_moisture_pct as soilMoisturePct,
         soil_temp_c as soilTempC,
         battery_pct as batteryPct,
         battery_voltage as batteryVoltage,
         pump_state as pumpState,
         is_interpolated as isInterpolated,
         flagged_anomaly as flaggedAnomaly,
         anomaly_reason as anomalyReason,
         data_origin as dataOrigin
       FROM telemetry_history
       WHERE field_id = ? AND sensor_id = ? AND timestamp >= ?
       ORDER BY timestamp ASC`,
      [fieldId, field.sensor_id, cutoffIso]
    );

    let telemetryPoints: TelemetryPoint[] = rawRows.map((row: any) => {
      const rawBat = row.batterypct ?? row.batteryPct;
      const rawVolt = row.batteryvoltage ?? row.batteryVoltage;
      return {
        id: row.id,
        timestamp: row.timestamp,
        soilMoisturePct: Number(row.soilmoisturepct ?? row.soilMoisturePct),
        soilTempC: Number(row.soiltempc ?? row.soilTempC),
        batteryPct: rawBat !== null && rawBat !== undefined ? Number(rawBat) : null,
        batteryVoltage: rawVolt !== null && rawVolt !== undefined ? Number(rawVolt) : null,
        pumpState: row.pumpstate ?? row.pumpState,
        isInterpolated: Boolean(row.isinterpolated ?? row.isInterpolated),
        flaggedAnomaly: Boolean(row.flaggedanomaly ?? row.flaggedAnomaly),
        anomalyReason: row.anomalyreason ?? row.anomalyReason,
        dataOrigin: row.dataorigin ?? row.dataOrigin,
      };
    });

    // Apply linear interpolation for chart continuity if requested (Section 5.1)
    if (shouldInterpolate && telemetryPoints.length > 1) {
      telemetryPoints = interpolateTelemetryPoints(telemetryPoints);
    }

    return NextResponse.json({
      success: true,
      fieldId,
      sensorId: field.sensor_id,
      fieldCapacityPct: field.field_capacity_pct,
      wiltingPointPct: field.wilting_point_pct,
      hoursRequested: hours,
      interpolated: shouldInterpolate,
      count: telemetryPoints.length,
      data: telemetryPoints,
    });
  } catch (error: any) {
    console.error(`[API /api/telemetry/${params.fieldId} GET] Error:`, error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

