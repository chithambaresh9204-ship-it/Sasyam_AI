/**
 * Sasyam AI - Data Cleaning & Normalization Layer
 * Handles unit normalization, timestamp consistency, sensor staleness/age calculation,
 * and linear interpolation for chart continuity.
 */
import { CONFIG } from '../config';

export interface TelemetryPoint {
  id?: number;
  timestamp: string;
  soilMoisturePct: number;
  soilTempC: number;
  batteryPct: number | null;
  batteryVoltage?: number | null;
  pumpState: string;
  dataOrigin?: string;
  isInterpolated?: boolean;
  flaggedAnomaly?: boolean;
}

/**
 * Parses timestamps consistently across UTC ('Z'), explicit offsets ('+05:30'),
 * SQLite 'YYYY-MM-DD HH:MM:SS' strings, epoch timestamps, and timezone-naive strings.
 */
export function parseConsistentTimestamp(value: unknown): Date | null {
  if (value instanceof Date) {
    return isNaN(value.getTime()) ? null : value;
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value < 1e12 ? value * 1000 : value;
    const d = new Date(ms);
    return isNaN(d.getTime()) ? null : d;
  }
  if (typeof value !== 'string') return null;

  const trimmed = value.trim();
  if (!trimmed) return null;

  // Normalize SQL space separator 'YYYY-MM-DD HH:MM:SS' -> 'YYYY-MM-DDTHH:MM:SS'
  const isoCandidate = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/.test(trimmed)
    ? trimmed.replace(' ', 'T')
    : trimmed;

  const hasExplicitZone = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(isoCandidate);
  const withZone =
    !hasExplicitZone && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/.test(isoCandidate)
      ? `${isoCandidate}${CONFIG.SENSOR_DEFAULT_TIMEZONE_OFFSET}`
      : isoCandidate;

  const parsed = new Date(withZone);
  return isNaN(parsed.getTime()) ? null : parsed;
}

export function getSensorThresholds(reportingIntervalMinutes?: number | null): {
  staleMinutes: number;
  offlineMinutes: number;
} {
  const baseStale = CONFIG.SENSOR_STALE_MINUTES;
  const baseOffline = CONFIG.SENSOR_OFFLINE_MINUTES;
  if (
    typeof reportingIntervalMinutes === 'number' &&
    Number.isFinite(reportingIntervalMinutes) &&
    reportingIntervalMinutes > baseStale
  ) {
    return {
      staleMinutes: reportingIntervalMinutes * 2,
      offlineMinutes: reportingIntervalMinutes * 4,
    };
  }
  return { staleMinutes: baseStale, offlineMinutes: baseOffline };
}

export function calculateSensorHealth(
  lastSeenIso: unknown,
  reportingIntervalMinutes?: number | null
): {
  ageMinutes: number;
  isStale: boolean;
  status: 'FRESH' | 'STALE' | 'OFFLINE';
} {
  const parsed = parseConsistentTimestamp(lastSeenIso);
  if (!parsed) {
    return { ageMinutes: 99999, isStale: true, status: 'OFFLINE' };
  }

  const lastSeenMs = parsed.getTime();
  const nowMs = Date.now();
  const diffMinutes = Math.max(0, Math.round(((nowMs - lastSeenMs) / 60000) * 10) / 10);
  const { staleMinutes, offlineMinutes } = getSensorThresholds(reportingIntervalMinutes);

  if (diffMinutes >= offlineMinutes) {
    return { ageMinutes: diffMinutes, isStale: true, status: 'OFFLINE' };
  } else if (diffMinutes >= staleMinutes) {
    return { ageMinutes: diffMinutes, isStale: true, status: 'STALE' };
  }

  return { ageMinutes: diffMinutes, isStale: false, status: 'FRESH' };
}

/**
 * Linearly interpolates gaps in time-series readings for UI chart continuity.
 * Strictly used for visualization, never for irrigation calculations (Section 5.1).
 */
export function interpolateTelemetryPoints(
  rawPoints: TelemetryPoint[],
  maxGapMinutes: number = 120,
  stepMinutes: number = 60
): TelemetryPoint[] {
  if (rawPoints.length <= 1) return rawPoints;

  // Sort ascending by timestamp
  const sorted = [...rawPoints].sort(
    (a, b) => new Date(a.timestamp).getTime() - new Date(b.timestamp).getTime()
  );

  const result: TelemetryPoint[] = [];

  for (let i = 0; i < sorted.length - 1; i++) {
    const current = sorted[i];
    const next = sorted[i + 1];
    result.push(current);

    const currentTimeMs = new Date(current.timestamp).getTime();
    const nextTimeMs = new Date(next.timestamp).getTime();
    const gapMinutes = (nextTimeMs - currentTimeMs) / (60 * 1000);

    // If gap is between 1.5 steps and maxGapMinutes, linearly interpolate missing ticks
    if (gapMinutes > stepMinutes * 1.5 && gapMinutes <= maxGapMinutes) {
      const stepsToInsert = Math.floor(gapMinutes / stepMinutes) - 1;

      for (let s = 1; s <= stepsToInsert; s++) {
        const factor = s / (stepsToInsert + 1);
        const interpTimeMs = currentTimeMs + factor * (nextTimeMs - currentTimeMs);
        const interpMoisture =
          current.soilMoisturePct + factor * (next.soilMoisturePct - current.soilMoisturePct);
        const interpTemp = current.soilTempC + factor * (next.soilTempC - current.soilTempC);
        const interpBattery =
          current.batteryPct != null && next.batteryPct != null
            ? Math.round((current.batteryPct + factor * (next.batteryPct - current.batteryPct)) * 10) / 10
            : null;

        result.push({
          timestamp: new Date(interpTimeMs).toISOString(),
          soilMoisturePct: Math.round(interpMoisture * 10) / 10,
          soilTempC: Math.round(interpTemp * 10) / 10,
          batteryPct: interpBattery,
          batteryVoltage: null,
          pumpState: current.pumpState,
          isInterpolated: true,
          flaggedAnomaly: false,
        });
      }
    }
  }

  // Push the final point
  result.push(sorted[sorted.length - 1]);
  return result;
}

