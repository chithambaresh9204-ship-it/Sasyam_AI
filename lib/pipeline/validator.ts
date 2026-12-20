/**
 * Sasyam AI - Telemetry Pipeline Validator
 * Implements schema checks, physical bounds, registered device verification,
 * deduplication, and statistical outlier/jump detection.
 */
import { CONFIG } from '../config';
import { db } from '../db';
import { parseConsistentTimestamp } from './normalizer';
import { verifySensorDeviceToken } from './device-auth';

export interface TelemetryPayload {
  sensorId: string;
  fieldId: string;
  timestamp: string;
  soilMoisturePct: number;
  soilTempC: number;
  batteryPct: number | null;
  batteryVoltage: number | null;
  pumpState?: 'ON' | 'OFF' | 'AUTO';
  reportingIntervalMin?: number | null;
}

export interface ValidationResult {
  isValid: boolean;
  isFlagged: boolean;
  reasonCode: string;
  reasonDetail: string;
  normalizedPayload?: TelemetryPayload;
}

function parseFiniteMetric(val: unknown): number | null {
  if (typeof val === 'number') return Number.isFinite(val) ? val : null;
  if (typeof val === 'string' && val.trim() !== '') {
    const parsed = Number(val);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export async function validateTelemetryPayload(
  raw: any,
  source: 'mqtt' | 'rest' | 'batch' = 'rest',
  options: { dataOrigin?: 'LIVE_INGEST' | 'DEMO_SIMULATED' } = {}
): Promise<ValidationResult> {
  // 1. Schema check
  if (!raw || typeof raw !== 'object') {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'SCHEMA_ERROR',
      reasonDetail: 'Payload must be a non-null JSON object',
    };
  }

  const rawSensorId = raw.sensorId ?? raw.sensor_id;
  const rawFieldId = raw.fieldId ?? raw.field_id;
  const rawTimestamp = raw.timestamp ?? raw.recordedAt ?? raw.ts;
  const rawMoisture = raw.soilMoisturePct ?? raw.soil_moisture_pct ?? raw.moisture;
  const rawTemp = raw.soilTempC ?? raw.soil_temp_c ?? raw.temperature;
  const rawBatteryPct = raw.batteryPct ?? raw.battery_pct;
  const rawBatteryVoltage = raw.batteryVoltage ?? raw.battery_voltage;
  const pumpState = raw.pumpState ?? raw.pump_state;
  const presentedToken = raw.deviceToken ?? raw.device_token;

  if (!rawSensorId || typeof rawSensorId !== 'string' || !rawSensorId.trim()) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'SCHEMA_ERROR',
      reasonDetail: 'Missing or invalid sensorId string',
    };
  }

  if (!rawFieldId || typeof rawFieldId !== 'string' || !rawFieldId.trim()) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'SCHEMA_ERROR',
      reasonDetail: 'Missing or invalid fieldId string',
    };
  }

  const parsedDate = parseConsistentTimestamp(rawTimestamp);
  if (!rawTimestamp || !parsedDate) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'INVALID_TIMESTAMP',
      reasonDetail: 'Invalid or unparseable reading timestamp format (expected ISO 8601 UTC or +05:30)',
    };
  }

  // Guard against clock skew > 5 minutes in the future
  if (parsedDate.getTime() - Date.now() > 5 * 60 * 1000) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'INVALID_TIMESTAMP',
      reasonDetail: `Reading timestamp '${parsedDate.toISOString()}' is in the future relative to server UTC time`,
    };
  }

  const soilMoisturePct = parseFiniteMetric(rawMoisture);
  if (soilMoisturePct === null) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'SCHEMA_ERROR',
      reasonDetail: 'soilMoisturePct must be a valid number',
    };
  }

  const soilTempC = parseFiniteMetric(rawTemp);
  if (soilTempC === null) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'SCHEMA_ERROR',
      reasonDetail: 'soilTempC must be a valid number',
    };
  }

  let batteryPct: number | null = null;
  if (rawBatteryPct !== undefined && rawBatteryPct !== null && rawBatteryPct !== '') {
    batteryPct = parseFiniteMetric(rawBatteryPct);
    if (batteryPct === null) {
      return {
        isValid: false,
        isFlagged: false,
        reasonCode: 'SCHEMA_ERROR',
        reasonDetail: 'batteryPct must be a valid number when provided',
      };
    }
  }

  let batteryVoltage: number | null = null;
  if (rawBatteryVoltage !== undefined && rawBatteryVoltage !== null && rawBatteryVoltage !== '') {
    batteryVoltage = parseFiniteMetric(rawBatteryVoltage);
    if (batteryVoltage === null) {
      return {
        isValid: false,
        isFlagged: false,
        reasonCode: 'SCHEMA_ERROR',
        reasonDetail: 'batteryVoltage must be a valid number when provided',
      };
    }
  }

  const uppercaseSensorId = rawSensorId.trim().toUpperCase();
  const normalizedFieldId = rawFieldId.trim();

  // 2. Physical bounds check (Section 2.3 & 5.2)
  const {
    SOIL_MOISTURE_MIN,
    SOIL_MOISTURE_MAX,
    SOIL_TEMP_MIN,
    SOIL_TEMP_MAX,
    BATTERY_MIN,
    BATTERY_MAX,
    BATTERY_VOLTAGE_MIN,
    BATTERY_VOLTAGE_MAX,
  } = CONFIG.BOUNDS;

  if (soilMoisturePct < SOIL_MOISTURE_MIN || soilMoisturePct > SOIL_MOISTURE_MAX) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'BOUNDS_EXCEEDED',
      reasonDetail: `Soil moisture ${soilMoisturePct}% is outside physically possible range [${SOIL_MOISTURE_MIN}, ${SOIL_MOISTURE_MAX}]`,
    };
  }

  if (batteryPct !== null && (batteryPct < BATTERY_MIN || batteryPct > BATTERY_MAX)) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'BOUNDS_EXCEEDED',
      reasonDetail: `Battery percentage ${batteryPct}% is outside valid range [${BATTERY_MIN}, ${BATTERY_MAX}]`,
    };
  }

  if (batteryVoltage !== null && (batteryVoltage < BATTERY_VOLTAGE_MIN || batteryVoltage > BATTERY_VOLTAGE_MAX)) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'BOUNDS_EXCEEDED',
      reasonDetail: `Battery voltage ${batteryVoltage}V is outside valid range [${BATTERY_VOLTAGE_MIN}, ${BATTERY_VOLTAGE_MAX}]`,
    };
  }

  if (soilTempC < SOIL_TEMP_MIN || soilTempC > SOIL_TEMP_MAX) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'BOUNDS_EXCEEDED',
      reasonDetail: `Soil temperature ${soilTempC}°C is outside plausible agronomic range [${SOIL_TEMP_MIN}, ${SOIL_TEMP_MAX}]`,
    };
  }

  // 3. Sensor and Field existence + association + fail-closed device auth check
  const sensor = await db.get<{
    id: string;
    field_id: string | null;
    device_token?: string | null;
    device_token_hash?: string | null;
    reporting_interval_min?: number | null;
  }>(
    'SELECT id, field_id, device_token, device_token_hash, reporting_interval_min FROM sensors WHERE id = ?',
    [uppercaseSensorId]
  );

  if (!sensor) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'UNREGISTERED_DEVICE',
      reasonDetail: `Sensor '${uppercaseSensorId}' is not registered in the system`,
    };
  }

  if (!sensor.field_id) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'SENSOR_UNASSIGNED',
      reasonDetail: `Sensor '${uppercaseSensorId}' is registered but not assigned to any field`,
    };
  }

  if (sensor.field_id !== normalizedFieldId) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'FIELD_MISMATCH',
      reasonDetail: `Sensor '${uppercaseSensorId}' belongs to field '${sensor.field_id}', not '${normalizedFieldId}'`,
    };
  }

  const assignedField = await db.get<{ id: string; sensor_id: string }>(
    'SELECT id, sensor_id FROM fields WHERE id = ?',
    [normalizedFieldId]
  );
  if (!assignedField) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'FIELD_NOT_FOUND',
      reasonDetail: `Target field '${normalizedFieldId}' does not exist`,
    };
  }
  if (String(assignedField.sensor_id || '').trim().toUpperCase() !== uppercaseSensorId) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'FIELD_MISMATCH',
      reasonDetail: `Field '${normalizedFieldId}' is paired with sensor '${assignedField.sensor_id}', not '${uppercaseSensorId}'`,
    };
  }

  if (options.dataOrigin !== 'DEMO_SIMULATED') {
    const authResult = verifySensorDeviceToken(sensor, presentedToken);
    if (!authResult.ok) {
      return {
        isValid: false,
        isFlagged: false,
        reasonCode: authResult.reasonCode,
        reasonDetail: authResult.detail,
      };
    }
  }

  // 4. Deduplication check by (sensorId, timestamp) (Section 2.5)
  const isoTimestamp = parsedDate.toISOString();
  const windowStart = new Date(parsedDate.getTime() - 1000).toISOString();
  const windowEnd = new Date(parsedDate.getTime() + 1000).toISOString();
  const existingReading = await db.get<{ id: number }>(
    'SELECT id FROM telemetry_history WHERE sensor_id = ? AND timestamp >= ? AND timestamp <= ? LIMIT 1',
    [uppercaseSensorId, windowStart, windowEnd]
  );

  if (existingReading) {
    return {
      isValid: false,
      isFlagged: false,
      reasonCode: 'DUPLICATE_PACKET',
      reasonDetail: `Packet with sensorId '${uppercaseSensorId}' and timestamp '${isoTimestamp}' already ingested`,
    };
  }

  // 5. Statistical outlier / jump check (Section 5.2)
  let isFlagged = false;
  let reasonCode = 'OK';
  let reasonDetail = 'Telemetry packet validated successfully';

  const lastReading = await db.get<{ soil_moisture_pct: number; pump_state: string }>(
    'SELECT soil_moisture_pct, pump_state FROM current_reading WHERE sensor_id = ?',
    [uppercaseSensorId]
  );

  if (lastReading) {
    const delta = Math.abs(soilMoisturePct - Number(lastReading.soil_moisture_pct));
    const pumpActive = pumpState === 'ON' || lastReading.pump_state === 'ON';

    if (delta > CONFIG.MOISTURE_SPIKE_DELTA && !pumpActive) {
      isFlagged = true;
      reasonCode = 'STATISTICAL_OUTLIER';
      reasonDetail = `Unlikely moisture jump of ${delta.toFixed(1)}% (from ${lastReading.soil_moisture_pct}% to ${soilMoisturePct}%) in single tick with pump OFF. Flagged for review.`;
    }
  }

  const normalizedPump =
    pumpState === 'ON' || pumpState === 'OFF' || pumpState === 'AUTO' ? pumpState : 'OFF';

  return {
    isValid: true,
    isFlagged,
    reasonCode,
    reasonDetail,
    normalizedPayload: {
      sensorId: uppercaseSensorId,
      fieldId: normalizedFieldId,
      timestamp: isoTimestamp,
      soilMoisturePct: Math.round(soilMoisturePct * 100) / 100,
      soilTempC: Math.round(soilTempC * 100) / 100,
      batteryPct: batteryPct !== null ? Math.round(batteryPct * 10) / 10 : null,
      batteryVoltage: batteryVoltage !== null ? Math.round(batteryVoltage * 100) / 100 : null,
      pumpState: normalizedPump,
      reportingIntervalMin: sensor.reporting_interval_min ?? null,
    },
  };
}

