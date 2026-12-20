import { db } from '@/lib/db';
import type {
  NotificationChannel,
  NotificationTemplateAlertType,
  NotificationTemplateLanguage,
  NotificationTemplateRecord,
} from '@/lib/db/types';
import {
  DEFAULT_TEMPLATE_LANGUAGE,
  isSupportedTemplateLanguage,
} from './language';
import { NotificationTemplateError, SUPPORTED_NOTIFICATION_ALERT_TYPES } from './template-renderer';

export type NotificationTemplateSourceScope = 'FIELD' | 'ACCOUNT' | 'BUILT_IN';

export interface NotificationTemplateResolution {
  template: NotificationTemplateRecord | null;
  requestedLanguage: NotificationTemplateLanguage;
  resolvedLanguage: NotificationTemplateLanguage;
  sourceScope: NotificationTemplateSourceScope;
  fallbackUsed: boolean;
  fallbackReason:
    | 'FIELD_TEMPLATE_MATCH'
    | 'ACCOUNT_TEMPLATE_MATCH'
    | 'FIELD_ENGLISH_FALLBACK'
    | 'ACCOUNT_ENGLISH_FALLBACK'
    | 'NO_FIELD_TEMPLATE'
    | 'FIELD_TEMPLATE_DISABLED'
    | 'NO_ACCOUNT_TEMPLATE'
    | 'ACCOUNT_TEMPLATE_DISABLED';
  variables: Record<string, unknown>;
}

function dbBoolean(value: unknown): boolean {
  return value === true || value === 1 || value === '1' || value === 't' || value === 'true';
}

function mapTemplateRow(row: any): NotificationTemplateRecord {
  return {
    id: String(row.id),
    farmerId: String(row.farmer_id),
    fieldId: row.field_id === null || row.field_id === undefined ? null : String(row.field_id),
    alertType: String(row.alert_type) as NotificationTemplateAlertType,
    channel: String(row.channel) as NotificationChannel,
    language: String(row.language) as NotificationTemplateLanguage,
    subjectTemplate: row.subject_template === null || row.subject_template === undefined
      ? null
      : String(row.subject_template),
    titleTemplate: row.title_template === null || row.title_template === undefined
      ? null
      : String(row.title_template),
    bodyTemplate: String(row.body_template),
    enabled: dbBoolean(row.enabled),
    createdBy: row.created_by ? String(row.created_by) : null,
    updatedBy: row.updated_by ? String(row.updated_by) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function parseMetadata(raw: unknown): Record<string, unknown> {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const value = JSON.parse(raw);
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function readMetadataText(metadata: Record<string, unknown>, key: string): string | null {
  const value = metadata[key];
  if (typeof value === 'string' && value.trim()) return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

export async function resolveNotificationTemplate(options: {
  alert: Record<string, unknown>;
  channel: NotificationChannel;
  language?: string;
  now?: Date;
}): Promise<NotificationTemplateResolution> {
  const alert = options.alert;
  const fieldId = typeof alert.field_id === 'string' ? alert.field_id : '';
  const expectedOwnerId = typeof alert.owner_id === 'string' ? alert.owner_id : '';
  const alertType = typeof alert.alert_type === 'string' ? alert.alert_type : '';
  const rawLanguage = options.language === undefined ? DEFAULT_TEMPLATE_LANGUAGE : options.language;

  if (!fieldId || !expectedOwnerId) {
    throw new NotificationTemplateError('INVALID_ALERT_SCOPE', 'Alert scope could not be verified.');
  }
  if (!(SUPPORTED_NOTIFICATION_ALERT_TYPES as readonly string[]).includes(alertType)) {
    throw new NotificationTemplateError('UNSUPPORTED_ALERT_TYPE', 'Unsupported notification alert type.');
  }
  if (!isSupportedTemplateLanguage(rawLanguage)) {
    throw new NotificationTemplateError('UNSUPPORTED_LANGUAGE', 'Unsupported notification template language.');
  }
  const requestedLanguage: NotificationTemplateLanguage = rawLanguage;

  const field = await db.get<any>(
    `SELECT f.id, f.farmer_id, f.name AS field_name, f.crop_type, owner.name AS farmer_name,
            sensor.model AS sensor_name, sensor.last_seen AS sensor_last_seen
     FROM fields f
     JOIN farmers owner ON owner.id = f.farmer_id
     LEFT JOIN sensors sensor ON sensor.id = ? AND sensor.field_id = f.id
     WHERE f.id = ? AND f.farmer_id = ?`,
    [alert.sensor_id || null, fieldId, expectedOwnerId]
  );
  if (!field) {
    throw new NotificationTemplateError('INVALID_ALERT_SCOPE', 'Alert field ownership could not be verified.');
  }

  const [fieldRow, accountRow, fieldEnRow, accountEnRow] = await Promise.all([
    db.get<any>(
      `SELECT * FROM notification_templates
       WHERE farmer_id = ? AND field_id = ? AND alert_type = ? AND channel = ? AND language = ?`,
      [field.farmer_id, field.id, alertType, options.channel, requestedLanguage]
    ),
    db.get<any>(
      `SELECT * FROM notification_templates
       WHERE farmer_id = ? AND field_id IS NULL AND alert_type = ? AND channel = ? AND language = ?`,
      [field.farmer_id, alertType, options.channel, requestedLanguage]
    ),
    requestedLanguage !== DEFAULT_TEMPLATE_LANGUAGE
      ? db.get<any>(
          `SELECT * FROM notification_templates
           WHERE farmer_id = ? AND field_id = ? AND alert_type = ? AND channel = ? AND language = ?`,
          [field.farmer_id, field.id, alertType, options.channel, DEFAULT_TEMPLATE_LANGUAGE]
        )
      : Promise.resolve(undefined),
    requestedLanguage !== DEFAULT_TEMPLATE_LANGUAGE
      ? db.get<any>(
          `SELECT * FROM notification_templates
           WHERE farmer_id = ? AND field_id IS NULL AND alert_type = ? AND channel = ? AND language = ?`,
          [field.farmer_id, alertType, options.channel, DEFAULT_TEMPLATE_LANGUAGE]
        )
      : Promise.resolve(undefined),
  ]);

  let selectedTemplate: NotificationTemplateRecord | null = null;
  let sourceScope: NotificationTemplateSourceScope = 'BUILT_IN';
  let resolvedLanguage: NotificationTemplateLanguage = DEFAULT_TEMPLATE_LANGUAGE;
  let fallbackUsed = false;
  let fallbackReason: NotificationTemplateResolution['fallbackReason'];

  if (fieldRow && dbBoolean(fieldRow.enabled)) {
    selectedTemplate = mapTemplateRow(fieldRow);
    sourceScope = 'FIELD';
    resolvedLanguage = requestedLanguage;
    fallbackReason = 'FIELD_TEMPLATE_MATCH';
  } else if (accountRow && dbBoolean(accountRow.enabled)) {
    selectedTemplate = mapTemplateRow(accountRow);
    sourceScope = 'ACCOUNT';
    resolvedLanguage = requestedLanguage;
    fallbackUsed = Boolean(fieldRow && !dbBoolean(fieldRow.enabled));
    fallbackReason = 'ACCOUNT_TEMPLATE_MATCH';
  } else if (requestedLanguage !== DEFAULT_TEMPLATE_LANGUAGE && fieldEnRow && dbBoolean(fieldEnRow.enabled)) {
    selectedTemplate = mapTemplateRow(fieldEnRow);
    sourceScope = 'FIELD';
    resolvedLanguage = DEFAULT_TEMPLATE_LANGUAGE;
    fallbackUsed = true;
    fallbackReason = 'FIELD_ENGLISH_FALLBACK';
  } else if (requestedLanguage !== DEFAULT_TEMPLATE_LANGUAGE && accountEnRow && dbBoolean(accountEnRow.enabled)) {
    selectedTemplate = mapTemplateRow(accountEnRow);
    sourceScope = 'ACCOUNT';
    resolvedLanguage = DEFAULT_TEMPLATE_LANGUAGE;
    fallbackUsed = true;
    fallbackReason = 'ACCOUNT_ENGLISH_FALLBACK';
  } else {
    fallbackUsed = requestedLanguage !== DEFAULT_TEMPLATE_LANGUAGE || Boolean(fieldRow || accountRow);
    if (accountRow && !dbBoolean(accountRow.enabled)) {
      fallbackReason = 'ACCOUNT_TEMPLATE_DISABLED';
    } else if (fieldRow && !dbBoolean(fieldRow.enabled)) {
      fallbackReason = 'FIELD_TEMPLATE_DISABLED';
    } else if (fieldRow) {
      fallbackReason = 'NO_ACCOUNT_TEMPLATE';
    } else {
      fallbackReason = 'NO_FIELD_TEMPLATE';
    }
  }

  const metadata = parseMetadata(alert.metadata_json);
  const moistureType =
    alertType === 'LOW_SOIL_MOISTURE_CRITICAL' ||
    alertType === 'LOW_SOIL_MOISTURE_WARNING' ||
    alertType === 'EXCESSIVE_SOIL_MOISTURE';
  const nowIso = (options.now || new Date()).toISOString();
  const variables: Record<string, unknown> = {
    field_name: field.field_name,
    field_id: field.id,
    alert_type: alertType,
    current_time: nowIso,
    alert_time: alert.triggered_at || nowIso,
    farmer_name: field.farmer_name,
    crop_name: field.crop_type,
  };

  if (moistureType) {
    variables.moisture = alert.metric_value;
    variables.threshold = alert.threshold_value;
  } else if (alertType === 'SENSOR_OFFLINE') {
    variables.sensor_name = field.sensor_name;
    variables.sensor_id = alert.sensor_id;
    variables.last_reading_time =
      readMetadataText(metadata, 'lastSeenIso') || field.sensor_last_seen;
  } else if (alertType === 'IRRIGATION_SCHEDULE_DELAY') {
    let scheduleTime = readMetadataText(metadata, 'scheduledTime');
    if (!scheduleTime && typeof alert.schedule_id === 'string') {
      const schedule = await db.get<{ scheduled_time: string | null }>(
        `SELECT scheduled_time FROM irrigation_schedules
         WHERE id = ? AND field_id = ? AND farmer_id = ?`,
        [alert.schedule_id, field.id, field.farmer_id]
      );
      scheduleTime = schedule?.scheduled_time || null;
    }
    variables.schedule_time = scheduleTime;
    variables.scheduled_time = scheduleTime;
  } else if (alertType === 'IRRIGATION_EXECUTION_FAILURE') {
    const execStatus = readMetadataText(metadata, 'executionStatus');
    variables.execution_status = execStatus;
    variables.irrigation_status = execStatus;
  }

  return {
    template: selectedTemplate,
    requestedLanguage,
    resolvedLanguage,
    sourceScope,
    fallbackUsed,
    fallbackReason,
    variables,
  };
}
