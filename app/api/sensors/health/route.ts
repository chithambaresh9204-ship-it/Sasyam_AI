import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { calculateSensorHealth } from '@/lib/pipeline/normalizer';
import { getSimulatedThresholds } from '@/lib/pipeline/telemetry-status';
import { evaluateSensorOfflineAlerts } from '@/lib/notifications/alert-engine';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// GET /api/sensors/health - System-wide sensor staleness & health check (Section 2.5 & 5.1)
export async function GET(req: NextRequest) {
  try {
    await ensureDb();

    const sensors = await db.all<any>(`
      SELECT 
        s.id as sensor_id,
        s.field_id,
        s.model,
        s.battery_pct,
        s.last_seen,
        s.reporting_interval_min,
        s.status as recorded_status,
        f.name as field_name,
        cr.soil_moisture_pct,
        cr.soil_temp_c,
        cr.timestamp as last_reading_time,
        cr.data_origin
      FROM sensors s
      LEFT JOIN fields f ON s.field_id = f.id
      LEFT JOIN current_reading cr ON s.id = cr.sensor_id AND s.field_id = cr.field_id
    `);

    const updatedSensors = [];

    const simThresholds = getSimulatedThresholds();
    for (const s of sensors) {
      const isSimulated = String(s.data_origin || '').toUpperCase() === 'SIMULATED';
      const effectiveInterval = isSimulated
        ? Math.max(Number(s.reporting_interval_min || 0), Math.ceil(simThresholds.staleMinutes / 2))
        : s.reporting_interval_min;
      const readingHealth = calculateSensorHealth(s.last_reading_time, effectiveInterval);
      const lastTelemetrySeen =
        s.data_origin === 'LIVE_INGEST' || s.data_origin === 'SIMULATED'
          ? s.last_reading_time || s.last_seen
          : s.last_seen;
      const sensorHealth = calculateSensorHealth(lastTelemetrySeen, effectiveInterval);
      const computedSensorStatus =
        sensorHealth.status === 'FRESH'
          ? isSimulated
            ? 'SIMULATED_ACTIVE'
            : 'ONLINE'
          : sensorHealth.status;

      // Update in DB if state changed
      if (s.recorded_status !== computedSensorStatus) {
        await db.run('UPDATE sensors SET status = ? WHERE id = ?', [computedSensorStatus, s.sensor_id]);
      }

      if (s.last_reading_time) {
        await db.run(
          `UPDATE current_reading SET 
             age_minutes = ?,
             is_stale = ?,
             status = ?,
             updated_at = datetime('now')
           WHERE sensor_id = ?`,
          [readingHealth.ageMinutes, db.toBool(readingHealth.isStale), readingHealth.status, s.sensor_id]
        );
      }

      updatedSensors.push({
        sensorId: s.sensor_id,
        fieldId: s.field_id,
        fieldName: s.field_name,
        batteryPct: s.battery_pct,
        lastSeen: s.last_seen || s.last_reading_time,
        ageMinutes: readingHealth.ageMinutes,
        isStale: readingHealth.isStale,
        status: computedSensorStatus,
        readingStatus: readingHealth.status,
        soilMoisturePct: s.soil_moisture_pct,
        soilTempC: s.soil_temp_c,
      });
    }

    try {
      await evaluateSensorOfflineAlerts();
    } catch (alertErr) {
      console.error('[AlertEngine] Non-fatal sensor-offline evaluation error:', alertErr);
    }

    return NextResponse.json({
      success: true,
      timestamp: new Date().toISOString(),
      count: updatedSensors.length,
      sensors: updatedSensors,
    });
  } catch (error: any) {
    console.error('[API /api/sensors/health GET] Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

