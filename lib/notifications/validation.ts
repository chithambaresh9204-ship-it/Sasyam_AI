import type {
  AccountAlertConfigRecord,
  AlertConfigValueSource,
  AlertSeverity,
  EffectiveAlertConfig,
  FieldAlertConfigRecord,
  NotificationChannelPreferenceRecord,
  NotificationPrincipalType,
} from '@/lib/db/types';
import { validatePushEndpointUrl } from '@/lib/notifications/push-endpoint-security';
import { normalizeTemplateLanguage } from '@/lib/notifications/language';

/**
 * Operational timing defaults for field alert configs.
 * Agronomic moisture thresholds have NO invented defaults and remain NULL until configured.
 */
export const OPERATIONAL_ALERT_TIMING_DEFAULTS = {
  enabled: true,
  sensorOfflineMinutes: 30,
  scheduleLeadMinutes: 60,
  scheduleGraceMinutes: 30,
  cooldownMinutes: 120,
  lowMoistureConsecutiveReadings: 1,
  excessiveMoistureConsecutiveReadings: 1,
  executionInterruptedEnabled: true,
} as const;

export const ALERT_CONFIG_SETTING_KEYS = [
  'enabled',
  'criticalMoistureThresholdPct',
  'warningMoistureThresholdPct',
  'excessiveMoistureThresholdPct',
  'lowMoistureConsecutiveReadings',
  'excessiveMoistureConsecutiveReadings',
  'sensorOfflineMinutes',
  'scheduleLeadMinutes',
  'scheduleGraceMinutes',
  'cooldownMinutes',
  'executionInterruptedEnabled',
] as const;

export type AlertConfigSettingKey = (typeof ALERT_CONFIG_SETTING_KEYS)[number];

export const ALERT_SEVERITIES: readonly AlertSeverity[] = ['INFO', 'WARNING', 'CRITICAL'];
const SEVERITY_RANK: Record<AlertSeverity, number> = {
  INFO: 1,
  WARNING: 2,
  CRITICAL: 3,
};

const TIME_24H_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

export function isValidAlertSeverity(value: unknown): value is AlertSeverity {
  return typeof value === 'string' && (ALERT_SEVERITIES as readonly string[]).includes(value);
}

export function severityMeetsMinimum(severity: AlertSeverity, minimum: AlertSeverity): boolean {
  return SEVERITY_RANK[severity] >= SEVERITY_RANK[minimum];
}

export function isValidIanaTimezone(timeZone: unknown): timeZone is string {
  if (typeof timeZone !== 'string' || !timeZone.trim() || timeZone.trim().length > 64) {
    return false;
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timeZone.trim() });
    return true;
  } catch {
    return false;
  }
}

export function normalizeIndianPhone(rawPhone: unknown): string | null {
  if (typeof rawPhone !== 'string' || !rawPhone.trim()) return null;
  const digits = rawPhone.replace(/\D/g, '');
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith('91')) return `+${digits}`;
  if (/^\+[1-9]\d{7,14}$/.test(rawPhone.trim())) return rawPhone.trim();
  return null;
}

export function normalizeEmail(rawEmail: unknown): string | null {
  if (typeof rawEmail !== 'string') return null;
  const trimmed = rawEmail.trim().toLowerCase();
  if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return null;
  return trimmed;
}

function parseOptionalPercentage(
  raw: unknown,
  label: string,
  errors: string[]
): number | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '') return null;
  if (typeof raw === 'boolean') {
    errors.push(`${label} must be a numeric percentage between 0 and 100.`);
    return undefined;
  }
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || num < 0 || num > 100) {
    errors.push(`${label} must be between 0 and 100 percent.`);
    return undefined;
  }
  return Math.round(num * 100) / 100;
}

function parseBoundedInteger(
  raw: unknown,
  label: string,
  min: number,
  max: number,
  errors: string[]
): number | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw === 'boolean' || raw === null || raw === '') {
    errors.push(`${label} must be a whole number between ${min} and ${max}.`);
    return undefined;
  }
  const num = typeof raw === 'number' ? raw : Number(raw);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < min || num > max) {
    errors.push(`${label} must be an integer between ${min} and ${max}.`);
    return undefined;
  }
  return num;
}

export interface ValidatedFieldAlertConfig {
  enabled: boolean;
  criticalMoistureThresholdPct: number | null;
  warningMoistureThresholdPct: number | null;
  excessiveMoistureThresholdPct: number | null;
  lowMoistureConsecutiveReadings: number | null;
  excessiveMoistureConsecutiveReadings: number | null;
  sensorOfflineMinutes: number;
  scheduleLeadMinutes: number;
  scheduleGraceMinutes: number;
  cooldownMinutes: number;
  executionInterruptedEnabled: boolean | null;
  overriddenFields: string[];
}

export interface ValidatedAccountAlertConfig {
  enabled: boolean;
  criticalMoistureThresholdPct: number | null;
  warningMoistureThresholdPct: number | null;
  excessiveMoistureThresholdPct: number | null;
  lowMoistureConsecutiveReadings: number;
  excessiveMoistureConsecutiveReadings: number;
  sensorOfflineMinutes: number;
  scheduleLeadMinutes: number;
  scheduleGraceMinutes: number;
  cooldownMinutes: number;
  executionInterruptedEnabled: boolean;
}

function parseOptionalBoundedInteger(
  raw: unknown,
  label: string,
  min: number,
  max: number,
  errors: string[]
): number | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null || raw === '') return null;
  return parseBoundedInteger(raw, label, min, max, errors);
}

function parseOptionalBoolean(
  raw: unknown,
  label: string,
  errors: string[]
): boolean | null | undefined {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'boolean') {
    errors.push(`${label} must be a boolean.`);
    return undefined;
  }
  return raw;
}

export function validateAccountAlertConfigInput(
  body: unknown,
  existing?: AccountAlertConfigRecord | null
): { valid: boolean; errors: string[]; normalized?: ValidatedAccountAlertConfig } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, errors: ['Request body must be a JSON object.'] };
  }

  const input = body as Record<string, unknown>;
  const allowedKeys = new Set<string>(ALERT_CONFIG_SETTING_KEYS);
  const unknownKeys = Object.keys(input).filter((k) => !allowedKeys.has(k));
  if (unknownKeys.length > 0) {
    return {
      valid: false,
      errors: [`Unsupported properties in request: ${unknownKeys.join(', ')}.`],
    };
  }

  const errors: string[] = [];

  let enabled = existing ? existing.enabled : true;
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') {
      errors.push('enabled must be a boolean.');
    } else {
      enabled = input.enabled;
    }
  }

  let executionInterruptedEnabled = existing ? existing.executionInterruptedEnabled : true;
  if (input.executionInterruptedEnabled !== undefined) {
    if (typeof input.executionInterruptedEnabled !== 'boolean') {
      errors.push('executionInterruptedEnabled must be a boolean.');
    } else {
      executionInterruptedEnabled = input.executionInterruptedEnabled;
    }
  }

  const critInput = parseOptionalPercentage(
    input.criticalMoistureThresholdPct,
    'criticalMoistureThresholdPct',
    errors
  );
  const warnInput = parseOptionalPercentage(
    input.warningMoistureThresholdPct,
    'warningMoistureThresholdPct',
    errors
  );
  const excInput = parseOptionalPercentage(
    input.excessiveMoistureThresholdPct,
    'excessiveMoistureThresholdPct',
    errors
  );

  const lowConsecInput = parseBoundedInteger(
    input.lowMoistureConsecutiveReadings,
    'lowMoistureConsecutiveReadings',
    1,
    10,
    errors
  );
  const excConsecInput = parseBoundedInteger(
    input.excessiveMoistureConsecutiveReadings,
    'excessiveMoistureConsecutiveReadings',
    1,
    10,
    errors
  );
  const offlineInput = parseBoundedInteger(
    input.sensorOfflineMinutes,
    'sensorOfflineMinutes',
    1,
    10080,
    errors
  );
  const leadInput = parseBoundedInteger(
    input.scheduleLeadMinutes,
    'scheduleLeadMinutes',
    0,
    1440,
    errors
  );
  const graceInput = parseBoundedInteger(
    input.scheduleGraceMinutes,
    'scheduleGraceMinutes',
    0,
    1440,
    errors
  );
  const cooldownInput = parseBoundedInteger(
    input.cooldownMinutes,
    'cooldownMinutes',
    0,
    10080,
    errors
  );

  const criticalMoistureThresholdPct =
    critInput !== undefined ? critInput : (existing?.criticalMoistureThresholdPct ?? null);
  const warningMoistureThresholdPct =
    warnInput !== undefined ? warnInput : (existing?.warningMoistureThresholdPct ?? null);
  const excessiveMoistureThresholdPct =
    excInput !== undefined ? excInput : (existing?.excessiveMoistureThresholdPct ?? null);

  if (
    criticalMoistureThresholdPct !== null &&
    warningMoistureThresholdPct !== null &&
    criticalMoistureThresholdPct >= warningMoistureThresholdPct
  ) {
    errors.push(
      'criticalMoistureThresholdPct must be strictly lower than warningMoistureThresholdPct.'
    );
  }
  if (
    warningMoistureThresholdPct !== null &&
    excessiveMoistureThresholdPct !== null &&
    warningMoistureThresholdPct >= excessiveMoistureThresholdPct
  ) {
    errors.push(
      'warningMoistureThresholdPct must be strictly lower than excessiveMoistureThresholdPct.'
    );
  }
  if (
    criticalMoistureThresholdPct !== null &&
    excessiveMoistureThresholdPct !== null &&
    criticalMoistureThresholdPct >= excessiveMoistureThresholdPct
  ) {
    errors.push(
      'criticalMoistureThresholdPct must be strictly lower than excessiveMoistureThresholdPct.'
    );
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    normalized: {
      enabled,
      criticalMoistureThresholdPct,
      warningMoistureThresholdPct,
      excessiveMoistureThresholdPct,
      lowMoistureConsecutiveReadings:
        lowConsecInput ??
        existing?.lowMoistureConsecutiveReadings ??
        OPERATIONAL_ALERT_TIMING_DEFAULTS.lowMoistureConsecutiveReadings,
      excessiveMoistureConsecutiveReadings:
        excConsecInput ??
        existing?.excessiveMoistureConsecutiveReadings ??
        OPERATIONAL_ALERT_TIMING_DEFAULTS.excessiveMoistureConsecutiveReadings,
      sensorOfflineMinutes:
        offlineInput ??
        existing?.sensorOfflineMinutes ??
        OPERATIONAL_ALERT_TIMING_DEFAULTS.sensorOfflineMinutes,
      scheduleLeadMinutes:
        leadInput ??
        existing?.scheduleLeadMinutes ??
        OPERATIONAL_ALERT_TIMING_DEFAULTS.scheduleLeadMinutes,
      scheduleGraceMinutes:
        graceInput ??
        existing?.scheduleGraceMinutes ??
        OPERATIONAL_ALERT_TIMING_DEFAULTS.scheduleGraceMinutes,
      cooldownMinutes:
        cooldownInput ??
        existing?.cooldownMinutes ??
        OPERATIONAL_ALERT_TIMING_DEFAULTS.cooldownMinutes,
      executionInterruptedEnabled,
    },
  };
}

export function validateFieldAlertConfigInput(
  body: unknown,
  existing?: FieldAlertConfigRecord | null
): { valid: boolean; errors: string[]; normalized?: ValidatedFieldAlertConfig } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, errors: ['Request body must be a JSON object.'] };
  }

  const input = body as Record<string, unknown>;
  const allowedKeys = new Set<string>([...ALERT_CONFIG_SETTING_KEYS, 'resetFields', 'resetAll']);
  const unknownKeys = Object.keys(input).filter((k) => !allowedKeys.has(k));
  if (unknownKeys.length > 0) {
    return {
      valid: false,
      errors: [`Unsupported properties in request: ${unknownKeys.join(', ')}.`],
    };
  }

  const errors: string[] = [];

  const resetAll = input.resetAll === true;
  if (input.resetAll !== undefined && typeof input.resetAll !== 'boolean') {
    errors.push('resetAll must be a boolean.');
  }

  const resetSet = new Set<string>();
  if (input.resetFields !== undefined) {
    if (!Array.isArray(input.resetFields)) {
      errors.push('resetFields must be an array of setting keys.');
    } else {
      for (const item of input.resetFields) {
        if (typeof item !== 'string' || !(ALERT_CONFIG_SETTING_KEYS as readonly string[]).includes(item)) {
          errors.push(`Invalid resetFields key: ${String(item)}.`);
        } else {
          resetSet.add(item);
        }
      }
    }
  }

  let enabled = existing ? existing.enabled : true;
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') {
      errors.push('enabled must be a boolean.');
    } else {
      enabled = input.enabled;
    }
  }

  const critInput = parseOptionalPercentage(
    input.criticalMoistureThresholdPct,
    'criticalMoistureThresholdPct',
    errors
  );
  const warnInput = parseOptionalPercentage(
    input.warningMoistureThresholdPct,
    'warningMoistureThresholdPct',
    errors
  );
  const excInput = parseOptionalPercentage(
    input.excessiveMoistureThresholdPct,
    'excessiveMoistureThresholdPct',
    errors
  );

  const lowConsecInput = parseOptionalBoundedInteger(
    input.lowMoistureConsecutiveReadings,
    'lowMoistureConsecutiveReadings',
    1,
    10,
    errors
  );
  const excConsecInput = parseOptionalBoundedInteger(
    input.excessiveMoistureConsecutiveReadings,
    'excessiveMoistureConsecutiveReadings',
    1,
    10,
    errors
  );

  const offlineInput = parseBoundedInteger(
    input.sensorOfflineMinutes,
    'sensorOfflineMinutes',
    1,
    10080,
    errors
  );
  const leadInput = parseBoundedInteger(
    input.scheduleLeadMinutes,
    'scheduleLeadMinutes',
    0,
    1440,
    errors
  );
  const graceInput = parseBoundedInteger(
    input.scheduleGraceMinutes,
    'scheduleGraceMinutes',
    0,
    1440,
    errors
  );
  const cooldownInput = parseBoundedInteger(
    input.cooldownMinutes,
    'cooldownMinutes',
    0,
    10080,
    errors
  );
  const execInterruptedInput = parseOptionalBoolean(
    input.executionInterruptedEnabled,
    'executionInterruptedEnabled',
    errors
  );

  let criticalMoistureThresholdPct =
    critInput !== undefined ? critInput : (existing?.criticalMoistureThresholdPct ?? null);
  let warningMoistureThresholdPct =
    warnInput !== undefined ? warnInput : (existing?.warningMoistureThresholdPct ?? null);
  let excessiveMoistureThresholdPct =
    excInput !== undefined ? excInput : (existing?.excessiveMoistureThresholdPct ?? null);
  let lowMoistureConsecutiveReadings =
    lowConsecInput !== undefined ? lowConsecInput : (existing?.lowMoistureConsecutiveReadings ?? null);
  let excessiveMoistureConsecutiveReadings =
    excConsecInput !== undefined ? excConsecInput : (existing?.excessiveMoistureConsecutiveReadings ?? null);
  let sensorOfflineMinutes =
    offlineInput ?? existing?.sensorOfflineMinutes ?? OPERATIONAL_ALERT_TIMING_DEFAULTS.sensorOfflineMinutes;
  let scheduleLeadMinutes =
    leadInput ?? existing?.scheduleLeadMinutes ?? OPERATIONAL_ALERT_TIMING_DEFAULTS.scheduleLeadMinutes;
  let scheduleGraceMinutes =
    graceInput ?? existing?.scheduleGraceMinutes ?? OPERATIONAL_ALERT_TIMING_DEFAULTS.scheduleGraceMinutes;
  let cooldownMinutes =
    cooldownInput ?? existing?.cooldownMinutes ?? OPERATIONAL_ALERT_TIMING_DEFAULTS.cooldownMinutes;
  let executionInterruptedEnabled =
    execInterruptedInput !== undefined
      ? execInterruptedInput
      : (existing?.executionInterruptedEnabled ?? null);

  const overriddenSet = new Set<string>(existing?.overriddenFields || []);
  if (resetAll) {
    overriddenSet.clear();
    enabled = true;
    criticalMoistureThresholdPct = null;
    warningMoistureThresholdPct = null;
    excessiveMoistureThresholdPct = null;
    lowMoistureConsecutiveReadings = null;
    excessiveMoistureConsecutiveReadings = null;
    sensorOfflineMinutes = OPERATIONAL_ALERT_TIMING_DEFAULTS.sensorOfflineMinutes;
    scheduleLeadMinutes = OPERATIONAL_ALERT_TIMING_DEFAULTS.scheduleLeadMinutes;
    scheduleGraceMinutes = OPERATIONAL_ALERT_TIMING_DEFAULTS.scheduleGraceMinutes;
    cooldownMinutes = OPERATIONAL_ALERT_TIMING_DEFAULTS.cooldownMinutes;
    executionInterruptedEnabled = null;
  } else {
    for (const key of ALERT_CONFIG_SETTING_KEYS) {
      if (resetSet.has(key)) {
        overriddenSet.delete(key);
        if (key === 'enabled') enabled = true;
        if (key === 'criticalMoistureThresholdPct') criticalMoistureThresholdPct = null;
        if (key === 'warningMoistureThresholdPct') warningMoistureThresholdPct = null;
        if (key === 'excessiveMoistureThresholdPct') excessiveMoistureThresholdPct = null;
        if (key === 'lowMoistureConsecutiveReadings') lowMoistureConsecutiveReadings = null;
        if (key === 'excessiveMoistureConsecutiveReadings') excessiveMoistureConsecutiveReadings = null;
        if (key === 'sensorOfflineMinutes') sensorOfflineMinutes = OPERATIONAL_ALERT_TIMING_DEFAULTS.sensorOfflineMinutes;
        if (key === 'scheduleLeadMinutes') scheduleLeadMinutes = OPERATIONAL_ALERT_TIMING_DEFAULTS.scheduleLeadMinutes;
        if (key === 'scheduleGraceMinutes') scheduleGraceMinutes = OPERATIONAL_ALERT_TIMING_DEFAULTS.scheduleGraceMinutes;
        if (key === 'cooldownMinutes') cooldownMinutes = OPERATIONAL_ALERT_TIMING_DEFAULTS.cooldownMinutes;
        if (key === 'executionInterruptedEnabled') executionInterruptedEnabled = null;
      } else if (input[key] !== undefined) {
        overriddenSet.add(key);
      }
    }
  }

  if (
    criticalMoistureThresholdPct !== null &&
    warningMoistureThresholdPct !== null &&
    criticalMoistureThresholdPct >= warningMoistureThresholdPct
  ) {
    errors.push(
      'criticalMoistureThresholdPct must be strictly lower than warningMoistureThresholdPct.'
    );
  }

  if (
    warningMoistureThresholdPct !== null &&
    excessiveMoistureThresholdPct !== null &&
    warningMoistureThresholdPct >= excessiveMoistureThresholdPct
  ) {
    errors.push(
      'warningMoistureThresholdPct must be strictly lower than excessiveMoistureThresholdPct.'
    );
  }

  if (
    criticalMoistureThresholdPct !== null &&
    excessiveMoistureThresholdPct !== null &&
    criticalMoistureThresholdPct >= excessiveMoistureThresholdPct
  ) {
    errors.push(
      'criticalMoistureThresholdPct must be strictly lower than excessiveMoistureThresholdPct.'
    );
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    normalized: {
      enabled,
      criticalMoistureThresholdPct,
      warningMoistureThresholdPct,
      excessiveMoistureThresholdPct,
      lowMoistureConsecutiveReadings,
      excessiveMoistureConsecutiveReadings,
      sensorOfflineMinutes,
      scheduleLeadMinutes,
      scheduleGraceMinutes,
      cooldownMinutes,
      executionInterruptedEnabled,
      overriddenFields: Array.from(overriddenSet),
    },
  };
}

export function mapAccountAlertConfigRow(row: any): AccountAlertConfigRecord {
  return {
    id: String(row.id),
    farmerId: String(row.farmer_id),
    enabled: row.enabled === true || row.enabled === 1 || row.enabled === '1' || row.enabled === 't',
    criticalMoistureThresholdPct:
      row.critical_moisture_threshold_pct !== null && row.critical_moisture_threshold_pct !== undefined
        ? Number(row.critical_moisture_threshold_pct)
        : null,
    warningMoistureThresholdPct:
      row.warning_moisture_threshold_pct !== null && row.warning_moisture_threshold_pct !== undefined
        ? Number(row.warning_moisture_threshold_pct)
        : null,
    excessiveMoistureThresholdPct:
      row.excessive_moisture_threshold_pct !== null && row.excessive_moisture_threshold_pct !== undefined
        ? Number(row.excessive_moisture_threshold_pct)
        : null,
    lowMoistureConsecutiveReadings: Number(row.low_moisture_consecutive_readings ?? 1),
    excessiveMoistureConsecutiveReadings: Number(row.excessive_moisture_consecutive_readings ?? 1),
    sensorOfflineMinutes: Number(row.sensor_offline_minutes ?? OPERATIONAL_ALERT_TIMING_DEFAULTS.sensorOfflineMinutes),
    scheduleLeadMinutes: Number(row.schedule_lead_minutes ?? OPERATIONAL_ALERT_TIMING_DEFAULTS.scheduleLeadMinutes),
    scheduleGraceMinutes: Number(row.schedule_grace_minutes ?? OPERATIONAL_ALERT_TIMING_DEFAULTS.scheduleGraceMinutes),
    cooldownMinutes: Number(row.cooldown_minutes ?? OPERATIONAL_ALERT_TIMING_DEFAULTS.cooldownMinutes),
    executionInterruptedEnabled:
      row.execution_interrupted_enabled === undefined || row.execution_interrupted_enabled === null
        ? true
        : row.execution_interrupted_enabled === true ||
          row.execution_interrupted_enabled === 1 ||
          row.execution_interrupted_enabled === '1' ||
          row.execution_interrupted_enabled === 't',
    defaultNotificationLanguage: normalizeTemplateLanguage(row.default_notification_language) ?? 'en',
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    updatedBy: row.updated_by ?? null,
  };
}

export function mapFieldAlertConfigRow(row: any): FieldAlertConfigRecord {
  let overriddenFields: string[] | undefined;
  if (typeof row.overridden_fields_json === 'string' && row.overridden_fields_json.trim()) {
    try {
      const parsed = JSON.parse(row.overridden_fields_json);
      if (Array.isArray(parsed)) {
        overriddenFields = parsed.filter((item): item is string => typeof item === 'string');
      }
    } catch {
      overriddenFields = undefined;
    }
  }

  return {
    id: row.id,
    fieldId: row.field_id,
    enabled: row.enabled === true || row.enabled === 1 || row.enabled === '1' || row.enabled === 't',
    criticalMoistureThresholdPct:
      row.critical_moisture_threshold_pct !== null && row.critical_moisture_threshold_pct !== undefined
        ? Number(row.critical_moisture_threshold_pct)
        : null,
    warningMoistureThresholdPct:
      row.warning_moisture_threshold_pct !== null && row.warning_moisture_threshold_pct !== undefined
        ? Number(row.warning_moisture_threshold_pct)
        : null,
    excessiveMoistureThresholdPct:
      row.excessive_moisture_threshold_pct !== null && row.excessive_moisture_threshold_pct !== undefined
        ? Number(row.excessive_moisture_threshold_pct)
        : null,
    lowMoistureConsecutiveReadings:
      row.low_moisture_consecutive_readings !== null && row.low_moisture_consecutive_readings !== undefined
        ? Number(row.low_moisture_consecutive_readings)
        : null,
    excessiveMoistureConsecutiveReadings:
      row.excessive_moisture_consecutive_readings !== null && row.excessive_moisture_consecutive_readings !== undefined
        ? Number(row.excessive_moisture_consecutive_readings)
        : null,
    sensorOfflineMinutes: Number(row.sensor_offline_minutes),
    scheduleLeadMinutes: Number(row.schedule_lead_minutes),
    scheduleGraceMinutes: Number(row.schedule_grace_minutes),
    cooldownMinutes: Number(row.cooldown_minutes),
    executionInterruptedEnabled:
      row.execution_interrupted_enabled === undefined || row.execution_interrupted_enabled === null
        ? null
        : row.execution_interrupted_enabled === true ||
          row.execution_interrupted_enabled === 1 ||
          row.execution_interrupted_enabled === '1' ||
          row.execution_interrupted_enabled === 't',
    overriddenFields,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    updatedBy: row.updated_by ?? null,
  };
}

/**
 * Resolves effective field alert configuration using:
 *   Field override -> Account default -> Existing safe operational default (or NULL for moisture)
 */
export function resolveEffectiveAlertConfig(params: {
  fieldId: string;
  fieldConfig: FieldAlertConfigRecord | null;
  accountDefaults: AccountAlertConfigRecord | null;
}): EffectiveAlertConfig {
  const { fieldId, fieldConfig, accountDefaults } = params;
  const hasExplicitMask = Boolean(fieldConfig && Array.isArray(fieldConfig.overriddenFields));
  const mask = new Set<string>(fieldConfig?.overriddenFields || []);

  const isLegacyFieldOverride = (key: AlertConfigSettingKey): boolean => {
    if (!fieldConfig || hasExplicitMask) return false;
    if (key === 'criticalMoistureThresholdPct') return fieldConfig.criticalMoistureThresholdPct !== null;
    if (key === 'warningMoistureThresholdPct') return fieldConfig.warningMoistureThresholdPct !== null;
    if (key === 'excessiveMoistureThresholdPct') return fieldConfig.excessiveMoistureThresholdPct !== null;
    if (key === 'lowMoistureConsecutiveReadings') {
      return fieldConfig.lowMoistureConsecutiveReadings !== null && fieldConfig.lowMoistureConsecutiveReadings !== undefined;
    }
    if (key === 'excessiveMoistureConsecutiveReadings') {
      return fieldConfig.excessiveMoistureConsecutiveReadings !== null && fieldConfig.excessiveMoistureConsecutiveReadings !== undefined;
    }
    if (key === 'executionInterruptedEnabled') {
      return fieldConfig.executionInterruptedEnabled !== null && fieldConfig.executionInterruptedEnabled !== undefined;
    }
    if (key === 'enabled') return !fieldConfig.enabled;
    return fieldConfig[key] !== OPERATIONAL_ALERT_TIMING_DEFAULTS[key];
  };

  const resolveMoisture = (
    key: 'criticalMoistureThresholdPct' | 'warningMoistureThresholdPct' | 'excessiveMoistureThresholdPct'
  ): { value: number | null; source: AlertConfigValueSource } => {
    if (fieldConfig && (mask.has(key) || isLegacyFieldOverride(key))) {
      const val = fieldConfig[key];
      return {
        value: val,
        source: val !== null ? 'FIELD_OVERRIDE' : 'UNCONFIGURED',
      };
    }
    if (accountDefaults && accountDefaults[key] !== null) {
      return {
        value: accountDefaults[key],
        source: 'ACCOUNT_DEFAULT',
      };
    }
    return { value: null, source: 'UNCONFIGURED' };
  };

  const resolveBool = (
    key: 'enabled' | 'executionInterruptedEnabled'
  ): { value: boolean; source: AlertConfigValueSource } => {
    if (fieldConfig && (mask.has(key) || isLegacyFieldOverride(key))) {
      const raw = fieldConfig[key];
      if (raw !== null && raw !== undefined) {
        return { value: Boolean(raw), source: 'FIELD_OVERRIDE' };
      }
    }
    if (accountDefaults && accountDefaults[key] !== null && accountDefaults[key] !== undefined) {
      return { value: Boolean(accountDefaults[key]), source: 'ACCOUNT_DEFAULT' };
    }
    return { value: Boolean(OPERATIONAL_ALERT_TIMING_DEFAULTS[key]), source: 'OPERATIONAL_DEFAULT' };
  };

  const resolveNum = (
    key:
      | 'lowMoistureConsecutiveReadings'
      | 'excessiveMoistureConsecutiveReadings'
      | 'sensorOfflineMinutes'
      | 'scheduleLeadMinutes'
      | 'scheduleGraceMinutes'
      | 'cooldownMinutes'
  ): { value: number; source: AlertConfigValueSource } => {
    if (fieldConfig && (mask.has(key) || isLegacyFieldOverride(key))) {
      const raw = fieldConfig[key];
      if (raw !== null && raw !== undefined) {
        return { value: Number(raw), source: 'FIELD_OVERRIDE' };
      }
    }
    if (accountDefaults && accountDefaults[key] !== null && accountDefaults[key] !== undefined) {
      return { value: Number(accountDefaults[key]), source: 'ACCOUNT_DEFAULT' };
    }
    return { value: Number(OPERATIONAL_ALERT_TIMING_DEFAULTS[key]), source: 'OPERATIONAL_DEFAULT' };
  };

  const enabledRes = resolveBool('enabled');
  const critRes = resolveMoisture('criticalMoistureThresholdPct');
  const warnRes = resolveMoisture('warningMoistureThresholdPct');
  const excRes = resolveMoisture('excessiveMoistureThresholdPct');
  const lowConsecRes = resolveNum('lowMoistureConsecutiveReadings');
  const excConsecRes = resolveNum('excessiveMoistureConsecutiveReadings');
  const offlineRes = resolveNum('sensorOfflineMinutes');
  const leadRes = resolveNum('scheduleLeadMinutes');
  const graceRes = resolveNum('scheduleGraceMinutes');
  const cooldownRes = resolveNum('cooldownMinutes');
  const execIntRes = resolveBool('executionInterruptedEnabled');

  return {
    fieldId,
    enabled: enabledRes.value,
    criticalMoistureThresholdPct: critRes.value,
    warningMoistureThresholdPct: warnRes.value,
    excessiveMoistureThresholdPct: excRes.value,
    lowMoistureConsecutiveReadings: lowConsecRes.value,
    excessiveMoistureConsecutiveReadings: excConsecRes.value,
    sensorOfflineMinutes: offlineRes.value,
    scheduleLeadMinutes: leadRes.value,
    scheduleGraceMinutes: graceRes.value,
    cooldownMinutes: cooldownRes.value,
    executionInterruptedEnabled: execIntRes.value,
    sources: {
      enabled: enabledRes.source,
      criticalMoistureThresholdPct: critRes.source,
      warningMoistureThresholdPct: warnRes.source,
      excessiveMoistureThresholdPct: excRes.source,
      lowMoistureConsecutiveReadings: lowConsecRes.source,
      excessiveMoistureConsecutiveReadings: excConsecRes.source,
      sensorOfflineMinutes: offlineRes.source,
      scheduleLeadMinutes: leadRes.source,
      scheduleGraceMinutes: graceRes.source,
      cooldownMinutes: cooldownRes.source,
      executionInterruptedEnabled: execIntRes.source,
    },
  };
}

const CLIENT_FORBIDDEN_CONSENT_KEYS = [
  'smsConsentAt',
  'emailConsentAt',
  'pushConsentAt',
  'smsOptedOutAt',
  'emailOptedOutAt',
  'pushOptedOutAt',
  'sms_consent_at',
  'email_consent_at',
  'push_consent_at',
  'sms_opted_out_at',
  'email_opted_out_at',
  'push_opted_out_at',
];

export interface ValidatedNotificationPreferences {
  pushEnabled: boolean | null;
  smsEnabled: boolean | null;
  emailEnabled: boolean | null;
  minimumSeverity: AlertSeverity | null;
  dailySummaryEnabled: boolean | null;
  quietHoursEnabled: boolean | null;
  quietHoursStart: string | null;
  quietHoursEnd: string | null;
  timezone: string | null;
  smsConsentAt: string | null;
  emailConsentAt: string | null;
  pushConsentAt: string | null;
  smsOptedOutAt: string | null;
  emailOptedOutAt: string | null;
  pushOptedOutAt: string | null;
}

export interface NotificationPreferenceValidationOptions {
  isFieldOverride?: boolean;
  accountPreference?: NotificationChannelPreferenceRecord | null;
  nowIso?: string;
}

export function validateNotificationPreferenceInput(
  body: unknown,
  existing?: NotificationChannelPreferenceRecord | null,
  optionsOrNowIso: NotificationPreferenceValidationOptions | string = {}
): { valid: boolean; errors: string[]; conflict?: boolean; normalized?: ValidatedNotificationPreferences } {
  const options: NotificationPreferenceValidationOptions =
    typeof optionsOrNowIso === 'string'
      ? { nowIso: optionsOrNowIso }
      : optionsOrNowIso;
  const isFieldOverride = Boolean(options.isFieldOverride);
  const accountPref = options.accountPreference ?? null;
  const nowIso = options.nowIso ?? new Date().toISOString();

  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, errors: ['Request body must be a JSON object.'] };
  }

  const input = body as Record<string, unknown>;
  const errors: string[] = [];

  for (const forbidden of CLIENT_FORBIDDEN_CONSENT_KEYS) {
    if (input[forbidden] !== undefined) {
      errors.push(`Field '${forbidden}' is server-managed and cannot be supplied by clients.`);
    }
  }
  if (errors.length > 0) {
    return { valid: false, errors };
  }

  let minimumSeverity: AlertSeverity | null = isFieldOverride
    ? (existing?.minimumSeverity ?? null)
    : (existing?.minimumSeverity ?? 'WARNING');
  if (input.minimumSeverity !== undefined) {
    if (input.minimumSeverity === null || input.minimumSeverity === '') {
      if (isFieldOverride) {
        minimumSeverity = null;
      } else {
        errors.push("minimumSeverity must be one of 'INFO', 'WARNING', or 'CRITICAL'.");
      }
    } else {
      const candidate = String(input.minimumSeverity).trim().toUpperCase();
      if (!isValidAlertSeverity(candidate)) {
        errors.push("minimumSeverity must be one of 'INFO', 'WARNING', or 'CRITICAL'.");
      } else {
        minimumSeverity = candidate;
      }
    }
  }

  let timezone: string | null = isFieldOverride
    ? (existing?.timezone ?? null)
    : (existing?.timezone ?? 'Asia/Kolkata');
  if (input.timezone !== undefined) {
    if (input.timezone === null || input.timezone === '') {
      if (isFieldOverride) {
        timezone = null;
      } else {
        errors.push('timezone must be a valid IANA timezone identifier (e.g., Asia/Kolkata).');
      }
    } else if (!isValidIanaTimezone(input.timezone)) {
      errors.push('timezone must be a valid IANA timezone identifier (e.g., Asia/Kolkata).');
    } else {
      timezone = input.timezone.trim();
    }
  }

  let quietHoursEnabled: boolean | null = isFieldOverride
    ? (existing?.quietHoursEnabled ?? null)
    : (existing?.quietHoursEnabled ?? false);
  if (input.quietHoursEnabled !== undefined) {
    if (input.quietHoursEnabled === null) {
      if (isFieldOverride) {
        quietHoursEnabled = null;
      } else {
        errors.push('quietHoursEnabled must be a boolean.');
      }
    } else if (typeof input.quietHoursEnabled !== 'boolean') {
      errors.push('quietHoursEnabled must be a boolean.');
    } else {
      quietHoursEnabled = input.quietHoursEnabled;
    }
  }

  let quietHoursStart = existing?.quietHoursStart ?? null;
  if (input.quietHoursStart !== undefined) {
    if (input.quietHoursStart === null || input.quietHoursStart === '') {
      quietHoursStart = null;
    } else if (
      typeof input.quietHoursStart !== 'string' ||
      !TIME_24H_REGEX.test(input.quietHoursStart.trim())
    ) {
      errors.push('quietHoursStart must use 24-hour HH:MM format.');
    } else {
      quietHoursStart = input.quietHoursStart.trim();
    }
  }

  let quietHoursEnd = existing?.quietHoursEnd ?? null;
  if (input.quietHoursEnd !== undefined) {
    if (input.quietHoursEnd === null || input.quietHoursEnd === '') {
      quietHoursEnd = null;
    } else if (
      typeof input.quietHoursEnd !== 'string' ||
      !TIME_24H_REGEX.test(input.quietHoursEnd.trim())
    ) {
      errors.push('quietHoursEnd must use 24-hour HH:MM format.');
    } else {
      quietHoursEnd = input.quietHoursEnd.trim();
    }
  }

  const effectiveQuietEnabled = isFieldOverride
    ? (quietHoursEnabled !== null ? quietHoursEnabled : (accountPref?.quietHoursEnabled ?? false))
    : Boolean(quietHoursEnabled);
  const effectiveQuietStart = isFieldOverride
    ? (quietHoursStart ?? accountPref?.quietHoursStart ?? null)
    : quietHoursStart;
  const effectiveQuietEnd = isFieldOverride
    ? (quietHoursEnd ?? accountPref?.quietHoursEnd ?? null)
    : quietHoursEnd;

  if (effectiveQuietEnabled && (quietHoursEnabled !== null || quietHoursStart !== null || quietHoursEnd !== null)) {
    if (!effectiveQuietStart || !effectiveQuietEnd) {
      errors.push('quietHoursStart and quietHoursEnd are required when quietHoursEnabled is true.');
    } else if (effectiveQuietStart === effectiveQuietEnd) {
      errors.push('quietHoursStart and quietHoursEnd cannot be identical.');
    }
  } else if (quietHoursStart && quietHoursEnd && quietHoursStart === quietHoursEnd) {
    errors.push('quietHoursStart and quietHoursEnd cannot be identical.');
  }

  let dailySummaryEnabled: boolean | null = isFieldOverride
    ? (existing?.dailySummaryEnabled ?? null)
    : (existing?.dailySummaryEnabled ?? false);
  if (input.dailySummaryEnabled !== undefined) {
    if (input.dailySummaryEnabled === null) {
      if (isFieldOverride) {
        dailySummaryEnabled = null;
      } else {
        errors.push('dailySummaryEnabled must be a boolean.');
      }
    } else if (typeof input.dailySummaryEnabled !== 'boolean') {
      errors.push('dailySummaryEnabled must be a boolean.');
    } else {
      dailySummaryEnabled = input.dailySummaryEnabled;
    }
  }

  let conflict = false;
  if (isFieldOverride) {
    if ((input.pushEnabled === true || input.pushConsent === true) && accountPref?.pushOptedOutAt) {
      errors.push('Account-level Push opt-out is active; re-consent at the account level before enabling Push on a field.');
      conflict = true;
    }
    if ((input.smsEnabled === true || input.smsConsent === true) && accountPref?.smsOptedOutAt) {
      errors.push('Account-level SMS opt-out is active; re-consent at the account level before enabling SMS on a field.');
      conflict = true;
    }
    if ((input.emailEnabled === true || input.emailConsent === true) && accountPref?.emailOptedOutAt) {
      errors.push('Account-level Email opt-out is active; re-consent at the account level before enabling Email on a field.');
      conflict = true;
    }
  }

  const pushState = resolveChannelConsentTransition({
    channelName: 'push',
    isFieldOverride,
    requestedEnabled: input.pushEnabled,
    explicitConsent: input.pushConsent === true,
    explicitOptOut: input.optOutPush === true,
    existingEnabled: existing ? existing.pushEnabled : (isFieldOverride ? null : false),
    existingConsentAt: existing?.pushConsentAt ?? null,
    existingOptedOutAt: existing?.pushOptedOutAt ?? null,
    inheritedConsentAt: isFieldOverride ? (accountPref?.pushConsentAt ?? null) : null,
    inheritedOptedOutAt: isFieldOverride ? (accountPref?.pushOptedOutAt ?? null) : null,
    nowIso,
    errors,
  });

  const smsState = resolveChannelConsentTransition({
    channelName: 'sms',
    isFieldOverride,
    requestedEnabled: input.smsEnabled,
    explicitConsent: input.smsConsent === true,
    explicitOptOut: input.optOutSms === true,
    existingEnabled: existing ? existing.smsEnabled : (isFieldOverride ? null : false),
    existingConsentAt: existing?.smsConsentAt ?? null,
    existingOptedOutAt: existing?.smsOptedOutAt ?? null,
    inheritedConsentAt: isFieldOverride ? (accountPref?.smsConsentAt ?? null) : null,
    inheritedOptedOutAt: isFieldOverride ? (accountPref?.smsOptedOutAt ?? null) : null,
    nowIso,
    errors,
  });

  const emailState = resolveChannelConsentTransition({
    channelName: 'email',
    isFieldOverride,
    requestedEnabled: input.emailEnabled,
    explicitConsent: input.emailConsent === true,
    explicitOptOut: input.optOutEmail === true,
    existingEnabled: existing ? existing.emailEnabled : (isFieldOverride ? null : false),
    existingConsentAt: existing?.emailConsentAt ?? null,
    existingOptedOutAt: existing?.emailOptedOutAt ?? null,
    inheritedConsentAt: isFieldOverride ? (accountPref?.emailConsentAt ?? null) : null,
    inheritedOptedOutAt: isFieldOverride ? (accountPref?.emailOptedOutAt ?? null) : null,
    nowIso,
    errors,
  });

  if (errors.length > 0) {
    return { valid: false, errors, conflict };
  }

  return {
    valid: true,
    errors: [],
    normalized: {
      pushEnabled: pushState.enabled,
      smsEnabled: smsState.enabled,
      emailEnabled: emailState.enabled,
      minimumSeverity,
      dailySummaryEnabled,
      quietHoursEnabled,
      quietHoursStart,
      quietHoursEnd,
      timezone,
      smsConsentAt: smsState.consentAt,
      emailConsentAt: emailState.consentAt,
      pushConsentAt: pushState.consentAt,
      smsOptedOutAt: smsState.optedOutAt,
      emailOptedOutAt: emailState.optedOutAt,
      pushOptedOutAt: pushState.optedOutAt,
    },
  };
}

function resolveChannelConsentTransition(args: {
  channelName: 'push' | 'sms' | 'email';
  isFieldOverride: boolean;
  requestedEnabled: unknown;
  explicitConsent: boolean;
  explicitOptOut: boolean;
  existingEnabled: boolean | null;
  existingConsentAt: string | null;
  existingOptedOutAt: string | null;
  inheritedConsentAt: string | null;
  inheritedOptedOutAt: string | null;
  nowIso: string;
  errors: string[];
}): { enabled: boolean | null; consentAt: string | null; optedOutAt: string | null } {
  const {
    channelName,
    isFieldOverride,
    requestedEnabled,
    explicitConsent,
    explicitOptOut,
    existingEnabled,
    existingConsentAt,
    existingOptedOutAt,
    inheritedConsentAt,
    inheritedOptedOutAt,
    nowIso,
    errors,
  } = args;

  if (requestedEnabled === null && isFieldOverride) {
    if (explicitConsent || explicitOptOut) {
      errors.push(`Cannot clear ${channelName}Enabled override to inherit while passing consent or opt-out flags.`);
      return { enabled: existingEnabled, consentAt: existingConsentAt, optedOutAt: existingOptedOutAt };
    }
    return {
      enabled: null,
      consentAt: null,
      optedOutAt: null,
    };
  }

  if (requestedEnabled !== undefined && typeof requestedEnabled !== 'boolean') {
    errors.push(`${channelName}Enabled must be a boolean${isFieldOverride ? ' or null to inherit' : ''}.`);
    return { enabled: existingEnabled, consentAt: existingConsentAt, optedOutAt: existingOptedOutAt };
  }

  if (explicitOptOut && requestedEnabled === true) {
    errors.push(`Cannot enable ${channelName} and opt out in the same request.`);
    return { enabled: existingEnabled, consentAt: existingConsentAt, optedOutAt: existingOptedOutAt };
  }

  if (explicitOptOut || requestedEnabled === false) {
    return {
      enabled: false,
      consentAt: existingConsentAt,
      optedOutAt: nowIso,
    };
  }

  if (requestedEnabled === true) {
    const hasOwnPriorConsent = Boolean(existingConsentAt && !existingOptedOutAt);
    const hasInheritedPriorConsent = Boolean(
      isFieldOverride && inheritedConsentAt && !inheritedOptedOutAt && !existingOptedOutAt
    );
    if (!explicitConsent && !hasOwnPriorConsent && !hasInheritedPriorConsent) {
      errors.push(
        `Enabling ${channelName} requires explicit consent (${channelName}Consent: true).`
      );
      return { enabled: existingEnabled, consentAt: existingConsentAt, optedOutAt: existingOptedOutAt };
    }
    return {
      enabled: true,
      consentAt: explicitConsent ? nowIso : (existingConsentAt ?? inheritedConsentAt),
      optedOutAt: null,
    };
  }

  if (explicitConsent) {
    return {
      enabled: existingEnabled,
      consentAt: nowIso,
      optedOutAt: null,
    };
  }

  return {
    enabled: existingEnabled,
    consentAt: existingConsentAt,
    optedOutAt: existingOptedOutAt,
  };
}

function parseNullableBoolean(value: unknown): boolean | null {
  if (value === null || value === undefined) return null;
  return Boolean(value);
}

export function mapNotificationPreferenceRow(row: any): NotificationChannelPreferenceRecord {
  const isFieldRow = Boolean(row.field_id);
  return {
    id: row.id,
    farmerId: row.farmer_id ?? null,
    fieldId: row.field_id ?? null,
    principalType: (row.principal_type || 'FARMER') as NotificationPrincipalType,
    principalId: row.principal_id ?? null,
    scopeKey: row.scope_key,
    pushEnabled: isFieldRow ? parseNullableBoolean(row.push_enabled) : Boolean(row.push_enabled),
    smsEnabled: isFieldRow ? parseNullableBoolean(row.sms_enabled) : Boolean(row.sms_enabled),
    emailEnabled: isFieldRow ? parseNullableBoolean(row.email_enabled) : Boolean(row.email_enabled),
    minimumSeverity: (row.minimum_severity ?? (isFieldRow ? null : 'WARNING')) as AlertSeverity | null,
    dailySummaryEnabled: isFieldRow
      ? parseNullableBoolean(row.daily_summary_enabled)
      : Boolean(row.daily_summary_enabled),
    quietHoursEnabled: isFieldRow
      ? parseNullableBoolean(row.quiet_hours_enabled)
      : Boolean(row.quiet_hours_enabled),
    quietHoursStart: row.quiet_hours_start ?? null,
    quietHoursEnd: row.quiet_hours_end ?? null,
    timezone: row.timezone ?? (isFieldRow ? null : 'Asia/Kolkata'),
    smsConsentAt: row.sms_consent_at ?? null,
    emailConsentAt: row.email_consent_at ?? null,
    pushConsentAt: row.push_consent_at ?? null,
    smsOptedOutAt: row.sms_opted_out_at ?? null,
    emailOptedOutAt: row.email_opted_out_at ?? null,
    pushOptedOutAt: row.push_opted_out_at ?? null,
    preferredLanguage: normalizeTemplateLanguage(row.preferred_language),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export function validatePushSubscriptionInput(body: unknown): {
  valid: boolean;
  errors: string[];
  normalized?: {
    endpoint: string;
    p256dhKey: string;
    authKey: string;
    expirationTime: string | null;
  };
} {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { valid: false, errors: ['Push subscription payload must be a JSON object.'] };
  }
  const input = body as Record<string, unknown>;
  const errors: string[] = [];

  const endpointCheck = validatePushEndpointUrl(
    typeof input.endpoint === 'string' ? input.endpoint : ''
  );
  let normalizedEndpoint = '';
  if (!endpointCheck.valid || !endpointCheck.normalizedEndpoint) {
    errors.push(endpointCheck.error || 'endpoint is not a valid safe HTTPS URL.');
  } else {
    normalizedEndpoint = endpointCheck.normalizedEndpoint;
  }

  const keys =
    input.keys && typeof input.keys === 'object' && !Array.isArray(input.keys)
      ? (input.keys as Record<string, unknown>)
      : input;

  const p256dhRaw = typeof (keys.p256dh ?? input.p256dhKey) === 'string'
    ? String(keys.p256dh ?? input.p256dhKey).trim()
    : '';
  const authRaw = typeof (keys.auth ?? input.authKey) === 'string'
    ? String(keys.auth ?? input.authKey).trim()
    : '';

  if (!p256dhRaw || p256dhRaw.length < 16 || p256dhRaw.length > 512) {
    errors.push('Valid p256dh push encryption key is required.');
  }
  if (!authRaw || authRaw.length < 8 || authRaw.length > 256) {
    errors.push('Valid auth push secret key is required.');
  }

  let expirationTime: string | null = null;
  if (input.expirationTime !== undefined && input.expirationTime !== null && input.expirationTime !== '') {
    if (typeof input.expirationTime === 'number' && Number.isFinite(input.expirationTime)) {
      expirationTime = new Date(input.expirationTime).toISOString();
    } else if (typeof input.expirationTime === 'string' && !Number.isNaN(Date.parse(input.expirationTime))) {
      expirationTime = new Date(input.expirationTime).toISOString();
    } else {
      errors.push('expirationTime must be a valid epoch timestamp or ISO date string.');
    }
  }

  if (errors.length > 0) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    normalized: {
      endpoint: normalizedEndpoint,
      p256dhKey: p256dhRaw,
      authKey: authRaw,
      expirationTime,
    },
  };
}
