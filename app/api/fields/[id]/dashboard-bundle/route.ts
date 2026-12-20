import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase as ensureDb } from '@/lib/db/init';
import { weatherClient } from '@/lib/weather/client';
import { evaluateRainSkip } from '@/lib/weather/rain-skip';
import { resolveFieldTelemetryState } from '@/lib/pipeline/telemetry-status';

export const dynamic = 'force-dynamic';

async function triggerSimulationCatchupIfAvailable(fieldId: string): Promise<boolean> {
  const apiBase = process.env.SMART_IRRIGATION_API_URL || 'http://127.0.0.1:8000';
  try {
    const res = await fetch(
      new URL(`/api/v1/simulation/tick?field_id=${encodeURIComponent(fieldId)}`, apiBase),
      { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(700) }
    );
    return res.ok;
  } catch {
    return false;
  }
}

export async function GET(
  _req: NextRequest,
  { params }: { params: { id: string } }
) {
  try {
    await ensureDb();
    const fieldId = params.id;
    if (!fieldId) {
      return NextResponse.json({ success: false, error: 'Field ID required' }, { status: 400 });
    }

    const field = await db.get<any>('SELECT * FROM fields WHERE id = ? LIMIT 1', [fieldId]);
    if (!field) {
      return NextResponse.json({ success: false, error: 'Field not found' }, { status: 404 });
    }

    let [telemetryRows, dailyTrendRows, scheduleRows, cropHealthRow, currentReadingRow, sensorRow, weatherSummary] = await Promise.all([
      db.all<any>(
        `SELECT * FROM telemetry_history
         WHERE field_id = ? AND sensor_id = ?
           AND data_origin IN ('SIMULATED', 'LIVE_INGEST', 'DEMO_RESTORED', 'DEMO_SIMULATED')
           AND is_interpolated = FALSE AND flagged_anomaly = FALSE
         ORDER BY timestamp DESC LIMIT 50`,
        [fieldId, field.sensor_id]
      ),
      db.all<any>(
        `SELECT SUBSTR(CAST(timestamp AS TEXT), 1, 10) AS day_key,
                AVG(soil_moisture_pct) AS avg_moisture_pct,
                AVG(soil_temp_c) AS avg_temp_c,
                MAX(CASE WHEN pump_state = 'ON' THEN 1 ELSE 0 END) AS pump_on,
                COUNT(*) AS reading_count
         FROM telemetry_history
         WHERE field_id = ? AND sensor_id = ?
           AND data_origin IN ('SIMULATED', 'LIVE_INGEST', 'DEMO_RESTORED', 'DEMO_SIMULATED')
           AND is_interpolated = FALSE AND flagged_anomaly = FALSE
         GROUP BY SUBSTR(CAST(timestamp AS TEXT), 1, 10)
         ORDER BY day_key DESC
         LIMIT 7`,
        [fieldId, field.sensor_id]
      ),
      db.all<any>(
        'SELECT * FROM irrigation_schedules WHERE field_id = ? ORDER BY scheduled_time DESC LIMIT 20',
        [fieldId]
      ),
      db.get<any>(
        'SELECT * FROM crop_health_predictions WHERE field_id = ? ORDER BY created_at DESC LIMIT 1',
        [fieldId]
      ),
      db.get<any>(
        'SELECT * FROM current_reading WHERE field_id = ? AND sensor_id = ?',
        [fieldId, field.sensor_id]
      ),
      field.sensor_id
        ? db.get<any>('SELECT * FROM sensors WHERE id = ?', [String(field.sensor_id).trim().toUpperCase()])
        : Promise.resolve(null),
      weatherClient.resolveFieldWeatherSummary(fieldId),
    ]);

    let resolved = await resolveFieldTelemetryState(field, sensorRow, currentReadingRow);
    const isHardwareSensor =
      String(sensorRow?.data_source || '').toUpperCase() === 'HARDWARE' ||
      sensorRow?.simulation_enabled === false ||
      sensorRow?.simulation_enabled === 0;
    if (
      !isHardwareSensor &&
      resolved.telemetryHealth.sensorRegistered &&
      resolved.telemetryHealth.sensorAssignedToField &&
      resolved.telemetryHealth.syncStatus !== 'SIMULATED_ACTIVE' &&
      resolved.telemetryHealth.syncStatus !== 'CONNECTED'
    ) {
      const triggered = await triggerSimulationCatchupIfAvailable(fieldId);
      if (triggered) {
        [telemetryRows, currentReadingRow, sensorRow] = await Promise.all([
          db.all<any>(
            `SELECT * FROM telemetry_history
             WHERE field_id = ? AND sensor_id = ?
               AND data_origin IN ('SIMULATED', 'LIVE_INGEST', 'DEMO_RESTORED', 'DEMO_SIMULATED')
               AND is_interpolated = FALSE AND flagged_anomaly = FALSE
             ORDER BY timestamp DESC LIMIT 50`,
            [fieldId, field.sensor_id]
          ),
          db.get<any>(
            'SELECT * FROM current_reading WHERE field_id = ? AND sensor_id = ?',
            [fieldId, field.sensor_id]
          ),
          field.sensor_id
            ? db.get<any>('SELECT * FROM sensors WHERE id = ?', [String(field.sensor_id).trim().toUpperCase()])
            : Promise.resolve(null),
        ]);
        resolved = await resolveFieldTelemetryState(field, sensorRow, currentReadingRow);
      }
    }

    const telemetry = (telemetryRows || []).reverse().map((row) => ({
      id: row.id,
      timestamp: row.timestamp,
      soilMoisturePct: Number(row.soil_moisture_pct),
      soilTempC: Number(row.soil_temp_c),
      batteryPct: row.battery_pct !== null && row.battery_pct !== undefined ? Number(row.battery_pct) : null,
      batteryVoltage: row.battery_voltage !== null && row.battery_voltage !== undefined ? Number(row.battery_voltage) : null,
      ambientTempC: row.ambient_temp_c !== null && row.ambient_temp_c !== undefined ? Number(row.ambient_temp_c) : null,
      ambientHumidityPct: row.ambient_humidity_pct !== null && row.ambient_humidity_pct !== undefined ? Number(row.ambient_humidity_pct) : null,
      windSpeedKmh: row.wind_speed_kmh !== null && row.wind_speed_kmh !== undefined ? Number(row.wind_speed_kmh) : null,
      rainfallMm: row.rainfall_mm !== null && row.rainfall_mm !== undefined ? Number(row.rainfall_mm) : null,
      pumpState: row.pump_state,
      isInterpolated: Boolean(row.is_interpolated),
      dataOrigin: row.data_origin,
      dataSource: row.data_source || (row.data_origin === 'SIMULATED' ? 'SIMULATED' : 'HARDWARE'),
      validationStatus: row.validation_status || null,
    }));

    const { sensor, currentReading, telemetryHealth } = resolved;
    const { weather, weatherDiagnostic } = weatherSummary;
    let rainSkip = null;
    if (weather) {
      try {
        rainSkip = await evaluateRainSkip(fieldId);
      } catch (error: any) {
        console.warn(`[Dashboard Bundle] Rain-skip advisory notice for ${fieldId}:`, error?.message || error);
      }
    }

    const dailyTrend = (dailyTrendRows || [])
      .filter((row) => row.day_key && Number.isFinite(Number(row.avg_moisture_pct)))
      .reverse()
      .map((row) => ({
        dayKey: String(row.day_key),
        moisturePct: parseFloat(Number(row.avg_moisture_pct).toFixed(1)),
        tempC: Number.isFinite(Number(row.avg_temp_c))
          ? parseFloat(Number(row.avg_temp_c).toFixed(1))
          : 0,
        pumpOn: Number(row.pump_on) === 1 || row.pump_on === true,
        readingCount: Number(row.reading_count || 0),
      }));

    return NextResponse.json({
      success: true,
      data: {
        field,
        sensor,
        telemetryHealth,
        telemetry,
        dailyTrend,
        latestTelemetry: currentReading
          ? {
              soilMoisturePct: Number(currentReading.soil_moisture_pct),
              soilTempC: Number(currentReading.soil_temp_c),
              batteryPct: currentReading.battery_pct ?? null,
              batteryVoltage: currentReading.battery_voltage ?? null,
              pumpStatus: currentReading.pump_state,
            }
          : null,
        currentReading,
        schedules: scheduleRows || [],
        rainSkip,
        weather,
        weatherDiagnostic,
        cropHealth: cropHealthRow || null,
        timestamp: Date.now(),
      },
    });
  } catch (error: any) {
    console.error('[/api/fields/[id]/dashboard-bundle Error]:', error);
    return NextResponse.json(
      { success: false, error: error.message || 'Failed to fetch dashboard bundle' },
      { status: 500 }
    );
  }
}
