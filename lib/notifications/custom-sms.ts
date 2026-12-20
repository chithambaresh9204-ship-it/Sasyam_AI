import crypto from 'crypto';
import { db } from '@/lib/db';
import { isDestinationSuppressed, maskContactAddress } from '@/lib/notifications/suppressions';
import { normalizeIndianPhone } from '@/lib/notifications/validation';
import { estimateSmsSegments, type SmsSegmentationEstimate } from '@/lib/notifications/language';
import {
  getTextBeeConfigStatus,
  sendTextBeeSms,
  type TextBeeHttpTransport,
} from '@/lib/notifications/textbee-sms-service';
import { recordDeliveryAttempt } from '@/lib/notifications/web-push-service';

const MAX_CUSTOM_SMS_CHARS = 640;
const CUSTOM_SMS_RATE_LIMIT_PER_HOUR = 5;

export function isAdministratorFarmer(farmer: { id: string; username?: string }): boolean {
  const adminIdsRaw = process.env.ADMIN_FARMER_IDS?.trim();
  const adminUsernamesRaw = process.env.ADMIN_USERNAMES?.trim();
  if (!adminIdsRaw && !adminUsernamesRaw) {
    return false;
  }

  if (adminIdsRaw) {
    const allowedIds = new Set(
      adminIdsRaw
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    );
    if (allowedIds.has(farmer.id)) return true;
  }

  if (adminUsernamesRaw && farmer.username) {
    const allowedUsers = new Set(
      adminUsernamesRaw
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    );
    if (allowedUsers.has(farmer.username.toLowerCase())) return true;
  }

  return false;
}

export async function checkAdminSmsConsent(farmerId: string): Promise<{
  allowed: boolean;
  reason?: string;
}> {
  const pref = await db.get<{
    sms_enabled: number | boolean;
    sms_opted_out_at: string | null;
  }>(
    `SELECT sms_enabled, sms_opted_out_at
     FROM notification_channel_preferences
     WHERE farmer_id = ? AND field_id IS NULL AND principal_type = 'FARMER' AND principal_id = ?
     LIMIT 1`,
    [farmerId, farmerId]
  );

  if (!pref) {
    return {
      allowed: false,
      reason: 'SMS notification consent has not been enabled for this administrator account.',
    };
  }

  if (pref.sms_opted_out_at) {
    return {
      allowed: false,
      reason: 'Administrator account has opted out of SMS notifications.',
    };
  }

  const smsEnabled =
    pref.sms_enabled === true || pref.sms_enabled === 1 || String(pref.sms_enabled) === '1';
  if (!smsEnabled) {
    return {
      allowed: false,
      reason: 'SMS notifications are disabled in account notification preferences.',
    };
  }

  return { allowed: true };
}

export async function getCustomSmsAdminContext(farmer: { id: string; username?: string }) {
  const authorized = isAdministratorFarmer(farmer);
  const textbeeStatus = getTextBeeConfigStatus();
  const rawAdminPhone = process.env.ADMIN_TEST_PHONE?.trim() || '';
  const normalizedPhone = rawAdminPhone ? normalizeIndianPhone(rawAdminPhone) : null;
  const recipientMasked = normalizedPhone ? maskContactAddress('SMS', normalizedPhone) : null;

  const consent = authorized
    ? await checkAdminSmsConsent(farmer.id)
    : { allowed: false, reason: 'Administrator access required.' };
  const suppressionCheck =
    authorized && normalizedPhone
      ? await isDestinationSuppressed('SMS', normalizedPhone)
      : { suppressed: false };
  const suppressed = suppressionCheck.suppressed;

    const recentDeliveries = authorized
    ? await db.all<any>(
        `SELECT id, status, provider_status, provider_message_id, last_error, created_at, sent_at, delivered_at, failed_at
         FROM notification_deliveries
         WHERE channel = 'SMS'
           AND recipient_farmer_id = ?
           AND idempotency_key LIKE 'CUSTOM_SMS:%'
         ORDER BY created_at DESC
         LIMIT 10`,
        [farmer.id]
      )
    : [];

  return {
    authorized,
    textbeeConfigured: textbeeStatus.configured,
    recipientLocked: true,
    recipientConfigured: Boolean(normalizedPhone),
    recipientMasked,
    smsConsentGranted: consent.allowed,
    smsConsentReason: consent.reason || null,
    suppressed,
    recentDeliveries: recentDeliveries.map((row) => ({
      id: String(row.id),
      status: String(row.status),
      providerStatus: row.provider_status ? String(row.provider_status) : null,
      smsBatchId: row.provider_message_id ? String(row.provider_message_id) : null,
      lastError: row.last_error ? String(row.last_error) : null,
      createdAt: String(row.created_at),
      sentAt: row.sent_at ? String(row.sent_at) : null,
      deliveredAt: row.delivered_at ? String(row.delivered_at) : null,
      failedAt: row.failed_at ? String(row.failed_at) : null,
      recipientMasked,
    })),
  };
}

export async function sendAdminCustomSms(params: {
  farmer: { id: string; username?: string };
  message: unknown;
  confirmed: unknown;
  requestedRecipient?: unknown;
  idempotencyKey?: string;
  transport?: TextBeeHttpTransport;
}): Promise<{
  statusCode: number;
  body: Record<string, unknown>;
}> {
  if (!isAdministratorFarmer(params.farmer)) {
    return {
      statusCode: 403,
      body: { success: false, error: 'Forbidden: Administrator access required.' },
    };
  }

  if (params.confirmed !== true) {
    return {
      statusCode: 400,
      body: {
        success: false,
        error: 'Explicit confirmation is required before sending a custom SMS.',
        code: 'CONFIRMATION_REQUIRED',
      },
    };
  }

  if (typeof params.message !== 'string') {
    return {
      statusCode: 400,
      body: { success: false, error: 'Custom SMS message must be a string.' },
    };
  }

  const trimmedMessage = params.message.trim();
  if (!trimmedMessage) {
    return {
      statusCode: 400,
      body: { success: false, error: 'Custom SMS message cannot be empty.', code: 'EMPTY_MESSAGE' },
    };
  }

  if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/.test(trimmedMessage)) {
    return {
      statusCode: 400,
      body: { success: false, error: 'Custom SMS message contains unsupported control characters.' },
    };
  }

  const segmentation: SmsSegmentationEstimate = estimateSmsSegments(trimmedMessage);
  if (segmentation.characterCount > MAX_CUSTOM_SMS_CHARS) {
    return {
      statusCode: 400,
      body: {
        success: false,
        error: `Custom SMS exceeds maximum allowed length of ${MAX_CUSTOM_SMS_CHARS} characters.`,
      },
    };
  }

  const rawAdminPhone = process.env.ADMIN_TEST_PHONE?.trim() || '';
  const normalizedPhone = normalizeIndianPhone(rawAdminPhone);
  if (!normalizedPhone) {
    return {
      statusCode: 503,
      body: {
        success: false,
        error: 'ADMIN_TEST_PHONE is not configured or is not a valid Indian mobile number.',
      },
    };
  }

  if (
    typeof params.requestedRecipient === 'string' &&
    params.requestedRecipient.trim() !== ''
  ) {
    const requestedNormalized = normalizeIndianPhone(params.requestedRecipient.trim());
    if (requestedNormalized !== normalizedPhone) {
      return {
        statusCode: 403,
        body: {
          success: false,
          error: 'Recipient is locked to the configured ADMIN_TEST_PHONE. Arbitrary recipients are not permitted.',
          code: 'RECIPIENT_LOCKED',
        },
      };
    }
  }

  const consent = await checkAdminSmsConsent(params.farmer.id);
  if (!consent.allowed) {
    return {
      statusCode: 403,
      body: {
        success: false,
        error: consent.reason || 'SMS consent not granted.',
        code: 'SMS_CONSENT_REQUIRED',
      },
    };
  }

  const suppressionCheck = await isDestinationSuppressed('SMS', normalizedPhone);
  if (suppressionCheck.suppressed) {
    return {
      statusCode: 403,
      body: {
        success: false,
        error: 'Configured ADMIN_TEST_PHONE is suppressed (opted out / carrier blocked).',
        code: 'DESTINATION_SUPPRESSED',
      },
    };
  }

  const textbeeStatus = getTextBeeConfigStatus();
  if (!textbeeStatus.configured) {
    return {
      statusCode: 503,
      body: {
        success: false,
        error: textbeeStatus.reason || 'TextBee SMS is not configured.',
      },
    };
  }

  const rawIdemp = params.idempotencyKey?.trim() || crypto.randomUUID();
  const dbIdempotencyKey = rawIdemp.startsWith('CUSTOM_SMS:')
    ? rawIdemp.slice(0, 192)
    : `CUSTOM_SMS:${params.farmer.id}:${rawIdemp}`.slice(0, 192);

  // Deduplicate by idempotencyKey before rate-limit or sending
  const existing = await db.get<any>(
    `SELECT id, status, provider_status, provider_message_id, last_error, created_at
     FROM notification_deliveries
     WHERE idempotency_key = ?
     LIMIT 1`,
    [dbIdempotencyKey]
  );

  if (existing) {
    return {
      statusCode: 200,
      body: {
        success: true,
        duplicate: true,
        deliveryId: existing.id,
        status: existing.status,
        smsBatchId: existing.provider_message_id || null,
        providerStatus: existing.provider_status || null,
        recipientMasked: maskContactAddress('SMS', normalizedPhone),
        segmentation,
      },
    };
  }

  // Enforce hourly rate limit on custom SMS
  const oneHourAgoIso = new Date(Date.now() - 60 * 60 * 1000).toISOString();
  const recentCountRow = await db.get<{ cnt: number }>(
    `SELECT COUNT(*) AS cnt
     FROM notification_deliveries
     WHERE channel = 'SMS'
       AND recipient_farmer_id = ?
       AND idempotency_key LIKE 'CUSTOM_SMS:%'
       AND created_at >= ?`,
    [params.farmer.id, oneHourAgoIso]
  );
  if (Number(recentCountRow?.cnt || 0) >= CUSTOM_SMS_RATE_LIMIT_PER_HOUR) {
    return {
      statusCode: 429,
      body: {
        success: false,
        error: `Custom SMS rate limit exceeded (max ${CUSTOM_SMS_RATE_LIMIT_PER_HOUR} per hour).`,
        code: 'RATE_LIMITED',
      },
    };
  }

  const ownedField = await db.get<{ id: string }>(
    `SELECT id FROM fields WHERE farmer_id = ? ORDER BY created_at ASC LIMIT 1`,
    [params.farmer.id]
  );

  const nowIso = new Date().toISOString();
  const requestTs = nowIso;
  const deliveryId = ownedField ? `NDEL-${crypto.randomUUID().slice(0, 12).toUpperCase()}` : null;

  if (deliveryId && ownedField) {
    await db.run(
      `INSERT INTO notification_deliveries (
        id, alert_id, field_id, recipient_principal_type, recipient_principal_id,
        recipient_farmer_id, recipient_membership_id, recipient_role,
        channel, status, idempotency_key, attempt_count,
        created_at, updated_at
      ) VALUES (?, NULL, ?, 'FARMER', ?, ?, NULL, 'OWNER', 'SMS', 'PROCESSING', ?, 0, ?, ?)`,
      [deliveryId, ownedField.id, params.farmer.id, params.farmer.id, dbIdempotencyKey, nowIso, nowIso]
    );
  }

  const sendRes = await sendTextBeeSms({
    toPhone: normalizedPhone,
    body: trimmedMessage,
    deliveryId: deliveryId || undefined,
    idempotencyKey: dbIdempotencyKey,
    transport: params.transport,
  });

  const respIso = new Date().toISOString();
  const maskedPhone = maskContactAddress('SMS', normalizedPhone);

  if (deliveryId) {
    const finalStatus =
      sendRes.outcome === 'SENT'
        ? 'SENT'
        : sendRes.outcome === 'SUBMISSION_UNKNOWN'
          ? 'SUBMISSION_UNKNOWN'
          : 'FAILED';

    await db.run(
      `UPDATE notification_deliveries
       SET status = ?,
           attempt_count = 1,
           provider_message_id = ?,
           provider_status = ?,
           last_error = ?,
           sent_at = CASE WHEN ? = 'SENT' THEN ? ELSE NULL END,
           failed_at = CASE WHEN ? = 'FAILED' THEN ? ELSE NULL END,
           updated_at = ?
       WHERE id = ?`,
      [
        finalStatus,
        sendRes.smsBatchId,
        sendRes.providerStatus,
        sendRes.outcome === 'SENT' ? null : sendRes.errorMessage,
        finalStatus,
        respIso,
        finalStatus,
        respIso,
        respIso,
        deliveryId,
      ]
    );

    await recordDeliveryAttempt({
      deliveryId,
      attemptNumber: 1,
      provider: 'textbee',
      requestTimestamp: requestTs,
      responseTimestamp: respIso,
      responseStatus: sendRes.responseStatus,
      errorCode: sendRes.errorCode,
      errorMessage: sendRes.errorMessage || null,
      result:
        sendRes.outcome === 'SENT'
          ? 'SENT'
          : sendRes.outcome === 'SUBMISSION_UNKNOWN'
            ? 'SUBMISSION_UNKNOWN'
            : 'PERMANENT_FAILURE',
    });
  }

  await db.run(
    `INSERT INTO sms_alerts_log (farmer_id, field_id, phone, alert_type, message, status, sent_at)
     VALUES (?, ?, ?, 'ADMIN_CUSTOM_SMS', ?, ?, ?)`,
    [
      params.farmer.id,
      ownedField?.id || 'ADMIN_CUSTOM',
      maskedPhone,
      trimmedMessage,
      sendRes.outcome === 'SENT' ? 'SENT' : sendRes.outcome,
      respIso,
    ]
  );

  const ok = sendRes.outcome === 'SENT';
  return {
    statusCode: ok ? 200 : sendRes.outcome === 'SUBMISSION_UNKNOWN' ? 504 : 502,
    body: {
      success: ok,
      deliveryId,
      status:
        sendRes.outcome === 'SENT'
          ? 'SENT'
          : sendRes.outcome === 'SUBMISSION_UNKNOWN'
            ? 'SUBMISSION_UNKNOWN'
            : 'FAILED',
      smsBatchId: sendRes.smsBatchId,
      providerStatus: sendRes.providerStatus,
      recipientMasked: maskedPhone,
      segmentation,
      error: ok ? undefined : sendRes.errorMessage,
    },
  };
}
