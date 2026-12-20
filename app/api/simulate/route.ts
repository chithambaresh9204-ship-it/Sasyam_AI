import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { ingestionQueue } from '@/lib/pipeline/queue';
import { mqttManager } from '@/lib/mqtt/mqtt-simulator';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// POST /api/simulate - Injects simulated packets for demonstration and pipeline verification
export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const body = await req.json();
    const { mode = 'valid', fieldId = 'field_01' } = body;

    const field = await db.get<any>('SELECT * FROM fields WHERE id = ?', [fieldId]);
    if (!field) {
      return NextResponse.json({ success: false, error: `Field '${fieldId}' not found` }, { status: 404 });
    }

    const sensorId = field.sensor_id;
    const nowIso = new Date().toISOString();

    const lastReading = await db.get<any>(
      'SELECT soil_moisture_pct, soil_temp_c, battery_pct FROM current_reading WHERE sensor_id = ?',
      [sensorId]
    );

    let payload: any;

    if (mode === 'valid') {
      const baseMoisture = lastReading ? lastReading.soil_moisture_pct - 0.2 : 27.0;
      payload = {
        sensorId,
        fieldId,
        timestamp: nowIso,
        soilMoisturePct: Math.round(Math.max(16, Math.min(35, baseMoisture)) * 10) / 10,
        soilTempC: Math.round((24.5 + Math.random() * 2) * 10) / 10,
        batteryPct: Math.max(10, Math.round((lastReading?.battery_pct || 90) - 0.1)),
      };
      const receipt = ingestionQueue.enqueue(payload, 'rest', 'DEMO_SIMULATED');
      return NextResponse.json({ success: true, mode, receipt, payload });
    } else if (mode === 'spike') {
      // 25% moisture jump in 1 tick with pump OFF (Statistical outlier)
      const current = lastReading ? lastReading.soil_moisture_pct : 25.0;
      payload = {
        sensorId,
        fieldId,
        timestamp: nowIso,
        soilMoisturePct: Math.min(100, Math.round((current + 25.5) * 10) / 10),
        soilTempC: 24.8,
        batteryPct: 82,
        pumpState: 'OFF',
      };
      const receipt = ingestionQueue.enqueue(payload, 'rest', 'DEMO_SIMULATED');
      return NextResponse.json({
        success: true,
        mode,
        receipt,
        payload,
        note: 'Moisture swing > 20% with pump OFF will be FLAGGED as STATISTICAL_OUTLIER in audit log',
      });
    } else if (mode === 'bounds_error') {
      // Physically impossible values (Section 2.3, 5.2)
      payload = {
        sensorId,
        fieldId,
        timestamp: nowIso,
        soilMoisturePct: 145.0, // Exceeds 100%
        soilTempC: 85.0,        // Implausible temp
        batteryPct: 120.0,
      };
      const receipt = ingestionQueue.enqueue(payload, 'rest', 'DEMO_SIMULATED');
      return NextResponse.json({
        success: true,
        mode,
        receipt,
        payload,
        note: 'Payload violates physical bounds (moisture > 100%). Will be REJECTED and logged in dead-letter queue.',
      });
    } else if (mode === 'duplicate') {
      // Re-send the last existing reading's timestamp
      const latestHistory = await db.get<any>(
        'SELECT timestamp, soil_moisture_pct, soil_temp_c, battery_pct FROM telemetry_history WHERE sensor_id = ? ORDER BY id DESC LIMIT 1',
        [sensorId]
      );
      if (!latestHistory) {
        return NextResponse.json({ success: false, error: 'No history found to duplicate' }, { status: 400 });
      }
      payload = {
        sensorId,
        fieldId,
        timestamp: latestHistory.timestamp,
        soilMoisturePct: latestHistory.soil_moisture_pct,
        soilTempC: latestHistory.soil_temp_c,
        batteryPct: latestHistory.battery_pct,
      };
      const receipt = ingestionQueue.enqueue(payload, 'rest', 'DEMO_SIMULATED');
      return NextResponse.json({
        success: true,
        mode,
        receipt,
        payload,
        note: 'Duplicate (sensorId, timestamp) detected. Will be REJECTED in audit log as DUPLICATE_PACKET.',
      });
    } else if (mode === 'mqtt') {
      // Publish via simulated MQTT dispatcher
      const res = await mqttManager.publishSimulatedTelemetry(fieldId, sensorId);
      return NextResponse.json({
        success: true,
        mode: 'mqtt',
        topic: `sasyam/${fieldId}/${sensorId}/telemetry`,
        receipt: res,
      });
    }

    return NextResponse.json({ success: false, error: `Unknown mode: ${mode}` }, { status: 400 });
  } catch (error: any) {
    console.error('[API /api/simulate POST] Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

