import { MLPredictionOutput } from './predictor';

export interface KeyDriver {
  feature: string;
  importance: null;
  direction: 'CRITICAL_DEFICIT' | 'HIGH_CONSUMPTION' | 'RAIN_OFFSET' | 'SOIL_BUFFER' | 'OPTIMAL_HOLD';
  insight: string;
}

export interface SerializedPredictionContext {
  model_id: string;
  advisory_mode: 'RULE_BASED' | 'UNAVAILABLE';
  inputs: {
    field_id: string | number;
    field_name: string;
    crop_type: string;
    crop_stage: string;
    soil_type: string;
    area_acres: number;
    soil_moisture_pct: number | null;
    field_capacity_pct: number | null;
    wilting_point_pct: number | null;
    ambient_temp_c: number | null;
    et0_mm_day: number | null;
    etc_mm_day: number | null;
    forecast_rain_48h_mm: number | null;
    forecast_rain_prob_pct: number | null;
    crop_kc: number | null;
  };
  outputs: {
    action: string;
    action_label: string;
    recommended_water_mm: number | null;
    recommended_volume_liters: number | null;
    recommended_pump_duration_min: number | null;
    pump_duration_formatted: string | null;
    awc_score_pct: number | null;
    moisture_deficit_pct: number | null;
    confidence_score: null;
  };
  key_drivers: KeyDriver[];
  historical_baselines: {
    avg_weekly_irrigation_mm: null;
    seasonal_water_consumed_liters: null;
    pump_discharge_rate_mm_hr: number | null;
    liters_per_acre_mm: number;
  };
  agronomic_benchmarks: {
    pwp_boundary_threshold: number;
    management_allowed_depletion_pct: number;
    effective_rain_infiltration_factor: number;
  };
}

export function serializePredictionContext(pred: MLPredictionOutput): SerializedPredictionContext {
  const { field, weatherSummary, advisoryMetadata } = pred;
  const litersPerAcreMm = 4046.86;
  const flowRate = field.flowRateLitersPerMin;
  const pumpRateMmPerHour = flowRate && field.areaAcres > 0
    ? (flowRate * 60) / (field.areaAcres * litersPerAcreMm)
    : null;
  const keyDrivers: KeyDriver[] = [];

  if (pred.success) {
    keyDrivers.push({
      feature: 'Root-Zone Water Balance',
      importance: null,
      direction: pred.awcScorePct < 50 ? 'CRITICAL_DEFICIT' : 'OPTIMAL_HOLD',
      insight: `Rule-based soil-water check: current available-water score is ${pred.awcScorePct}%; management trigger is 50%.`,
    });

    if (weatherSummary.forecastRain48hMm !== null) {
      keyDrivers.push({
        feature: '48-hour Weather Forecast',
        importance: null,
        direction: weatherSummary.forecastRain48hMm >= 5 ? 'RAIN_OFFSET' : 'CRITICAL_DEFICIT',
        insight: `Forecast rainfall is ${weatherSummary.forecastRain48hMm} mm${weatherSummary.forecastRainProbPct === null ? '' : ` with ${weatherSummary.forecastRainProbPct}% probability`}.`,
      });
    }

    keyDrivers.push({
      feature: 'Crop Water Demand',
      importance: null,
      direction: 'HIGH_CONSUMPTION',
      insight: weatherSummary.etcMmDay === null
        ? 'Crop evapotranspiration could not be calculated from verified weather inputs.'
        : `Estimated crop evapotranspiration is ${weatherSummary.etcMmDay} mm/day.`,
    });
  }

  return {
    model_id: advisoryMetadata?.version ?? 'unavailable',
    advisory_mode: pred.success ? 'RULE_BASED' : 'UNAVAILABLE',
    inputs: {
      field_id: field.id,
      field_name: field.name,
      crop_type: field.cropType,
      crop_stage: field.cropStage,
      soil_type: field.soilType,
      area_acres: field.areaAcres,
      soil_moisture_pct: pred.success ? pred.inputMoisturePct : null,
      field_capacity_pct: pred.success ? field.fieldCapacityPct : null,
      wilting_point_pct: pred.success ? field.wiltingPointPct : null,
      ambient_temp_c: weatherSummary.ambientTempC,
      et0_mm_day: weatherSummary.et0MmDay,
      etc_mm_day: weatherSummary.etcMmDay,
      forecast_rain_48h_mm: weatherSummary.forecastRain48hMm,
      forecast_rain_prob_pct: weatherSummary.forecastRainProbPct,
      crop_kc: weatherSummary.cropKc,
    },
    outputs: {
      action: pred.success ? pred.action : 'UNAVAILABLE',
      action_label: pred.success ? pred.actionLabel : 'No verified advisory is available.',
      recommended_water_mm: pred.success ? pred.recommendedWaterMm : null,
      recommended_volume_liters: pred.success ? pred.recommendedVolumeLiters : null,
      recommended_pump_duration_min: pred.success ? pred.recommendedPumpDurationMin : null,
      pump_duration_formatted: pred.success ? pred.pumpDurationFormatted : null,
      awc_score_pct: pred.success ? pred.awcScorePct : null,
      moisture_deficit_pct: pred.success ? pred.moistureDeficitPct : null,
      confidence_score: null,
    },
    key_drivers: keyDrivers,
    historical_baselines: {
      avg_weekly_irrigation_mm: null,
      seasonal_water_consumed_liters: null,
      pump_discharge_rate_mm_hr: pumpRateMmPerHour,
      liters_per_acre_mm: litersPerAcreMm,
    },
    agronomic_benchmarks: {
      pwp_boundary_threshold: Number((field.wiltingPointPct + 1.5).toFixed(1)),
      management_allowed_depletion_pct: 50,
      effective_rain_infiltration_factor: 0.8,
    },
  };
}
