/**
 * Sasyam AI - Backend Module Configuration & Agronomic Constants
 */

export interface SoilProfile {
  name: string;
  fieldCapacityPct: number;    // FC: Upper limit of available soil water
  wiltingPointPct: number;     // PWP: Lower limit of available soil water
  optimalMoistureMinPct: number;
  optimalMoistureMaxPct: number;
}

export const SOIL_PROFILES: Record<string, SoilProfile> = {
  'Sandy': {
    name: 'Sandy',
    fieldCapacityPct: 14.0,
    wiltingPointPct: 5.0,
    optimalMoistureMinPct: 8.0,
    optimalMoistureMaxPct: 13.0,
  },
  'Sandy Loam': {
    name: 'Sandy Loam',
    fieldCapacityPct: 20.0,
    wiltingPointPct: 9.0,
    optimalMoistureMinPct: 12.0,
    optimalMoistureMaxPct: 18.0,
  },
  'Loamy': {
    name: 'Loamy',
    fieldCapacityPct: 28.0,
    wiltingPointPct: 13.0,
    optimalMoistureMinPct: 18.0,
    optimalMoistureMaxPct: 26.0,
  },
  'Clay Loam': {
    name: 'Clay Loam',
    fieldCapacityPct: 34.0,
    wiltingPointPct: 19.0,
    optimalMoistureMinPct: 24.0,
    optimalMoistureMaxPct: 32.0,
  },
  'Clay': {
    name: 'Clay',
    fieldCapacityPct: 40.0,
    wiltingPointPct: 24.0,
    optimalMoistureMinPct: 28.0,
    optimalMoistureMaxPct: 38.0,
  },
  'Black Soil': {
    name: 'Black Soil',
    fieldCapacityPct: 38.0,
    wiltingPointPct: 22.0,
    optimalMoistureMinPct: 26.0,
    optimalMoistureMaxPct: 36.0,
  },
};

export const FAO_CROP_STAGES = ['Initial', 'Development', 'Mid-season', 'Late-season'] as const;
export type FaoCropStage = typeof FAO_CROP_STAGES[number];

export const CROPS = [
  'Sugarcane',
  'Cotton',
  'Paddy',
  'Wheat',
  'Maize',
  'Groundnut',
  'Soybean',
  'Tomato',
] as const;

export const CONFIG = {
  // Database
  DB_FILE: process.env.DATABASE_FILE || './sasyam_ai.db',

  // Physical bounds for sensor telemetry
  BOUNDS: {
    SOIL_MOISTURE_MIN: 0.0,
    SOIL_MOISTURE_MAX: 100.0,
    SOIL_TEMP_MIN: -10.0,
    SOIL_TEMP_MAX: 65.0,
    BATTERY_MIN: 0.0,
    BATTERY_MAX: 100.0,
    BATTERY_VOLTAGE_MIN: 0.0,
    BATTERY_VOLTAGE_MAX: 24.0,
  },

  // Field validation rules
  FIELD_RULES: {
    PHONE_REGEX: /^\d{10}$/,
    LAT_MIN: -90.0,
    LAT_MAX: 90.0,
    LON_MIN: -180.0,
    LON_MAX: 180.0,
    AREA_MIN: 0.01,
    AREA_MAX: 50000.0,
  },

  // Reliability & Sensor Health (configurable reporting interval & freshness thresholds in minutes)
  SENSOR_REPORTING_INTERVAL_MINUTES: Math.max(
    1,
    Number(process.env.SENSOR_REPORTING_INTERVAL_MINUTES) || 15
  ),
  SENSOR_STALE_MINUTES: Math.max(
    1,
    Number(process.env.SENSOR_STALE_MINUTES) ||
      (process.env.SENSOR_REPORTING_INTERVAL_MINUTES
        ? Math.max(15, Number(process.env.SENSOR_REPORTING_INTERVAL_MINUTES) * 2)
        : 15)
  ),
  SENSOR_OFFLINE_MINUTES: Math.max(
    2,
    Number(process.env.SENSOR_OFFLINE_MINUTES) ||
      (process.env.SENSOR_REPORTING_INTERVAL_MINUTES
        ? Math.max(30, Number(process.env.SENSOR_REPORTING_INTERVAL_MINUTES) * 4)
        : 30)
  ),
  SENSOR_DEFAULT_TIMEZONE_OFFSET: process.env.SENSOR_DEFAULT_TIMEZONE_OFFSET || '+05:30',

  // Statistical outlier detection
  MOISTURE_SPIKE_DELTA: 20.0, // Swings > 20% in 1 tick without irrigation are flagged

  // Weather & Rain-Skip Compensation
  WEATHER_CACHE_TTL_MS: 30 * 60 * 1000, // 30 minutes
  RAIN_SKIP_THRESHOLD_MM: 5.0,           // 5mm forecast rain triggers rain skip
  OPENWEATHER_API_KEY: process.env.OPENWEATHER_API_KEY || '',
  TOMORROW_API_KEY: process.env.TOMORROW_API_KEY || '',

  // Sarvam AI Indic LLM Configuration (Section 9)
  SARVAM_API_KEY: process.env.SARVAM_API_KEY || '',
  SARVAM_BASE_URL: process.env.SARVAM_BASE_URL || 'https://api.sarvam.ai/v1',
  SARVAM_MODEL: process.env.SARVAM_MODEL || 'sarvam-105b-conversations',

  // MQTT Topics
  MQTT_TOPIC_PREFIX: 'sasyam',
};

