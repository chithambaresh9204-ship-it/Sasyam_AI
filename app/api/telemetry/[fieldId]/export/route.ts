import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// GET /api/telemetry/:fieldId/export - CSV Export for Time-Series Data (Section 6.2)
export async function GET(req: NextRequest, { params }: { params: { fieldId: string } }) {
  try {
    await ensureDb();
    const { fieldId } = params;

    const rows = await db.all<any>(
      `SELECT 
         timestamp,
         sensor_id,
         field_id,
         soil_moisture_pct,
         soil_temp_c,
         battery_pct,
         pump_state,
         is_interpolated,
         flagged_anomaly
       FROM telemetry_history
       WHERE field_id = ?
       ORDER BY timestamp ASC`,
      [fieldId]
    );

    let csv = 'Timestamp,SensorID,FieldID,SoilMoisturePct,SoilTempC,BatteryPct,PumpState,IsInterpolated,FlaggedAnomaly\n';

    for (const r of rows) {
      csv += `${r.timestamp},${r.sensor_id},${r.field_id},${r.soil_moisture_pct},${r.soil_temp_c},${r.battery_pct},${r.pump_state},${r.is_interpolated ? 'true' : 'false'},${r.flagged_anomaly ? 'true' : 'false'}\n`;
    }

    return new NextResponse(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="sasyam_telemetry_${fieldId}.csv"`,
      },
    });
  } catch (error: any) {
    console.error(`[API /api/telemetry/${params.fieldId}/export GET] Error:`, error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

