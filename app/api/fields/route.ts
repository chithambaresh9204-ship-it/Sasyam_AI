import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { CONFIG, SOIL_PROFILES, CROPS, FAO_CROP_STAGES } from '@/lib/config';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { validateFieldRecord } from '@/lib/validation/field';
import { getAccessibleFieldIds } from '@/lib/auth/rbac';
import { calculateSensorHealth } from '@/lib/pipeline/normalizer';
import { generateSensorDeviceToken } from '@/lib/pipeline/device-auth';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

// GET /api/fields - List fields scoped to the authenticated farmer (Section 4.3)
export async function GET(req: NextRequest) {
  try {
    await ensureDb();

    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401 }
      );
    }

    const { searchParams } = new URL(req.url);
    const limit = Math.min(100, Math.max(1, parseInt(searchParams.get('limit') || '20', 10)));
    const offset = Math.max(0, parseInt(searchParams.get('offset') || '0', 10));
    const search = searchParams.get('search')?.trim() || '';

    // RBAC: Retrieve all field IDs accessible to this farmer (owned + shared memberships)
    const { fieldIds, roleMap } = await getAccessibleFieldIds(farmer.id);

    if (fieldIds.length === 0) {
      return NextResponse.json({
        success: true,
        data: [],
        pagination: { total: 0, limit, offset },
        farmer: { id: farmer.id, name: farmer.name, username: farmer.username },
        metadata: {
          supportedCrops: CROPS,
          supportedCropStages: FAO_CROP_STAGES,
          soilProfiles: Object.keys(SOIL_PROFILES),
          dbEngine: db.getDbEngine(),
        },
      });
    }

    const placeholders = fieldIds.map(() => '?').join(',');
    let query = `
      SELECT 
        f.*,
        fm.name as farmer_name,
        fm.phone as farmer_phone,
        cr.soil_moisture_pct,
        cr.soil_temp_c,
        cr.battery_pct,
        cr.battery_voltage,
        cr.timestamp as reading_timestamp,
        cr.data_origin as reading_data_origin,
        cr.status as reading_status,
        cr.age_minutes,
        s.last_seen as sensor_last_seen,
        s.reporting_interval_min as sensor_reporting_interval_min,
        s.status as sensor_status
      FROM fields f
      LEFT JOIN farmers fm ON f.farmer_id = fm.id
      LEFT JOIN current_reading cr ON f.sensor_id = cr.sensor_id AND f.id = cr.field_id
      LEFT JOIN sensors s ON f.sensor_id = s.id
      WHERE f.id IN (${placeholders})
    `;
    const params: any[] = [...fieldIds];

    if (search) {
      query += ` AND (f.name LIKE ? OR f.crop_type LIKE ? OR f.sensor_id LIKE ?)`;
      params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    query += ` ORDER BY f.created_at DESC LIMIT ? OFFSET ?`;
    params.push(limit, offset);

    const fields = await db.all(query, params);
    const fieldsWithRoles = fields.map((f: any) => {
      const isSimulated = String(f.reading_data_origin || '').toUpperCase() === 'SIMULATED';
      const liveSeen =
        f.reading_data_origin === 'LIVE_INGEST' || isSimulated
          ? f.reading_timestamp || f.sensor_last_seen
          : f.sensor_last_seen;
      const effectiveInterval = isSimulated
        ? Math.max(Number(f.sensor_reporting_interval_min || 0), 15)
        : f.sensor_reporting_interval_min;
      const sensorHealth = calculateSensorHealth(liveSeen, effectiveInterval);
      const readingHealth = calculateSensorHealth(f.reading_timestamp, effectiveInterval);
      return {
        ...f,
        sensor_status:
          sensorHealth.status === 'FRESH'
            ? isSimulated
              ? 'SIMULATED_ACTIVE'
              : 'ONLINE'
            : sensorHealth.status,
        reading_status: f.reading_timestamp ? readingHealth.status : 'OFFLINE',
        age_minutes: f.reading_timestamp ? readingHealth.ageMinutes : null,
        userRole: roleMap[f.id] || (f.farmer_id === farmer.id ? 'OWNER' : 'VIEWER'),
      };
    });

    return NextResponse.json({
      success: true,
      data: fieldsWithRoles,
      pagination: {
        total: fieldsWithRoles.length,
        limit,
        offset,
      },
      farmer: {
        id: farmer.id,
        name: farmer.name,
        username: farmer.username,
      },
      metadata: {
        supportedCrops: CROPS,
        supportedCropStages: FAO_CROP_STAGES,
        soilProfiles: Object.keys(SOIL_PROFILES),
        dbEngine: db.getDbEngine(),
      },
    });
  } catch (error: any) {
    console.error('[API /api/fields GET] Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

// POST /api/fields - Register a new field tied to the authenticated account (Section 4.2 & 4.3)
export async function POST(req: NextRequest) {
  try {
    await ensureDb();

    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required to register fields' },
        { status: 401 }
      );
    }

    const body = await req.json();

    // Unified Validation Rules via shared module
    const validation = validateFieldRecord(body);
    if (!validation.valid || !validation.normalizedData) {
      return NextResponse.json(
        {
          success: false,
          error: validation.errors[0] || 'Field validation failed',
          fieldErrors: validation.fieldErrors,
        },
        { status: 400 }
      );
    }

    const {
      name,
      latitude: lat,
      longitude: lon,
      cropType,
      cropStage: resolvedCropStage,
      soilType: resolvedSoilType,
      areaAcres: area,
      sensorId: uppercaseSensorId,
      fieldCapacityPct,
      wiltingPointPct,
      irrigationMethodRecommendation,
      irrigationMethod,
      irrigationMethodConfirmed,
      irrigationMethodSource,
    } = validation.normalizedData;

    // Check sensor uniqueness in DB
    const existingSensor = await db.get<{ id: string }>(
      'SELECT id FROM sensors WHERE id = ?',
      [uppercaseSensorId]
    );
    if (existingSensor) {
      return NextResponse.json(
        { success: false, error: `Sensor ID '${uppercaseSensorId}' is already registered in the system` },
        { status: 409 }
      );
    }

    const fieldId = `field_${Date.now()}_${Math.random().toString(36).substring(2, 6)}`;
    const methodUpdatedAt =
      irrigationMethodConfirmed || irrigationMethodRecommendation ? new Date().toISOString() : null;

    await db.run(
      `INSERT INTO fields 
       (id, name, farmer_id, latitude, longitude, crop_type, crop_stage, soil_type, area_acres, sensor_id, field_capacity_pct, wilting_point_pct, irrigation_method_recommendation, irrigation_method, irrigation_method_confirmed, irrigation_method_source, irrigation_method_updated_at, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'), datetime('now'))`,
      [
        fieldId,
        name,
        farmer.id, // Scoped to authenticated farmer (Section 4.3)
        lat,
        lon,
        cropType,
        resolvedCropStage,
        resolvedSoilType,
        area,
        uppercaseSensorId,
        fieldCapacityPct,
        wiltingPointPct,
        irrigationMethodRecommendation,
        irrigationMethod,
        db.toBool(irrigationMethodConfirmed),
        irrigationMethodSource,
        methodUpdatedAt,
      ]
    );

    // Register sensor with a cryptographically generated SHA-256 hashed device credential
    const deviceCredential = generateSensorDeviceToken(uppercaseSensorId);
    await db.run(
      `INSERT INTO sensors (
         id, field_id, model, battery_pct, last_seen, status, data_source,
         device_token, device_token_hash, device_token_prefix, device_token_created_at, created_at
       ) VALUES (?, ?, 'Sasyam-SimNode-v1', 92.0, NULL, 'SIMULATED_ACTIVE', 'SIMULATED', NULL, ?, ?, ?, datetime('now'))`,
      [
        uppercaseSensorId,
        fieldId,
        deviceCredential.tokenHash,
        deviceCredential.tokenPrefix,
        deviceCredential.createdAt,
      ]
    );

    // Trigger initial simulated telemetry generation immediately for the new field
    const apiBase = process.env.SMART_IRRIGATION_API_URL || 'http://127.0.0.1:8000';
    try {
      await fetch(
        new URL(`/api/v1/simulation/tick?field_id=${encodeURIComponent(fieldId)}&force=true`, apiBase),
        { method: 'POST', cache: 'no-store', signal: AbortSignal.timeout(2500) }
      );
    } catch {
      // FastAPI background loop will generate on next interval if temporarily unavailable
    }

    const createdField = await db.get('SELECT * FROM fields WHERE id = ?', [fieldId]);

    return NextResponse.json(
      {
        success: true,
        message: 'Field and sensor registered successfully',
        data: createdField,
        deviceCredentials: {
          sensorId: deviceCredential.sensorId,
          deviceToken: deviceCredential.deviceToken,
          prefix: deviceCredential.tokenPrefix,
          createdAt: deviceCredential.createdAt,
          oneTimeNotice: 'Store this device token securely; it is shown only once at provisioning time.',
        },
        warnings: validation.warnings,
      },
      { status: 201 }
    );
  } catch (error: any) {
    console.error('[API /api/fields POST] Error:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}
