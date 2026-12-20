export type IrrigationAction = 'HOLD_OPTIMAL' | 'SKIP_RAIN' | 'REDUCE_DOSE' | 'IRRIGATE_FULL';

export interface IrrigationAdvisoryMetadata {
  mode: 'RULE_BASED' | 'UNAVAILABLE';
  version: string;
  predictionId: string | null;
  sensorSource: string | null;
  dataSource?: string | null;
  validationStatus?: string | null;
  isSimulated?: boolean;
  sensorTimestamp: string | null;
  sensorAgeMinutes: number | null;
  weatherSource: string | null;
  weatherOrigin?: string | null;
  weatherFetchedAt: string | null;
  weatherStatus: string;
  splitRecommended: boolean;
  nextIrrigationHours: number | null;
  nextIrrigationStatus: string;
  noAutomaticActuation: boolean;
}

export interface MLPredictionOutput {
  success: boolean;
  field: {
    id: string | number;
    name: string;
    cropType: string;
    cropStage: string;
    soilType: string;
    areaAcres: number;
    sensorId: string;
    fieldCapacityPct: number;
    wiltingPointPct: number;
    flowRateLitersPerMin: number | null;
    flowRateOrigin?: 'MEASURED' | 'DEMO_ESTIMATE' | null;
  };
  inputMoisturePct: number;
  awcScorePct: number;
  moistureDeficitPct: number;
  action: IrrigationAction;
  actionLabel: string;
  recommendedWaterMm: number;
  recommendedVolumeLiters: number;
  recommendedPumpDurationMin: number | null;
  pumpDurationFormatted: string;
  confidenceScore: number | null;
  weatherSummary: {
    ambientTempC: number | null;
    et0MmDay: number | null;
    etcMmDay: number | null;
    forecastRain48hMm: number | null;
    forecastRainProbPct: number | null;
    cropKc: number | null;
  };
  reasoning: {
    summary: string;
    soilAnalysis: string;
    cropDemand: string;
    weatherImpact: string;
    actionJustification: string;
  };
  advisoryMetadata?: IrrigationAdvisoryMetadata;
}

export function calculatePumpRuntimeMinutes(
  volumeLiters: number,
  flowRateLitersPerMin: number | null | undefined
): number | null {
  if (flowRateLitersPerMin === null || flowRateLitersPerMin === undefined) {
    return null;
  }
  if (
    !Number.isFinite(volumeLiters) ||
    volumeLiters < 0 ||
    !Number.isFinite(flowRateLitersPerMin) ||
    flowRateLitersPerMin <= 0
  ) {
    return null;
  }
  return volumeLiters / flowRateLitersPerMin;
}

export function formatPumpRuntime(runtimeMinutes: number | null | undefined): string {
  if (runtimeMinutes === null || runtimeMinutes === undefined || !Number.isFinite(runtimeMinutes) || runtimeMinutes < 0) {
    return 'Not configured';
  }
  const totalMins = Math.round(runtimeMinutes);
  const hrs = Math.floor(totalMins / 60);
  const mins = totalMins % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}
