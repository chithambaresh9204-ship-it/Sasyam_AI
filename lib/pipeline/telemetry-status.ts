import { db } from '../db';
import { getSensorThresholds, parseConsistentTimestamp } from './normalizer';
import { sanitizeSensorRecord } from './device-auth';

export type TelemetrySyncStatus =
  | 'SIMULATED_ACTIVE'
  | 'CONNECTED'
  | 'STALE'
  | 'VERIFICATION_REQUIRED'
  | 'OFFLINE'
  | 'NOT_REGISTERED';

export interface TelemetryHealthSummary {
  sensorId: string | null;
  fieldId: string;
  sensorRegistered: boolean;
  sensorAssignedToField: boolean;
  isSimulated: boolean;
  dataSource: 'SIMULATED' | 'HARDWARE' | string | null;
  validationStatus: string | null;
  syncStatus: TelemetrySyncStatus;
  syncLabel: string;
  ageMinutes: number | null;
  staleLimitMinutes: number;
  offlineLimitMinutes: number;
  lastSuccessfulSyncAt: string | null;
  lastRecordedAt: string | null;
  dataOrigin: string | null;
  diagnosticReason: string | null;
}

function formatAgeLabel(ageMinutes: number): string {
  if (ageMinutes < 60) return `${Math.round(ageMinutes)}m`;
  const hours = ageMinutes / 60;
  return `${Math.round(hours * 10) / 10}h`;
}

export function getSimulatedThresholds(): { staleMinutes: number; offlineMinutes: number } {
  const intervalSec = Math.max(5, Number(process.env.SIMULATION_INTERVAL_SECONDS || 60));
  const envStale = Number(process.env.SIMULATION_STALE_MINUTES || process.env.SENSOR_STALE_MINUTES || 0);
  const staleMinutes = envStale > 0 ? Math.max(1, envStale) : Math.max(15, (intervalSec / 60) * 3);
  return {
    staleMinutes,
    offlineMinutes: Math.max(30, staleMinutes * 2),
  };
}

export async function resolveFieldTelemetryState(
  field: { id: string; sensor_id: string | null },
  sensorRow: any | null,
  currentReadingRow: any | null
): Promise<{
  sensor: any | null;
  currentReading: any | null;
  telemetryHealth: TelemetryHealthSummary;
}> {
  const sensorId = field.sensor_id ? String(field.sensor_id).trim().toUpperCase() : null;
  const { staleMinutes: hwStaleMinutes, offlineMinutes: hwOfflineMinutes } = getSensorThresholds(
    sensorRow?.reporting_interval_min
  );
  const simThresholds = getSimulatedThresholds();

  if (!sensorId || !sensorRow) {
    return {
      sensor: null,
      currentReading: null,
      telemetryHealth: {
        sensorId,
        fieldId: field.id,
        sensorRegistered: false,
        sensorAssignedToField: false,
        isSimulated: false,
        dataSource: null,
        validationStatus: null,
        syncStatus: 'NOT_REGISTERED',
        syncLabel: 'Not Registered',
        ageMinutes: null,
        staleLimitMinutes: hwStaleMinutes,
        offlineLimitMinutes: hwOfflineMinutes,
        lastSuccessfulSyncAt: null,
        lastRecordedAt: null,
        dataOrigin: null,
        diagnosticReason: sensorId
          ? `Sensor node ${sensorId} is not registered in the sensor registry.`
          : 'No sensor node is assigned to this field.',
      },
    };
  }

  const sensorAssignedToField = String(sensorRow.field_id || '') === String(field.id);
  if (!sensorAssignedToField) {
    return {
      sensor: sanitizeSensorRecord({ ...sensorRow, status: 'OFFLINE' }),
      currentReading: null,
      telemetryHealth: {
        sensorId,
        fieldId: field.id,
        sensorRegistered: true,
        sensorAssignedToField: false,
        isSimulated: false,
        dataSource: sensorRow.data_source || null,
        validationStatus: null,
        syncStatus: 'VERIFICATION_REQUIRED',
        syncLabel: 'Verification Required',
        ageMinutes: null,
        staleLimitMinutes: hwStaleMinutes,
        offlineLimitMinutes: hwOfflineMinutes,
        lastSuccessfulSyncAt: null,
        lastRecordedAt: null,
        dataOrigin: null,
        diagnosticReason: `Sensor ${sensorId} is assigned to field '${sensorRow.field_id || 'unassigned'}', not this plot.`,
      },
    };
  }

  const [latestIngestion, lastAccepted] = await Promise.all([
    db.get<{
      status: string;
      reason_code: string;
      reason_detail: string | null;
      source: string;
      timestamp: any;
    }>(
      `SELECT status, reason_code, reason_detail, source, timestamp
       FROM ingestion_log
       WHERE sensor_id = ? AND field_id = ?
       ORDER BY id DESC LIMIT 1`,
      [sensorId, field.id]
    ),
    db.get<{ timestamp: any; source: string }>(
      `SELECT timestamp, source FROM ingestion_log
       WHERE sensor_id = ? AND field_id = ? AND status = 'ACCEPTED'
         AND LOWER(source) IN ('simulator', 'rest', 'mqtt', 'batch')
       ORDER BY id DESC LIMIT 1`,
      [sensorId, field.id]
    ),
  ]);

  const lastAcceptedSyncDate = parseConsistentTimestamp(lastAccepted?.timestamp);
  const lastSuccessfulSyncAt = lastAcceptedSyncDate
    ? lastAcceptedSyncDate.toISOString()
    : sensorRow.last_seen
    ? parseConsistentTimestamp(sensorRow.last_seen)?.toISOString() ?? null
    : null;

  const readingDate = currentReadingRow ? parseConsistentTimestamp(currentReadingRow.timestamp) : null;
  const lastRecordedAt = readingDate ? readingDate.toISOString() : lastSuccessfulSyncAt;
  const dataOrigin = currentReadingRow ? String(currentReadingRow.data_origin || '').toUpperCase() : '';
  const dataSource = currentReadingRow?.data_source || (dataOrigin === 'SIMULATED' ? 'SIMULATED' : 'HARDWARE');
  const isSimulatedOrigin = ['SIMULATED', 'DEMO_SIMULATED', 'DEMO_RESTORED'].includes(dataOrigin);
  const staleLimit = isSimulatedOrigin ? Math.max(hwStaleMinutes, simThresholds.staleMinutes) : hwStaleMinutes;
  const offlineLimit = isSimulatedOrigin ? Math.max(hwOfflineMinutes, simThresholds.offlineMinutes) : hwOfflineMinutes;

  const activeSyncAge = lastAcceptedSyncDate
    ? Math.max(0, (Date.now() - lastAcceptedSyncDate.getTime()) / 60000)
    : sensorRow.last_seen
    ? (() => {
        const ls = parseConsistentTimestamp(sensorRow.last_seen);
        return ls ? Math.max(0, (Date.now() - ls.getTime()) / 60000) : null;
      })()
    : null;

  const truthfulSensorStatus =
    activeSyncAge === null
      ? 'OFFLINE'
      : activeSyncAge >= offlineLimit
      ? 'OFFLINE'
      : activeSyncAge >= staleLimit
      ? 'STALE'
      : isSimulatedOrigin || String(lastAccepted?.source || '').toLowerCase() === 'simulator'
      ? 'SIMULATED_ACTIVE'
      : 'ONLINE';

  const normalizedSensor = sanitizeSensorRecord({
    ...sensorRow,
    status: truthfulSensorStatus,
  });

  if (!currentReadingRow || !readingDate) {
    const rejectedSummary =
      latestIngestion?.status === 'REJECTED'
        ? `Latest telemetry from ${sensorId} was rejected (${latestIngestion.reason_code}): ${latestIngestion.reason_detail || 'validation failed'}.`
        : `Awaiting initial software simulation reading for sensor ${sensorId}.`;
    return {
      sensor: normalizedSensor,
      currentReading: null,
      telemetryHealth: {
        sensorId,
        fieldId: field.id,
        sensorRegistered: true,
        sensorAssignedToField: true,
        isSimulated: true,
        dataSource: sensorRow.data_source || 'SIMULATED',
        validationStatus: null,
        syncStatus: latestIngestion?.status === 'REJECTED' ? 'VERIFICATION_REQUIRED' : 'OFFLINE',
        syncLabel: latestIngestion?.status === 'REJECTED' ? 'Validation Failed' : 'Awaiting Simulation',
        ageMinutes: null,
        staleLimitMinutes: staleLimit,
        offlineLimitMinutes: offlineLimit,
        lastSuccessfulSyncAt,
        lastRecordedAt,
        dataOrigin: null,
        diagnosticReason: rejectedSummary,
      },
    };
  }

  const ageMinutesRaw = (Date.now() - readingDate.getTime()) / 60000;
  const ageMinutes = Number.isFinite(ageMinutesRaw) ? Math.round(ageMinutesRaw * 10) / 10 : null;
  const isStaleFlag = Boolean(currentReadingRow.is_stale);
  const readingStatus = String(currentReadingRow.status || '').toUpperCase();
  const validationStatus = String(
    currentReadingRow.validation_status ||
      (dataOrigin === 'SIMULATED' ? 'SIMULATED_VALID' : dataOrigin === 'LIVE_INGEST' ? 'HARDWARE_VERIFIED' : '')
  ).toUpperCase();

  let hasAcceptedIngestion = false;
  if (['SIMULATED', 'LIVE_INGEST', 'DEMO_SIMULATED'].includes(dataOrigin)) {
    const windowStart = new Date(readingDate.getTime() - 1000).toISOString();
    const windowEnd = new Date(readingDate.getTime() + 1000).toISOString();
    const acceptedRow = await db.get<{ timestamp: any }>(
      `SELECT timestamp FROM ingestion_log
       WHERE sensor_id = ? AND field_id = ?
         AND timestamp >= ? AND timestamp <= ?
         AND status = 'ACCEPTED' AND LOWER(source) IN ('simulator', 'rest', 'mqtt', 'batch')
       LIMIT 1`,
      [sensorId, field.id, windowStart, windowEnd]
    );
    hasAcceptedIngestion = Boolean(acceptedRow);
  }

  const maxAgeMinutes =
    dataOrigin === 'DEMO_RESTORED' || dataOrigin === 'DEMO_SIMULATED'
      ? 24 * 60
      : dataOrigin === 'SIMULATED'
      ? staleLimit
      : dataOrigin === 'LIVE_INGEST'
      ? hwStaleMinutes
      : -1;

  const validationOk =
    dataOrigin === 'SIMULATED' ? validationStatus === 'SIMULATED_VALID' : true;

  const isFreshAndValid =
    ageMinutes !== null &&
    ageMinutes >= 0 &&
    ageMinutes <= maxAgeMinutes &&
    readingStatus === 'FRESH' &&
    !isStaleFlag &&
    validationOk &&
    (dataOrigin === 'DEMO_RESTORED' || hasAcceptedIngestion);

  if (isFreshAndValid) {
    const formattedReading = {
      ...currentReadingRow,
      timestamp: readingDate.toISOString(),
      soil_moisture_pct: Number(currentReadingRow.soil_moisture_pct),
      soil_temp_c: Number(currentReadingRow.soil_temp_c),
      battery_pct:
        currentReadingRow.battery_pct !== null && currentReadingRow.battery_pct !== undefined
          ? Number(currentReadingRow.battery_pct)
          : null,
      battery_voltage:
        currentReadingRow.battery_voltage !== null && currentReadingRow.battery_voltage !== undefined
          ? Number(currentReadingRow.battery_voltage)
          : null,
      ambient_temp_c:
        currentReadingRow.ambient_temp_c !== null && currentReadingRow.ambient_temp_c !== undefined
          ? Number(currentReadingRow.ambient_temp_c)
          : null,
      ambient_humidity_pct:
        currentReadingRow.ambient_humidity_pct !== null && currentReadingRow.ambient_humidity_pct !== undefined
          ? Number(currentReadingRow.ambient_humidity_pct)
          : null,
      wind_speed_kmh:
        currentReadingRow.wind_speed_kmh !== null && currentReadingRow.wind_speed_kmh !== undefined
          ? Number(currentReadingRow.wind_speed_kmh)
          : null,
      rainfall_mm:
        currentReadingRow.rainfall_mm !== null && currentReadingRow.rainfall_mm !== undefined
          ? Number(currentReadingRow.rainfall_mm)
          : null,
      age_minutes: ageMinutes,
      is_stale: false,
      status: 'FRESH',
      data_source: isSimulatedOrigin ? 'SIMULATED' : 'HARDWARE',
      validation_status: validationStatus || (isSimulatedOrigin ? 'SIMULATED_VALID' : 'HARDWARE_VERIFIED'),
    };

    const syncStatus: TelemetrySyncStatus = isSimulatedOrigin ? 'SIMULATED_ACTIVE' : 'CONNECTED';
    const syncLabel =
      dataOrigin === 'SIMULATED'
        ? 'Simulated Active'
        : dataOrigin === 'LIVE_INGEST'
        ? 'Recently Synced'
        : 'Demo Synced';

    return {
      sensor: normalizedSensor,
      currentReading: formattedReading,
      telemetryHealth: {
        sensorId,
        fieldId: field.id,
        sensorRegistered: true,
        sensorAssignedToField: true,
        isSimulated: isSimulatedOrigin,
        dataSource: isSimulatedOrigin ? 'SIMULATED' : 'HARDWARE',
        validationStatus: formattedReading.validation_status,
        syncStatus,
        syncLabel,
        ageMinutes,
        staleLimitMinutes: staleLimit,
        offlineLimitMinutes: offlineLimit,
        lastSuccessfulSyncAt: lastSuccessfulSyncAt || readingDate.toISOString(),
        lastRecordedAt: readingDate.toISOString(),
        dataOrigin,
        diagnosticReason: null,
      },
    };
  }

  let syncStatus: TelemetrySyncStatus = 'OFFLINE';
  let syncLabel = 'Offline';
  let diagnosticReason = `Sensor ${sensorId} has no current valid reading.`;

  if (ageMinutes !== null && ageMinutes < 0) {
    syncStatus = 'VERIFICATION_REQUIRED';
    syncLabel = 'Verification Required';
    diagnosticReason = `Latest reading timestamp for ${sensorId} is in the future relative to UTC server time.`;
  } else if (dataOrigin === 'SIMULATED' && validationStatus !== 'SIMULATED_VALID') {
    syncStatus = 'VERIFICATION_REQUIRED';
    syncLabel = 'Simulation Invalid';
    diagnosticReason = `Simulated reading for ${sensorId} failed simulation validation (${validationStatus}).`;
  } else if (dataOrigin === 'DEMO_RESTORED') {
    syncStatus = 'VERIFICATION_REQUIRED';
    syncLabel = 'Awaiting Simulation';
    diagnosticReason = `Stored demo snapshot for ${sensorId} is ${ageMinutes !== null ? formatAgeLabel(ageMinutes) : 'old'}; waiting for the telemetry simulation service to generate fresh readings.`;
  } else if (!hasAcceptedIngestion && ['SIMULATED', 'LIVE_INGEST', 'DEMO_SIMULATED'].includes(dataOrigin)) {
    syncStatus = 'VERIFICATION_REQUIRED';
    syncLabel = 'Verification Required';
    diagnosticReason =
      latestIngestion?.status === 'REJECTED'
        ? `Latest telemetry from ${sensorId} failed validation (${latestIngestion.reason_code}): ${latestIngestion.reason_detail || 'validation failed'}.`
        : `Reading from ${sensorId} is awaiting ingestion audit validation.`;
  } else if (ageMinutes !== null && ageMinutes >= offlineLimit) {
    syncStatus = 'OFFLINE';
    syncLabel = isSimulatedOrigin ? 'Simulator Paused' : 'Offline';
    diagnosticReason = `No recent telemetry for ${sensorId} (last reading ${formatAgeLabel(ageMinutes)} ago; threshold ${offlineLimit}m).`;
  } else {
    syncStatus = 'STALE';
    syncLabel = 'Stale';
    diagnosticReason = `Latest reading from ${sensorId} is stale (${ageMinutes !== null ? `${ageMinutes}m` : 'unknown'} old; freshness limit ${staleLimit}m).`;
  }

  return {
    sensor: normalizedSensor,
    currentReading: null,
    telemetryHealth: {
      sensorId,
      fieldId: field.id,
      sensorRegistered: true,
      sensorAssignedToField: true,
      isSimulated: isSimulatedOrigin,
      dataSource,
      validationStatus: validationStatus || null,
      syncStatus,
      syncLabel,
      ageMinutes,
      staleLimitMinutes: staleLimit,
      offlineLimitMinutes: offlineLimit,
      lastSuccessfulSyncAt,
      lastRecordedAt,
      dataOrigin,
      diagnosticReason,
    },
  };
}
