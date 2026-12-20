import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { classifyCropHealthRisk, CropHealthInput } from '@/lib/ml/crop-health';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

/**
 * POST /api/predictor/crop-health
 * Runs separate Crop Health & Pest/Disease Risk classification model.
 * Logs each inference to the crop_health_predictions audit table.
 */
export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    const farmerId = farmer?.id || 'farmer_01';
    const body = await req.json();

    const {
      fieldId,
      cropType,
      cropStage,
      symptoms,
      soilMoisturePct,
      temperatureC,
      humidityPct,
      rainfall48hMm,
      lang = 'en',
    } = body;

    // 1. Resolve field details if fieldId is provided
    let resolvedCrop = cropType || 'Cotton';
    let resolvedStage = cropStage || 'Flowering';
    let resolvedSoil = 'Black Clay';
    let resolvedFc = 38.0;
    let resolvedPwp = 18.0;
    let resolvedMoisture = typeof soilMoisturePct === 'number' ? soilMoisturePct : 24.5;
    let resolvedTemp = typeof temperatureC === 'number' ? temperatureC : 32.0;
    let resolvedHumidity = typeof humidityPct === 'number' ? humidityPct : 58.0;
    let resolvedRain = typeof rainfall48hMm === 'number' ? rainfall48hMm : 0.0;
    let fieldName = 'Active Field';

    if (fieldId) {
      const field = await db.get<any>(
        'SELECT * FROM fields WHERE id = ?',
        [fieldId]
      );

      if (field) {
        fieldName = field.name;
        resolvedCrop = field.crop_type;
        resolvedStage = field.crop_stage;
        resolvedSoil = field.soil_type;
        resolvedFc = field.field_capacity_pct;
        resolvedPwp = field.wilting_point_pct;

        // Fetch latest telemetry for field
        const reading = await db.get<any>(
          'SELECT * FROM current_reading WHERE field_id = ?',
          [fieldId]
        );
        if (reading) {
          resolvedMoisture = reading.soil_moisture_pct;
        }

        // Fetch latest weather cache
        const weather = await db.get<any>(
          'SELECT * FROM weather_cache WHERE field_id = ?',
          [fieldId]
        );
        if (weather) {
          try {
            const currentObj = JSON.parse(weather.current_json);
            const forecastObj = JSON.parse(weather.forecast_json);
            resolvedTemp = currentObj.temperature_c ?? resolvedTemp;
            resolvedHumidity = currentObj.humidity_pct ?? resolvedHumidity;
            resolvedRain = forecastObj.rain_48h_mm ?? resolvedRain;
          } catch {}
        }
      }
    }

    const inputPayload: CropHealthInput = {
      fieldId: fieldId || undefined,
      fieldName,
      farmerId,
      cropType: resolvedCrop,
      cropStage: resolvedStage,
      soilType: resolvedSoil,
      soilMoisturePct: resolvedMoisture,
      fieldCapacityPct: resolvedFc,
      wiltingPointPct: resolvedPwp,
      temperatureC: resolvedTemp,
      humidityPct: resolvedHumidity,
      rainfall48hMm: resolvedRain,
      observedSymptoms: symptoms || '',
      lang,
    };

    // 2. Execute Classification Engine
    const prediction = classifyCropHealthRisk(inputPayload);

    // 3. Log to Audit Table (crop_health_predictions)
    try {
      await db.run(
        `INSERT INTO crop_health_predictions
         (id, farmer_id, field_id, crop_type, crop_stage, symptoms, risk_level, primary_risk, confidence_score, advisory, safety_disclaimer, model_version, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)`,
        [
          prediction.id,
          farmerId,
          fieldId || null,
          prediction.cropType,
          prediction.cropStage,
          symptoms || null,
          prediction.riskLevel,
          prediction.primaryRisk,
          prediction.confidenceScore,
          `${prediction.actionableAdvisory.immediateAction} | ${prediction.actionableAdvisory.culturalControl}`,
          prediction.safetyDisclaimer,
          prediction.modelVersion,
        ]
      );
    } catch (auditErr) {
      console.warn('[CropHealth API] Audit log insertion notice:', auditErr);
    }

    return NextResponse.json({
      success: true,
      prediction,
    });
  } catch (err: any) {
    console.error('[/api/predictor/crop-health POST Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Crop health evaluation failed' },
      { status: 500 }
    );
  }
}

/**
 * GET /api/predictor/crop-health?fieldId=xxx
 * Retrieves historical crop health audits for a field or farmer
 */
export async function GET(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    const farmerId = farmer?.id || 'farmer_01';
    const { searchParams } = new URL(req.url);
    const fieldId = searchParams.get('fieldId');

    let query = 'SELECT * FROM crop_health_predictions WHERE farmer_id = ?';
    const params: any[] = [farmerId];

    if (fieldId) {
      query += ' AND field_id = ?';
      params.push(fieldId);
    }

    query += ' ORDER BY created_at DESC LIMIT 50';

    const records = await db.all(query, params);

    return NextResponse.json({
      success: true,
      predictions: records,
    });
  } catch (err: any) {
    console.error('[/api/predictor/crop-health GET Error]:', err);
    return NextResponse.json(
      { success: false, error: err.message || 'Failed to fetch predictions' },
      { status: 500 }
    );
  }
}
