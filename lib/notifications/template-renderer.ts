import type {
  NotificationChannel,
  NotificationTemplateAlertType,
  NotificationTemplateLanguage,
  NotificationTemplateRecord,
} from '@/lib/db/types';
import {
  countUnicodeCharacters,
  estimateSmsSegments,
  normalizeTemplateLanguage,
  SUPPORTED_TEMPLATE_LANGUAGES,
  type SmsSegmentationEstimate,
} from './language';

export { SUPPORTED_TEMPLATE_LANGUAGES, estimateSmsSegments, type SmsSegmentationEstimate };

export const SUPPORTED_NOTIFICATION_ALERT_TYPES: readonly NotificationTemplateAlertType[] = [
  'LOW_SOIL_MOISTURE_CRITICAL',
  'LOW_SOIL_MOISTURE_WARNING',
  'EXCESSIVE_SOIL_MOISTURE',
  'SENSOR_OFFLINE',
  'IRRIGATION_SCHEDULE_DELAY',
  'IRRIGATION_EXECUTION_FAILURE',
];

export const NOTIFICATION_TEMPLATE_LANGUAGE = 'en' as const;
export const MAX_SMS_TEMPLATE_BODY_LENGTH = 320;
export const MAX_SMS_MESSAGE_LENGTH = 480;
export const MAX_EMAIL_TEMPLATE_BODY_LENGTH = 5000;
export const MAX_PUSH_TEMPLATE_BODY_LENGTH = 1200;
export const MAX_PUSH_TEMPLATE_TITLE_LENGTH = 100;
export const MAX_PUSH_TEMPLATE_PAYLOAD_BYTES = 4096;

export const COMMON_NOTIFICATION_TEMPLATE_VARIABLES = [
  'field_name',
  'field_id',
  'alert_type',
  'current_time',
  'alert_time',
  'farmer_name',
  'crop_name',
] as const;

export const ALERT_NOTIFICATION_TEMPLATE_VARIABLES: Record<
  NotificationTemplateAlertType,
  readonly string[]
> = {
  LOW_SOIL_MOISTURE_CRITICAL: ['moisture', 'threshold'],
  LOW_SOIL_MOISTURE_WARNING: ['moisture', 'threshold'],
  EXCESSIVE_SOIL_MOISTURE: ['moisture', 'threshold'],
  SENSOR_OFFLINE: ['sensor_name', 'sensor_id', 'last_reading_time'],
  IRRIGATION_SCHEDULE_DELAY: ['schedule_time', 'scheduled_time'],
  IRRIGATION_EXECUTION_FAILURE: ['execution_status', 'irrigation_status'],
};

export function getAvailableNotificationTemplateVariables(
  alertType: string
): string[] {
  if (!(SUPPORTED_NOTIFICATION_ALERT_TYPES as readonly string[]).includes(alertType)) {
    return [];
  }
  return [
    ...COMMON_NOTIFICATION_TEMPLATE_VARIABLES,
    ...ALERT_NOTIFICATION_TEMPLATE_VARIABLES[alertType as NotificationTemplateAlertType],
  ];
}

const TEMPLATE_KEYS = new Set([
  'id',
  'farmerId',
  'fieldId',
  'alertType',
  'channel',
  'language',
  'subjectTemplate',
  'titleTemplate',
  'bodyTemplate',
  'enabled',
  'createdBy',
  'updatedBy',
]);

export class NotificationTemplateError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'NotificationTemplateError';
    this.code = code;
  }
}

export interface ValidatedNotificationTemplateInput {
  id: string;
  farmerId: string;
  fieldId: string | null;
  alertType: NotificationTemplateAlertType;
  channel: NotificationChannel;
  language: NotificationTemplateLanguage;
  subjectTemplate: string | null;
  titleTemplate: string | null;
  bodyTemplate: string;
  enabled: boolean;
  createdBy: string | null;
  updatedBy: string | null;
}

export function validateTemplateVariables(
  alertType: string,
  templateText: string
): string[] {
  if (!(SUPPORTED_NOTIFICATION_ALERT_TYPES as readonly string[]).includes(alertType)) {
    throw new NotificationTemplateError('UNSUPPORTED_ALERT_TYPE', 'Unsupported notification alert type.');
  }

  const allowed = new Set<string>([
    ...COMMON_NOTIFICATION_TEMPLATE_VARIABLES,
    ...ALERT_NOTIFICATION_TEMPLATE_VARIABLES[alertType as NotificationTemplateAlertType],
  ]);
  const errors: string[] = [];
  const tokenPattern = /{{([^{}]*)}}/g;
  let match: RegExpExecArray | null;

  while ((match = tokenPattern.exec(templateText)) !== null) {
    const name = match[1].trim();
    if (!/^[a-z][a-z0-9_]*$/.test(name)) {
      errors.push(`Invalid template variable syntax: {{${name}}}.`);
    } else if (!allowed.has(name)) {
      errors.push(`Variable "${name}" is not supported for alert type ${alertType}.`);
    }
  }

  const withoutValidTokens = templateText.replace(tokenPattern, '');
  if (withoutValidTokens.includes('{{') || withoutValidTokens.includes('}}')) {
    errors.push('Template contains an unresolved or malformed variable expression.');
  }
  return errors;
}

function isOptionalString(value: unknown, maxLength: number, label: string, errors: string[]): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') {
    errors.push(`${label} must be a string or null.`);
    return null;
  }
  if (countUnicodeCharacters(value) > maxLength) {
    errors.push(`${label} exceeds the maximum length of ${maxLength}.`);
  }
  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(value)) {
    errors.push(`${label} contains unsupported control characters.`);
  }
  return value;
}

function readIdentifier(value: unknown, label: string, errors: string[], nullable = false): string | null {
  if (nullable && (value === null || value === undefined)) return null;
  if (typeof value !== 'string' || !value.trim() || value.length > 64) {
    errors.push(`${label} must be a non-empty string of at most 64 characters.`);
    return null;
  }
  return value.trim();
}

export function validateNotificationTemplateInput(
  input: unknown
): { valid: boolean; errors: string[]; normalized?: ValidatedNotificationTemplateInput } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { valid: false, errors: ['Template must be a JSON object.'] };
  }

  const value = input as Record<string, unknown>;
  const errors = Object.keys(value)
    .filter((key) => !TEMPLATE_KEYS.has(key))
    .map((key) => `Unsupported template property: ${key}.`);

  const id = readIdentifier(value.id, 'id', errors);
  const farmerId = readIdentifier(value.farmerId, 'farmerId', errors);
  const fieldId = readIdentifier(value.fieldId, 'fieldId', errors, true);
  const createdBy = readIdentifier(value.createdBy, 'createdBy', errors, true);
  const updatedBy = readIdentifier(value.updatedBy, 'updatedBy', errors, true);
  const alertType =
    typeof value.alertType === 'string' &&
    (SUPPORTED_NOTIFICATION_ALERT_TYPES as readonly string[]).includes(value.alertType)
      ? (value.alertType as NotificationTemplateAlertType)
      : null;
  const channel =
    value.channel === 'SMS' || value.channel === 'EMAIL' || value.channel === 'PUSH'
      ? value.channel
      : null;
  const language = normalizeTemplateLanguage(value.language);

  if (!alertType) errors.push('alertType is not a supported canonical alert type.');
  if (!channel) errors.push('channel must be SMS, EMAIL, or PUSH.');
  if (!language) {
    errors.push(
      `language must be a supported language identifier (${SUPPORTED_TEMPLATE_LANGUAGES.join(', ')}).`
    );
  }
  if (typeof value.enabled !== 'boolean') errors.push('enabled must be a boolean.');

  const bodyLimit =
    channel === 'SMS'
      ? MAX_SMS_TEMPLATE_BODY_LENGTH
      : channel === 'PUSH'
        ? MAX_PUSH_TEMPLATE_BODY_LENGTH
        : MAX_EMAIL_TEMPLATE_BODY_LENGTH;
  const bodyTemplate = isOptionalString(value.bodyTemplate, bodyLimit, 'bodyTemplate', errors);
  if (!bodyTemplate?.trim()) errors.push('bodyTemplate is required and cannot be empty.');

  const subjectTemplate = isOptionalString(value.subjectTemplate, 140, 'subjectTemplate', errors);
  const titleTemplate = isOptionalString(
    value.titleTemplate,
    MAX_PUSH_TEMPLATE_TITLE_LENGTH,
    'titleTemplate',
    errors
  );

  if (channel === 'EMAIL' && !subjectTemplate?.trim()) {
    errors.push('subjectTemplate is required for EMAIL templates.');
  }
  if (channel !== 'EMAIL' && subjectTemplate !== null) {
    errors.push('subjectTemplate is only supported for EMAIL templates.');
  }
  if (channel === 'PUSH' && !titleTemplate?.trim()) {
    errors.push('titleTemplate is required for PUSH templates.');
  }
  if (channel !== 'PUSH' && titleTemplate !== null) {
    errors.push('titleTemplate is only supported for PUSH templates.');
  }

  if (alertType) {
    for (const [label, text] of [
      ['bodyTemplate', bodyTemplate],
      ['subjectTemplate', subjectTemplate],
      ['titleTemplate', titleTemplate],
    ] as const) {
      if (text) {
        errors.push(...validateTemplateVariables(alertType, text).map((error) => `${label}: ${error}`));
      }
    }
  }

  if (
    errors.length > 0 ||
    !id ||
    !farmerId ||
    !alertType ||
    !channel ||
    !language ||
    !bodyTemplate
  ) {
    return { valid: false, errors };
  }

  return {
    valid: true,
    errors: [],
    normalized: {
      id,
      farmerId,
      fieldId,
      alertType,
      channel,
      language,
      subjectTemplate,
      titleTemplate,
      bodyTemplate,
      enabled: value.enabled as boolean,
      createdBy,
      updatedBy,
    },
  };
}

function safeVariableValue(value: unknown): string {
  if (value === null || value === undefined) return 'Unavailable';
  let str: string;
  if (typeof value === 'string') {
    str = value;
  } else if (typeof value === 'number') {
    str = Number.isFinite(value) ? String(value) : 'Unavailable';
  } else if (typeof value === 'boolean') {
    str = String(value);
  } else {
    return 'Unavailable';
  }
  const cleaned = str
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ')
    .replace(/{{|}}/g, '')
    .trim();
  return cleaned || 'Unavailable';
}

function renderText(templateText: string, alertType: string, variables: Record<string, unknown>): string {
  const errors = validateTemplateVariables(alertType, templateText);
  if (errors.length > 0) {
    throw new NotificationTemplateError('INVALID_TEMPLATE_VARIABLE', errors[0]);
  }

  const rendered = templateText.replace(/{{([a-z][a-z0-9_]*)}}/g, (_token, name: string) =>
    safeVariableValue(variables[name])
  );
  if (rendered.includes('{{') || rendered.includes('}}')) {
    throw new NotificationTemplateError('UNRESOLVED_TEMPLATE_VARIABLE', 'Template contains an unresolved variable.');
  }
  return rendered;
}

function sanitizePlainText(value: string): string {
  return value.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ').trim();
}

export interface RenderedNotificationContent {
  subject?: string;
  title?: string;
  body: string;
  smsSegments?: SmsSegmentationEstimate;
}

export function renderNotificationTemplate(
  template: NotificationTemplateRecord,
  variables: Record<string, unknown>
): RenderedNotificationContent {
  const body = sanitizePlainText(renderText(template.bodyTemplate, template.alertType, variables));
  if (!body) {
    throw new NotificationTemplateError('EMPTY_RENDERED_BODY', 'Rendered notification body is empty.');
  }

  if (template.channel === 'SMS') {
    if (countUnicodeCharacters(body) > MAX_SMS_TEMPLATE_BODY_LENGTH || body.length > 1600) {
      throw new NotificationTemplateError('SMS_BODY_TOO_LONG', 'Rendered SMS template exceeds the maximum length.');
    }
    return { body, smsSegments: estimateSmsSegments(body) };
  }

  if (template.channel === 'EMAIL') {
    const subject = sanitizePlainText(
      renderText(template.subjectTemplate || '', template.alertType, variables)
    );
    if (!subject || countUnicodeCharacters(subject) > 140) {
      throw new NotificationTemplateError('INVALID_EMAIL_SUBJECT', 'Rendered email subject is empty or too long.');
    }
    if (countUnicodeCharacters(body) > MAX_EMAIL_TEMPLATE_BODY_LENGTH) {
      throw new NotificationTemplateError('EMAIL_BODY_TOO_LONG', 'Rendered email body exceeds the maximum length.');
    }
    return { subject, body };
  }

  const title = sanitizePlainText(
    renderText(template.titleTemplate || '', template.alertType, variables)
  );
  if (!title || countUnicodeCharacters(title) > MAX_PUSH_TEMPLATE_TITLE_LENGTH) {
    throw new NotificationTemplateError('INVALID_PUSH_TITLE', 'Rendered push title is empty or too long.');
  }
  const payloadBytes = Buffer.byteLength(
    JSON.stringify({
      alertId: '',
      fieldId: '',
      alertType: template.alertType,
      severity: '',
      title,
      message: body,
      url: '',
      sentAt: '',
    }),
    'utf8'
  );
  if (
    countUnicodeCharacters(body) > MAX_PUSH_TEMPLATE_BODY_LENGTH ||
    payloadBytes > MAX_PUSH_TEMPLATE_PAYLOAD_BYTES
  ) {
    throw new NotificationTemplateError('PUSH_PAYLOAD_TOO_LARGE', 'Rendered Web Push payload exceeds the supported size.');
  }
  return { title, body };
}

