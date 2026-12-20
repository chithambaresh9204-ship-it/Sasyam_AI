import { db } from '../db';
import { CONFIG } from '../config';
import { parseConsistentTimestamp } from '../pipeline/normalizer';
import { getSimulatedThresholds } from '../pipeline/telemetry-status';
import { weatherClient } from './client';
import { RainSkipEvaluation } from './types';

const CROP_STAGE_FACTORS: Record<string, number> = {
  Initial: 0.45,
  Development: 0.75,
  'Mid-season': 1.15,
  'Late-season': 0.65,
};
const ALLOWED_WEATHER_SOURCES = new Set([
  'openweathermap',
  'tomorrow_io',
  'open_meteo',
  'simulated_weather',
  'simulated_provider',
]);
const LITERS_PER_ACRE_MM = 4046.86;

export async function evaluateRainSkip(fieldId: string): Promise<RainSkipEvaluation | null> {
  const field = await db.get<{
    id: string;
    crop_type: string;
    crop_stage: string;
    area_acres: number;
    sensor_id: string;
    field_capacity_pct: number;
    wilting_point_pct: number;
  }>('SELECT * FROM fields WHERE id = ?', [fieldId]);

  if (!field) {
    throw new Error(`Field '${fieldId}' not found`);
  }

  const reading = await db.get<{
    soil_moisture_pct: number;
    timestamp: string;
    status: string;
    data_origin: string;
    is_stale: number | boolean;
  }>('SELECT * FROM current_reading WHERE sensor_id = ? AND field_id = ?', [
    field.sensor_id,
    fieldId,
  ]);
  if (
    !reading ||
    !['LIVE_INGEST', 'SIMULATED'].includes(reading.data_origin) ||
    reading.status !== 'FRESH' ||
    Boolean(reading.is_stale)
  ) {
    return null;
  }

  const parsedReading = parseConsistentTimestamp(reading.timestamp);
  const readingTime = parsedReading ? parsedReading.getTime() : NaN;
  const ageMinutes = (Date.now() - readingTime) / 60000;
  const maxAge =
    reading.data_origin === 'SIMULATED'
      ? Math.max(CONFIG.SENSOR_STALE_MINUTES, getSimulatedThresholds().staleMinutes)
      : CONFIG.SENSOR_STALE_MINUTES;
  if (!Number.isFinite(readingTime) || ageMinutes < 0 || ageMinutes > maxAge) {
    return null;
  }

  const windowStart = new Date(readingTime - 1000).toISOString();
  const windowEnd = new Date(readingTime + 1000).toISOString();
  const acceptedIngestion = await db.get<{ timestamp: string }>(
    `SELECT timestamp FROM ingestion_log
     WHERE sensor_id = ? AND field_id = ?
       AND timestamp >= ? AND timestamp <= ?
       AND status = 'ACCEPTED' AND LOWER(source) IN ('simulator', 'rest', 'mqtt', 'batch')
     LIMIT 1`,
    [field.sensor_id, fieldId, windowStart, windowEnd]
  );
  if (!acceptedIngestion) {
    return null;
  }

  const moisture = Number(reading.soil_moisture_pct);
  const fieldCapacity = Number(field.field_capacity_pct);
  const wiltingPoint = Number(field.wilting_point_pct);
  const areaAcres = Number(field.area_acres);
  if (
    !Number.isFinite(moisture) ||
    !Number.isFinite(fieldCapacity) ||
    !Number.isFinite(wiltingPoint) ||
    !Number.isFinite(areaAcres) ||
    moisture < 0 ||
    moisture > 100 ||
    fieldCapacity <= wiltingPoint ||
    areaAcres <= 0
  ) {
    return null;
  }

  const weather = await weatherClient.getForecastForField(fieldId);
  const weatherFetchedAt = new Date(weather.fetchedAt).getTime();
  if (
    !ALLOWED_WEATHER_SOURCES.has(weather.source) ||
    weather.isStale ||
    !Number.isFinite(weatherFetchedAt) ||
    weatherFetchedAt > Date.now() ||
    Date.now() - weatherFetchedAt > 6 * 60 * 60 * 1000 ||
    weather.forecast.length < 2
  ) {
    return null;
  }

  const next48h = weather.forecast.slice(0, 2);
  const rainfallValues = next48h.map((day) => Number(day.rainMm));
  const probabilityValues = next48h.map((day) => Number(day.rainProbabilityPct));
  const et0 = Number(next48h[0].et0MmDay);
  if (
    rainfallValues.some((value) => !Number.isFinite(value) || value < 0) ||
    probabilityValues.some((value) => !Number.isFinite(value) || value < 0 || value > 100) ||
    !Number.isFinite(et0) ||
    et0 < 0
  ) {
    return null;
  }

  const forecastRain48h = rainfallValues.reduce((sum, value) => sum + value, 0);
  const maxRainProbability = Math.max(...probabilityValues);
  const cropCoefficient = CROP_STAGE_FACTORS[field.crop_stage];
  if (!cropCoefficient) {
    return null;
  }

  const standardDoseMm = Math.round(et0 * cropCoefficient * 10) / 10;
  const rainThreshold = CONFIG.RAIN_SKIP_THRESHOLD_MM;
  let recommendation: RainSkipEvaluation['recommendation'] = 'PROCEED_IRRIGATION';
  let recommendedDoseMm = standardDoseMm;
  let reason: string;

  if (forecastRain48h >= rainThreshold && maxRainProbability >= 60) {
    recommendation = 'SKIP_IRRIGATION';
    recommendedDoseMm = 0;
    reason = `Verified provider forecast predicts ${forecastRain48h.toFixed(1)} mm rainfall (${maxRainProbability}% maximum probability) within 48 hours. This is advisory only; confirm before changing irrigation.`;
  } else if (forecastRain48h >= 2 && forecastRain48h < rainThreshold) {
    recommendation = 'REDUCE_IRRIGATION';
    recommendedDoseMm = Math.max(0, Math.round((standardDoseMm - forecastRain48h * 0.7) * 10) / 10);
    reason = `Verified provider forecast predicts ${forecastRain48h.toFixed(1)} mm rainfall. A reduced dose is suggested; confirm before changing irrigation.`;
  } else if (moisture >= fieldCapacity * 0.9) {
    recommendation = 'SKIP_IRRIGATION';
    recommendedDoseMm = 0;
    reason = `Verified soil moisture is ${moisture.toFixed(1)}%, near the configured field capacity (${fieldCapacity}%). This is advisory only.`;
  } else {
    reason = `Verified soil moisture is ${moisture.toFixed(1)}%; verified forecast rain is ${forecastRain48h.toFixed(1)} mm. Review the suggested dose before irrigation.`;
  }

  const waterSavedLiters = Math.round(
    areaAcres * Math.max(0, standardDoseMm - recommendedDoseMm) * LITERS_PER_ACRE_MM
  );

  return {
    fieldId,
    cropType: field.crop_type,
    cropStage: field.crop_stage,
    soilMoisturePct: moisture,
    fieldCapacityPct: fieldCapacity,
    wiltingPointPct: wiltingPoint,
    forecastRainMm48h: Math.round(forecastRain48h * 10) / 10,
    maxRainProbabilityPct: maxRainProbability,
    thresholdMm: rainThreshold,
    recommendation,
    recommendedDoseMm,
    standardDoseMm,
    waterSavedLiters,
    reason,
    weatherWarning: null,
    evaluatedAt: new Date().toISOString(),
  };
}
