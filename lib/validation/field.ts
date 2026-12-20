/**
 * Sasyam AI — Shared Field Validation Module
 * Single source of truth for field data validation across:
 * 1. Single Field Registration (Form)
 * 2. Field Configuration Duplication (Cloning)
 * 3. Bulk CSV Field Import
 */

import { CONFIG, SOIL_PROFILES, CROPS, FAO_CROP_STAGES, FaoCropStage } from '../config';
import {
  IRRIGATION_METHOD_IDS,
  IrrigationMethodId,
  isValidIrrigationMethodId,
} from '../agronomy/irrigation-methods';

export type CropStageResolution = 'canonical' | 'alias_normalized' | 'missing' | 'unknown';

export interface NormalizedCropStage {
  faoStage: FaoCropStage | null;
  storageStage: string;
  originalInput: string | null;
  resolution: CropStageResolution;
  warning?: string;
}

/**
 * Documented mapping from common CSV/Copilot growth stage labels to FAO-56 stages.
 * Unknown non-empty stages are NOT silently coerced into 'Initial'.
 */
export const CROP_STAGE_ALIASES: Record<string, FaoCropStage> = {
  initial: 'Initial',
  germination: 'Initial',
  seedling: 'Initial',
  emergence: 'Initial',
  planting: 'Initial',
  establishment: 'Initial',
  development: 'Development',
  vegetative: 'Development',
  tillering: 'Development',
  branching: 'Development',
  'stem elongation': 'Development',
  'mid-season': 'Mid-season',
  'mid season': 'Mid-season',
  midseason: 'Mid-season',
  'grand growth': 'Mid-season',
  flowering: 'Mid-season',
  fruiting: 'Mid-season',
  reproductive: 'Mid-season',
  silking: 'Mid-season',
  pegging: 'Mid-season',
  'pod filling': 'Mid-season',
  'grain filling': 'Mid-season',
  'boll formation': 'Mid-season',
  'late-season': 'Late-season',
  'late season': 'Late-season',
  lateseason: 'Late-season',
  maturity: 'Late-season',
  maturation: 'Late-season',
  ripening: 'Late-season',
  harvest: 'Late-season',
  senescence: 'Late-season',
};

export function normalizeCropStage(rawStage?: unknown): NormalizedCropStage {
  if (typeof rawStage !== 'string' || !rawStage.trim()) {
    return {
      faoStage: null,
      storageStage: 'Initial',
      originalInput: null,
      resolution: 'missing',
      warning:
        'Crop growth stage was not provided; using Initial only as a registration fallback while flagging growth-stage uncertainty.',
    };
  }

  const trimmed = rawStage.trim();
  const canonicalExact = (FAO_CROP_STAGES as readonly string[]).find(
    (s) => s.toLowerCase() === trimmed.toLowerCase()
  ) as FaoCropStage | undefined;

  if (canonicalExact) {
    return {
      faoStage: canonicalExact,
      storageStage: canonicalExact,
      originalInput: trimmed,
      resolution: 'canonical',
    };
  }

  const key = trimmed.toLowerCase().replace(/[_]+/g, ' ').replace(/\s+/g, ' ');
  const aliased = CROP_STAGE_ALIASES[key];
  if (aliased) {
    return {
      faoStage: aliased,
      storageStage: aliased,
      originalInput: trimmed,
      resolution: 'alias_normalized',
      warning: `Crop growth stage '${trimmed}' was normalized to FAO-56 '${aliased}' stage.`,
    };
  }

  return {
    faoStage: null,
    storageStage: 'Unknown',
    originalInput: trimmed,
    resolution: 'unknown',
    warning: `Crop growth stage '${trimmed}' is not a recognized FAO-56 stage or documented alias; preserved as unverified rather than misclassifying it as Initial.`,
  };
}

export function resolveSupportedCropType(rawCrop?: unknown): string | null {
  if (typeof rawCrop !== 'string' || !rawCrop.trim()) return null;
  const target = rawCrop.trim().toLowerCase();
  const found = (CROPS as readonly string[]).find((c) => c.toLowerCase() === target);
  return found || null;
}

export function resolveSupportedSoilType(rawSoil?: unknown): string | null {
  if (typeof rawSoil !== 'string' || !rawSoil.trim()) return null;
  const target = rawSoil.trim().toLowerCase();
  const direct = Object.keys(SOIL_PROFILES).find((k) => k.toLowerCase() === target);
  if (direct) return direct;
  if (target === 'black clay') return 'Black Soil';
  if (target === 'red loam') return 'Sandy Loam';
  if (target === 'alluvial') return 'Loamy';
  return null;
}

export type IrrigationMethodSource = 'AI_RECOMMENDED' | 'FARMER_SELECTED';

export interface FieldInputData {
  name?: string;
  latitude?: number | string;
  longitude?: number | string;
  cropType?: string;
  cropStage?: string;
  soilType?: string;
  areaAcres?: number | string;
  sensorId?: string;
  irrigationMethodRecommendation?: string | null;
  irrigationMethod?: string | null;
  irrigationMethodConfirmed?: boolean;
  irrigationMethodSource?: IrrigationMethodSource | string | null;
}

export interface FieldValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  fieldErrors: Record<string, string>;
  normalizedData?: {
    name: string;
    latitude: number;
    longitude: number;
    cropType: string;
    cropStage: string;
    cropStageResolution: CropStageResolution;
    soilType: string;
    areaAcres: number;
    sensorId: string;
    fieldCapacityPct: number;
    wiltingPointPct: number;
    irrigationMethodRecommendation: IrrigationMethodId | null;
    irrigationMethod: IrrigationMethodId | null;
    irrigationMethodConfirmed: boolean;
    irrigationMethodSource: IrrigationMethodSource | null;
  };
}

/**
 * Validates a single field record against official agronomic bounds and business rules.
 * @param input Raw field input data from form or CSV row
 * @param existingSensorIds Optional set of sensor IDs already in use (to check uniqueness in batches)
 */
export function validateFieldRecord(
  input: FieldInputData,
  existingSensorIds?: Set<string>
): FieldValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const fieldErrors: Record<string, string> = {};

  // 1. Name validation
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  if (!name || name.length === 0) {
    const msg = 'Field name is required';
    errors.push(msg);
    fieldErrors.name = msg;
  } else if (name.length > 128) {
    const msg = 'Field name must be 128 characters or fewer';
    errors.push(msg);
    fieldErrors.name = msg;
  }

  // 2. Sensor ID validation
  const rawSensor = typeof input.sensorId === 'string' ? input.sensorId.trim() : '';
  const uppercaseSensorId = rawSensor.toUpperCase();
  if (!uppercaseSensorId || uppercaseSensorId.length === 0) {
    const msg = 'Sensor device ID is required';
    errors.push(msg);
    fieldErrors.sensorId = msg;
  } else if (uppercaseSensorId.length < 3 || uppercaseSensorId.length > 64) {
    const msg = 'Sensor device ID must be between 3 and 64 characters';
    errors.push(msg);
    fieldErrors.sensorId = msg;
  } else if (existingSensorIds && existingSensorIds.has(uppercaseSensorId)) {
    const msg = `Sensor ID '${uppercaseSensorId}' is already registered or duplicated in batch`;
    errors.push(msg);
    fieldErrors.sensorId = msg;
  }

  // 3. Coordinates validation
  const lat = typeof input.latitude === 'number' ? input.latitude : parseFloat(String(input.latitude || ''));
  const lon = typeof input.longitude === 'number' ? input.longitude : parseFloat(String(input.longitude || ''));

  const latMin = CONFIG.FIELD_RULES?.LAT_MIN ?? 6.0;
  const latMax = CONFIG.FIELD_RULES?.LAT_MAX ?? 38.0;
  const lonMin = CONFIG.FIELD_RULES?.LON_MIN ?? 68.0;
  const lonMax = CONFIG.FIELD_RULES?.LON_MAX ?? 98.0;

  if (isNaN(lat) || lat < latMin || lat > latMax) {
    const msg = `Latitude must be a valid coordinate between ${latMin}° and ${latMax}°`;
    errors.push(msg);
    fieldErrors.latitude = msg;
  }

  if (isNaN(lon) || lon < lonMin || lon > lonMax) {
    const msg = `Longitude must be a valid coordinate between ${lonMin}° and ${lonMax}°`;
    errors.push(msg);
    fieldErrors.longitude = msg;
  }

  // 4. Area validation
  const area = typeof input.areaAcres === 'number' ? input.areaAcres : parseFloat(String(input.areaAcres || ''));
  const areaMin = CONFIG.FIELD_RULES?.AREA_MIN ?? 0.1;
  const areaMax = CONFIG.FIELD_RULES?.AREA_MAX ?? 1000.0;

  if (isNaN(area) || area < areaMin || area > areaMax) {
    const msg = `Area must be a positive number between ${areaMin} and ${areaMax} acres`;
    errors.push(msg);
    fieldErrors.areaAcres = msg;
  }

  // 5. Crop & Stage normalization
  const cropType = typeof input.cropType === 'string' && input.cropType.trim() ? input.cropType.trim() : 'Sugarcane';
  const stageNorm = normalizeCropStage(input.cropStage);
  if (stageNorm.warning) {
    warnings.push(stageNorm.warning);
  }

  // 6. Soil type normalization (supporting Copilot aliases like 'Black Clay')
  const soilTypeRaw = typeof input.soilType === 'string' && input.soilType.trim() ? input.soilType.trim() : 'Black Soil';
  const resolvedSoilKey = resolveSupportedSoilType(soilTypeRaw) || 'Black Soil';
  const soilProfile = SOIL_PROFILES[resolvedSoilKey] || {
    name: 'Black Soil',
    fieldCapacityPct: 38.0,
    wiltingPointPct: 22.0,
  };

  // 7. Optional Irrigation Method validation (canonical IDs only; never auto-confirmed)
  let irrigationMethodRecommendation: IrrigationMethodId | null = null;
  if (
    input.irrigationMethodRecommendation !== undefined &&
    input.irrigationMethodRecommendation !== null &&
    String(input.irrigationMethodRecommendation).trim() !== ''
  ) {
    const candidate = String(input.irrigationMethodRecommendation).trim().toLowerCase();
    if (!isValidIrrigationMethodId(candidate)) {
      const msg = `Invalid recommended irrigation method '${input.irrigationMethodRecommendation}'. Supported methods: ${IRRIGATION_METHOD_IDS.join(', ')}`;
      errors.push(msg);
      fieldErrors.irrigationMethodRecommendation = msg;
    } else {
      irrigationMethodRecommendation = candidate;
    }
  }

  let irrigationMethod: IrrigationMethodId | null = null;
  if (
    input.irrigationMethod !== undefined &&
    input.irrigationMethod !== null &&
    String(input.irrigationMethod).trim() !== ''
  ) {
    const candidate = String(input.irrigationMethod).trim().toLowerCase();
    if (!isValidIrrigationMethodId(candidate)) {
      const msg = `Invalid irrigation method '${input.irrigationMethod}'. Supported methods: ${IRRIGATION_METHOD_IDS.join(', ')}`;
      errors.push(msg);
      fieldErrors.irrigationMethod = msg;
    } else {
      irrigationMethod = candidate;
    }
  }

  const irrigationMethodConfirmed = input.irrigationMethodConfirmed === true;
  if (irrigationMethodConfirmed && !irrigationMethod) {
    const msg = 'An explicit canonical irrigation method selection is required when confirming irrigation method.';
    errors.push(msg);
    fieldErrors.irrigationMethod = msg;
  }
  if (!irrigationMethodConfirmed && irrigationMethod !== null) {
    // Do not persist an unconfirmed selection as a confirmed farmer method
    irrigationMethod = null;
  }

  let irrigationMethodSource: IrrigationMethodSource | null = null;
  if (irrigationMethodConfirmed && irrigationMethod) {
    const rawSource = typeof input.irrigationMethodSource === 'string' ? input.irrigationMethodSource.trim().toUpperCase() : '';
    if (rawSource === 'AI_RECOMMENDED' || rawSource === 'FARMER_SELECTED') {
      irrigationMethodSource = rawSource;
    } else {
      irrigationMethodSource =
        irrigationMethodRecommendation && irrigationMethod === irrigationMethodRecommendation
          ? 'AI_RECOMMENDED'
          : 'FARMER_SELECTED';
    }
  }

  const valid = errors.length === 0;

  return {
    valid,
    errors,
    warnings,
    fieldErrors,
    normalizedData: valid
      ? {
          name,
          latitude: Number(lat.toFixed(6)),
          longitude: Number(lon.toFixed(6)),
          cropType,
          cropStage: stageNorm.storageStage,
          cropStageResolution: stageNorm.resolution,
          soilType: soilProfile.name,
          areaAcres: Number(area.toFixed(2)),
          sensorId: uppercaseSensorId,
          fieldCapacityPct: soilProfile.fieldCapacityPct,
          wiltingPointPct: soilProfile.wiltingPointPct,
          irrigationMethodRecommendation,
          irrigationMethod,
          irrigationMethodConfirmed,
          irrigationMethodSource,
        }
      : undefined,
  };
}
