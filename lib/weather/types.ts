/**
 * Sasyam AI - Normalized Weather Integration Types
 */

export interface WeatherCurrent {
  tempC: number;
  humidityPct: number;
  windSpeedKmh?: number;
  conditions?: string;
}

export interface WeatherHourlyPoint {
  time: string;
  temp_c?: number;
  humidity_pct?: number;
  wind_speed_kmh?: number;
  rain_mm?: number;
  rain_probability_pct?: number;
  et0_mm?: number;
  solar_radiation_wm2?: number;
}

export interface WeatherForecastDay {
  date: string;
  tempC: number;
  minTempC?: number;
  maxTempC?: number;
  rainMm: number;
  rainProbabilityPct: number;
  et0MmDay?: number;
  conditions?: string;
  hourly?: WeatherHourlyPoint[];
}

export interface NormalizedWeatherResponse {
  fieldId: string;
  fetchedAt: string;
  current: WeatherCurrent;
  forecast: WeatherForecastDay[];
  source: 'openweathermap' | 'tomorrow_io' | 'open_meteo' | 'cache_stale' | 'simulated_provider';
  isStale?: boolean;
  dataOrigin?: 'PROVIDER_API' | 'DEMO_RESTORED' | 'SIMULATED';
  syncError?: string | null;
}

export interface RainSkipEvaluation {
  fieldId: string;
  cropType: string;
  cropStage: string;
  soilMoisturePct: number;
  fieldCapacityPct: number;
  wiltingPointPct: number;
  forecastRainMm48h: number;
  maxRainProbabilityPct: number;
  thresholdMm: number;
  recommendation: 'SKIP_IRRIGATION' | 'REDUCE_IRRIGATION' | 'PROCEED_IRRIGATION';
  recommendedDoseMm: number;
  standardDoseMm: number;
  waterSavedLiters: number;
  reason: string;
  weatherWarning?: string | null;
  evaluatedAt: string;
}

