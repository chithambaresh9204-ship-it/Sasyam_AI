import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { validateFieldRecord, FieldInputData } from '@/lib/validation/field';
import { generateSensorDeviceToken } from '@/lib/pipeline/device-auth';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

interface RowEvaluation {
  index: number;
  raw: any;
  valid: boolean;
  errors: string[];
  fieldErrors: Record<string, string>;
  normalizedData?: any;
}

export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized: Session required' }, { status: 401 });
    }

    const body = await req.json();
    const { rows, mode = 'preview' } = body;

    if (!Array.isArray(rows) || rows.length === 0) {
      return NextResponse.json(
        { success: false, error: 'No rows provided for import. Please supply at least 1 field row.' },
        { status: 400 }
      );
    }

    // 1. Cap at sensible batch size: 100 rows
    const MAX_BATCH_SIZE = 100;
    if (rows.length > MAX_BATCH_SIZE) {
      return NextResponse.json(
        {
          success: false,
          error: `Batch size exceeded: Import is capped at ${MAX_BATCH_SIZE} rows per batch (received ${rows.length}).`,
        },
        { status: 400 }
      );
    }

    // 2. Fetch all existing registered sensor IDs to detect conflicts
    const existingSensors = await db.all<{ id: string }>('SELECT id FROM sensors');
    const existingSensorSet = new Set<string>(existingSensors.map((s) => s.id.toUpperCase()));
    const batchSensorSet = new Set<string>();

    const evaluatedRows: RowEvaluation[] = [];
    let validCount = 0;
    let invalidCount = 0;

    for (let i = 0; i < rows.length; i++) {
      const raw = rows[i];
      // Normalize column keys whether snake_case from CSV or camelCase
      const input: FieldInputData = {
        name: raw.name || raw.fieldName || raw.Field_Name,
        cropType: raw.crop_type || raw.cropType || raw.Crop_Type,
        cropStage: raw.crop_stage || raw.cropStage || raw.Crop_Stage,
        soilType: raw.soil_type || raw.soilType || raw.Soil_Type,
        areaAcres: raw.area_acres || raw.areaAcres || raw.Area_Acres || raw.area,
        latitude: raw.latitude || raw.lat || raw.Latitude,
        longitude: raw.longitude || raw.lon || raw.long || raw.Longitude,
        sensorId: raw.sensor_id || raw.sensorId || raw.Sensor_ID,
      };

      const sensorKey = typeof input.sensorId === 'string' ? input.sensorId.trim().toUpperCase() : '';

      // Check intra-batch duplicate sensor ID
      const mergedSet = new Set(existingSensorSet);
      if (sensorKey && batchSensorSet.has(sensorKey)) {
        mergedSet.add(sensorKey);
      }

      const res = validateFieldRecord(input, mergedSet);

      if (res.valid && sensorKey) {
        batchSensorSet.add(sensorKey);
        validCount++;
      } else {
        invalidCount++;
      }

      evaluatedRows.push({
        index: i + 1,
        raw,
        valid: res.valid,
        errors: res.errors,
        fieldErrors: res.fieldErrors,
        normalizedData: res.normalizedData,
      });
    }

    // 3. Return Preview Mode Summary
    if (mode === 'preview') {
      return NextResponse.json({
        success: true,
        mode: 'preview',
        summary: {
          totalRows: rows.length,
          validCount,
          invalidCount,
          canCommit: validCount > 0,
        },
        rows: evaluatedRows,
      });
    }

    // 4. Commit Mode: Insert valid rows
    const commitResults: Array<{
      index: number;
      name: string;
      sensorId: string;
      status: 'IMPORTED' | 'SKIPPED_INVALID';
      fieldId?: string;
      deviceToken?: string;
      deviceTokenPrefix?: string;
      error?: string;
    }> = [];

    let importedCount = 0;

    for (const row of evaluatedRows) {
      if (!row.valid || !row.normalizedData) {
        commitResults.push({
          index: row.index,
          name: row.raw.name || `Row ${row.index}`,
          sensorId: row.raw.sensor_id || 'N/A',
          status: 'SKIPPED_INVALID',
          error: row.errors.join('; '),
        });
        continue;
      }

      const d = row.normalizedData;
      const fieldId = `field_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;

      await db.run(
        `INSERT INTO fields 
         (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
        [
          fieldId,
          d.name,
          farmer.id,
          d.latitude,
          d.longitude,
          d.cropType,
          d.cropStage,
          d.soilType,
          d.areaAcres,
          d.sensorId,
          d.fieldCapacityPct,
          d.wiltingPointPct,
        ]
      );

      // Register sensor with hashed device credential (returned once in import response)
      const deviceCredential = generateSensorDeviceToken(d.sensorId);
      await db.run(
        `INSERT INTO sensors (
           id, field_id, model, battery_pct, last_seen, status, data_source,
           device_token, device_token_hash, device_token_prefix, device_token_created_at, created_at
         ) VALUES (?, ?, 'Sasyam-SimNode-v1', 92.0, NULL, 'SIMULATED_ACTIVE', 'SIMULATED', NULL, ?, ?, ?, datetime('now'))`,
        [
          d.sensorId,
          fieldId,
          deviceCredential.tokenHash,
          deviceCredential.tokenPrefix,
          deviceCredential.createdAt,
        ]
      );

      commitResults.push({
        index: row.index,
        name: d.name,
        sensorId: d.sensorId,
        status: 'IMPORTED',
        fieldId,
        deviceToken: deviceCredential.deviceToken,
        deviceTokenPrefix: deviceCredential.tokenPrefix,
      });

      importedCount++;
    }

    if (importedCount > 0) {
      const apiBase = process.env.SMART_IRRIGATION_API_URL || 'http://127.0.0.1:8000';
      await fetch(new URL('/api/v1/simulation/tick', apiBase), {
        method: 'POST',
        cache: 'no-store',
        signal: AbortSignal.timeout(2500),
      }).catch(() => {});
    }

    return NextResponse.json({
      success: true,
      mode: 'commit',
      message: `Successfully imported ${importedCount} field${importedCount > 1 ? 's' : ''}.`,
      summary: {
        totalRows: rows.length,
        importedCount,
        skippedCount: rows.length - importedCount,
      },
      results: commitResults,
    });
  } catch (error: any) {
    console.error('[/api/fields/bulk-import Error]:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
