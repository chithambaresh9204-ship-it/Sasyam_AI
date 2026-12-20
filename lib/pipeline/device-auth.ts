import crypto from 'crypto';
import { db } from '@/lib/db';

export interface GeneratedDeviceCredential {
  sensorId: string;
  deviceToken: string;
  tokenHash: string;
  tokenPrefix: string;
  createdAt: string;
}

export interface DeviceAuthResult {
  authenticated: boolean;
  statusCode: number;
  reasonCode: string;
  detail: string;
  sensorId?: string;
  fieldId?: string;
}

export function hashDeviceToken(rawToken: string): string {
  return crypto.createHash('sha256').update(rawToken, 'utf8').digest('hex');
}

export function generateSensorDeviceToken(
  sensorId: string,
  now: Date = new Date()
): GeneratedDeviceCredential {
  const randomPart = crypto.randomBytes(24).toString('base64url');
  const deviceToken = `sasyam_dev_${randomPart}`;
  return {
    sensorId: sensorId.trim().toUpperCase(),
    deviceToken,
    tokenHash: hashDeviceToken(deviceToken),
    tokenPrefix: deviceToken.slice(0, 16),
    createdAt: now.toISOString(),
  };
}

export function safeEqualStrings(expected: string, actual: string): boolean {
  const expectedDigest = crypto.createHash('sha256').update(expected, 'utf8').digest();
  const actualDigest = crypto.createHash('sha256').update(actual, 'utf8').digest();
  return expectedDigest.length === actualDigest.length && crypto.timingSafeEqual(expectedDigest, actualDigest);
}

/**
 * Verifies a presented device token against stored SHA-256 hash (or legacy plaintext migrated in-memory).
 * Fails closed whenever the sensor has no provisioned credential or token is missing/invalid.
 */
export function verifySensorDeviceToken(
  sensor: {
    id: string;
    device_token_hash?: string | null;
    device_token?: string | null;
  },
  presentedToken: unknown
): { ok: boolean; reasonCode: string; detail: string } {
  const storedHashRaw =
    typeof sensor.device_token_hash === 'string' && sensor.device_token_hash.trim()
      ? sensor.device_token_hash.trim().toLowerCase()
      : typeof sensor.device_token === 'string' && sensor.device_token.trim()
        ? hashDeviceToken(sensor.device_token.trim())
        : null;

  if (!storedHashRaw) {
    return {
      ok: false,
      reasonCode: 'AUTH_FAILED',
      detail: `Sensor '${sensor.id}' has no provisioned device credential; public LIVE_INGEST is disabled until a token is generated.`,
    };
  }

  if (typeof presentedToken !== 'string' || !presentedToken.trim()) {
    return {
      ok: false,
      reasonCode: 'AUTH_FAILED',
      detail: `Missing required device credential for sensor '${sensor.id}'.`,
    };
  }

  const presentedHash = hashDeviceToken(presentedToken.trim());
  const expectedBuf = Buffer.from(storedHashRaw, 'utf8');
  const actualBuf = Buffer.from(presentedHash, 'utf8');
  if (expectedBuf.length !== actualBuf.length || !crypto.timingSafeEqual(expectedBuf, actualBuf)) {
    return {
      ok: false,
      reasonCode: 'AUTH_FAILED',
      detail: `Sensor authentication failed for '${sensor.id}'.`,
    };
  }

  return { ok: true, reasonCode: 'OK', detail: 'Authenticated sensor device.' };
}

/**
 * Full synchronous device-credential and sensor-to-field binding check for public LIVE_INGEST endpoints.
 */
export async function authenticateIngestionItem(
  rawPayload: any,
  headerToken?: string | null
): Promise<DeviceAuthResult> {
  if (!rawPayload || typeof rawPayload !== 'object' || Array.isArray(rawPayload)) {
    return {
      authenticated: false,
      statusCode: 400,
      reasonCode: 'SCHEMA_ERROR',
      detail: 'Payload must be a valid JSON object.',
    };
  }

  const rawSensorId = rawPayload.sensorId ?? rawPayload.sensor_id;
  const rawFieldId = rawPayload.fieldId ?? rawPayload.field_id;
  if (typeof rawSensorId !== 'string' || !rawSensorId.trim() || typeof rawFieldId !== 'string' || !rawFieldId.trim()) {
    return {
      authenticated: false,
      statusCode: 400,
      reasonCode: 'SCHEMA_ERROR',
      detail: 'sensorId and fieldId are required strings.',
    };
  }

  const uppercaseSensorId = rawSensorId.trim().toUpperCase();
  const normalizedFieldId = rawFieldId.trim();
  const presentedToken =
    rawPayload.deviceToken ??
    rawPayload.device_token ??
    (typeof headerToken === 'string' && headerToken.trim() ? headerToken.trim() : undefined);

  const sensor = await db.get<{
    id: string;
    field_id: string | null;
    device_token?: string | null;
    device_token_hash?: string | null;
  }>(
    'SELECT id, field_id, device_token, device_token_hash FROM sensors WHERE id = ?',
    [uppercaseSensorId]
  );

  if (!sensor) {
    return {
      authenticated: false,
      statusCode: 401,
      reasonCode: 'UNREGISTERED_DEVICE',
      detail: `Sensor '${uppercaseSensorId}' is not registered in the system.`,
    };
  }

  if (!sensor.field_id) {
    return {
      authenticated: false,
      statusCode: 403,
      reasonCode: 'SENSOR_UNASSIGNED',
      detail: `Sensor '${uppercaseSensorId}' is not assigned to any field.`,
    };
  }

  if (sensor.field_id !== normalizedFieldId) {
    return {
      authenticated: false,
      statusCode: 403,
      reasonCode: 'FIELD_MISMATCH',
      detail: `Sensor '${uppercaseSensorId}' belongs to field '${sensor.field_id}', not '${normalizedFieldId}'.`,
    };
  }

  const assignedField = await db.get<{ id: string; sensor_id: string }>(
    'SELECT id, sensor_id FROM fields WHERE id = ?',
    [normalizedFieldId]
  );
  if (!assignedField || String(assignedField.sensor_id || '').trim().toUpperCase() !== uppercaseSensorId) {
    return {
      authenticated: false,
      statusCode: 403,
      reasonCode: 'FIELD_MISMATCH',
      detail: `Field '${normalizedFieldId}' is not paired with sensor '${uppercaseSensorId}'.`,
    };
  }

  const tokenCheck = verifySensorDeviceToken(sensor, presentedToken);
  if (!tokenCheck.ok) {
    return {
      authenticated: false,
      statusCode: 401,
      reasonCode: tokenCheck.reasonCode,
      detail: tokenCheck.detail,
    };
  }

  return {
    authenticated: true,
    statusCode: 200,
    reasonCode: 'OK',
    detail: 'Device authenticated.',
    sensorId: uppercaseSensorId,
    fieldId: normalizedFieldId,
  };
}

/**
 * Strips stored credential columns before returning sensor metadata in any HTTP/UI payload.
 */
export function sanitizeSensorRecord(sensorRow: any): any {
  if (!sensorRow || typeof sensorRow !== 'object') return sensorRow;
  const hasToken = Boolean(
    (typeof sensorRow.device_token_hash === 'string' && sensorRow.device_token_hash.trim()) ||
      (typeof sensorRow.device_token === 'string' && sensorRow.device_token.trim())
  );
  const { device_token: _plain, device_token_hash: _hash, ...safeRest } = sensorRow;
  return {
    ...safeRest,
    deviceTokenConfigured: hasToken,
    deviceTokenPrefix: sensorRow.device_token_prefix || null,
    deviceTokenCreatedAt: sensorRow.device_token_created_at || null,
  };
}
