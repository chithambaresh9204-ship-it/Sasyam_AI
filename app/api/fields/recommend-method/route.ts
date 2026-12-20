import { NextRequest, NextResponse } from 'next/server';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer } from '@/lib/auth/farmer';
import { CONFIG, CROPS, SOIL_PROFILES } from '@/lib/config';
import { recommendIrrigationMethod } from '@/lib/agronomy/irrigation-method-recommender';
import {
  resolveSupportedCropType,
  resolveSupportedSoilType,
} from '@/lib/validation/field';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

/**
 * POST /api/fields/recommend-method
 * Side-effect-free endpoint: validates field characteristics and returns a deterministic,
 * explainable irrigation method recommendation and alternatives without writing to the database
 * or confirming anything on the farmer's behalf.
 */
export async function POST(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json(
        { success: false, error: 'Unauthorized: Valid session required' },
        { status: 401 }
      );
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json(
        { success: false, error: 'Invalid JSON request body' },
        { status: 400 }
      );
    }

    const fieldErrors: Record<string, string> = {};
    const errors: string[] = [];

    const cropType = resolveSupportedCropType(body.cropType);
    if (!cropType) {
      const msg = `Valid cropType is required (${CROPS.join(', ')})`;
      errors.push(msg);
      fieldErrors.cropType = msg;
    }

    const soilType = resolveSupportedSoilType(body.soilType);
    if (!soilType) {
      const msg = `Valid soilType is required (${Object.keys(SOIL_PROFILES).join(', ')})`;
      errors.push(msg);
      fieldErrors.soilType = msg;
    }

    const area =
      typeof body.areaAcres === 'number'
        ? body.areaAcres
        : parseFloat(String(body.areaAcres ?? ''));
    const areaMin = CONFIG.FIELD_RULES.AREA_MIN;
    const areaMax = CONFIG.FIELD_RULES.AREA_MAX;
    if (!Number.isFinite(area) || area < areaMin || area > areaMax) {
      const msg = `areaAcres must be between ${areaMin} and ${areaMax}`;
      errors.push(msg);
      fieldErrors.areaAcres = msg;
    }

    let latitude: number | null = null;
    if (
      body.latitude !== undefined &&
      body.latitude !== null &&
      String(body.latitude).trim() !== ''
    ) {
      const parsedLat = Number(body.latitude);
      if (
        !Number.isFinite(parsedLat) ||
        parsedLat < CONFIG.FIELD_RULES.LAT_MIN ||
        parsedLat > CONFIG.FIELD_RULES.LAT_MAX
      ) {
        const msg = `Latitude must be between ${CONFIG.FIELD_RULES.LAT_MIN}° and ${CONFIG.FIELD_RULES.LAT_MAX}°`;
        errors.push(msg);
        fieldErrors.latitude = msg;
      } else {
        latitude = parsedLat;
      }
    }

    let longitude: number | null = null;
    if (
      body.longitude !== undefined &&
      body.longitude !== null &&
      String(body.longitude).trim() !== ''
    ) {
      const parsedLon = Number(body.longitude);
      if (
        !Number.isFinite(parsedLon) ||
        parsedLon < CONFIG.FIELD_RULES.LON_MIN ||
        parsedLon > CONFIG.FIELD_RULES.LON_MAX
      ) {
        const msg = `Longitude must be between ${CONFIG.FIELD_RULES.LON_MIN}° and ${CONFIG.FIELD_RULES.LON_MAX}°`;
        errors.push(msg);
        fieldErrors.longitude = msg;
      } else {
        longitude = parsedLon;
      }
    }

    if (errors.length > 0 || !cropType || !soilType) {
      return NextResponse.json(
        {
          success: false,
          error: errors[0] || 'Invalid field parameters for irrigation method recommendation',
          fieldErrors,
        },
        { status: 400 }
      );
    }

    const recommendation = recommendIrrigationMethod({
      cropType,
      cropStage: typeof body.cropStage === 'string' ? body.cropStage : null,
      soilType,
      areaAcres: area,
      latitude,
      longitude,
    });

    return NextResponse.json({
      success: true,
      data: recommendation,
    });
  } catch (error: any) {
    console.error('[API /api/fields/recommend-method POST] Error:', error);
    return NextResponse.json(
      { success: false, error: error?.message || 'Unable to generate irrigation method recommendation' },
      { status: 500 }
    );
  }
}
