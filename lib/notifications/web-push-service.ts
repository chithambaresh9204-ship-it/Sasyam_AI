import crypto from 'crypto';
import {
  getVapidHeaders,
  sendNotification,
  type RequestOptions,
  type Urgency,
} from 'web-push';
import { db, type DatabaseTransaction } from '@/lib/db';
import type {
  AlertRecord,
  AlertSeverity,
  NotificationDeliveryAttemptRecord,
  NotificationDeliveryRecord,
  NotificationPrincipalType,
} from '@/lib/db/types';
import { resolveFieldNotificationRecipients } from '@/lib/notifications/recipient-resolver';
import {
  createPinnedSsrfSafeHttpsAgent,
  defaultPushDnsResolver,
  type PushDnsResolver,
  validatePushEndpointWithDns,
} from '@/lib/notifications/push-endpoint-security';
import {
  MAX_PUSH_TEMPLATE_PAYLOAD_BYTES,
  NotificationTemplateError,
} from './template-renderer';

export const MAX_PUSH_ATTEMPTS = 4;
export const PUSH_RETRY_BACKOFF_MS = [60_000, 300_000, 900_000] as const;
export const PUSH_REQUEST_TIMEOUT_MS = 5000;
export const DEFAULT_PROCESSING_LEASE_MS = 5 * 60 * 1000;

export function getProcessingLeaseMs(overrideMs?: number): number {
  const raw =
    overrideMs !== undefined
      ? overrideMs
      : Number(process.env.PUSH_PROCESSING_LEASE_MS || DEFAULT_PROCESSING_LEASE_MS);
  if (!Number.isFinite(raw) || raw < 1000) return DEFAULT_PROCESSING_LEASE_MS;
  return Math.min(Math.round(raw), 60 * 60 * 1000);
}

export interface VapidPublicStatus {
  configured: boolean;
  publicKey: string | null;
  subjectConfigured: boolean;
  reason?: string;
}

export interface ValidatedVapidConfig {
  configured: true;
  publicKey: string;
  privateKey: string;
  subject: string;
}

export interface SafeWebPushPayload {
  alertId: string;
  fieldId: string;
  alertType: string;
  severity: AlertSeverity;
  title: string;
  message: string;
  url: string;
  sentAt: string;
}

export interface WebPushSendResponse {
  statusCode: number;
  headers?: Record<string, string | string[] | undefined>;
  body?: string;
}

export type WebPushTransport = (
  subscription: {
    endpoint: string;
    keys: {
      p256dh: string;
      auth: string;
    };
  },
  payload: string,
  options: RequestOptions
) => Promise<WebPushSendResponse>;

export interface PushDispatchFailure {
  statusCode: number | null;
  errorCode: string;
  errorMessage: string;
  retryable: boolean;
  expiredSubscription: boolean;
}

const URL_SAFE_BASE64_RE = /^[A-Za-z0-9\-_]+$/;

function isUniqueViolationError(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  if (!e) return false;
  if (e.code === '23505' || e.code === 'SQLITE_CONSTRAINT' || e.code === 'SQLITE_CONSTRAINT_UNIQUE') {
    return true;
  }
  const msg = String(e.message || '').toLowerCase();
  return msg.includes('unique constraint') || msg.includes('duplicate key');
}

function isRetryableNetworkError(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  const code = String(e?.code || '').toUpperCase();
  if (
    code === 'ETIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'EHOSTUNREACH' ||
    code === 'EPIPE' ||
    code === 'ESOCKETTIMEDOUT' ||
    code === 'ENDPOINT_DNS_FAILED' ||
    code === 'PUSH_TIMEOUT'
  ) {
    return true;
  }
  const msg = String(e?.message || '').toLowerCase();
  return (
    msg.includes('socket timeout') ||
    msg.includes('request timed out') ||
    msg.includes('timed out') ||
    msg.includes('socket hang up')
  );
}

function isValidVapidSubject(subject: string): boolean {
  if (!subject || /\s/.test(subject)) return false;
  if (subject.startsWith('mailto:')) {
    const email = subject.slice('mailto:'.length);
    const atIndex = email.indexOf('@');
    return atIndex > 0 && email.indexOf('.', atIndex + 2) > atIndex + 1;
  }
  try {
    const parsed = new URL(subject);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function getVapidStatus(): VapidPublicStatus {
  const publicKey = process.env.VAPID_PUBLIC_KEY?.trim() || '';
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim() || '';
  const subject = process.env.VAPID_SUBJECT?.trim() || '';

  if (!publicKey && !privateKey && !subject) {
    return {
      configured: false,
      publicKey: null,
      subjectConfigured: false,
      reason: 'VAPID environment variables are not configured.',
    };
  }

  if (!publicKey || !URL_SAFE_BASE64_RE.test(publicKey)) {
    return {
      configured: false,
      publicKey: null,
      subjectConfigured: isValidVapidSubject(subject),
      reason: 'VAPID_PUBLIC_KEY is missing or not valid URL-safe base64.',
    };
  }

  const pubBytes = Buffer.from(publicKey, 'base64url');
  if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) {
    return {
      configured: false,
      publicKey: null,
      subjectConfigured: isValidVapidSubject(subject),
      reason: 'VAPID_PUBLIC_KEY must be an uncompressed P-256 public key (65 bytes).',
    };
  }

  if (!privateKey || !URL_SAFE_BASE64_RE.test(privateKey)) {
    return {
      configured: false,
      publicKey: null,
      subjectConfigured: isValidVapidSubject(subject),
      reason: 'VAPID_PRIVATE_KEY is missing or not valid URL-safe base64.',
    };
  }

  const privBytes = Buffer.from(privateKey, 'base64url');
  if (privBytes.length !== 32) {
    return {
      configured: false,
      publicKey: null,
      subjectConfigured: isValidVapidSubject(subject),
      reason: 'VAPID_PRIVATE_KEY must be a 32-byte P-256 private key.',
    };
  }

  if (!isValidVapidSubject(subject)) {
    return {
      configured: false,
      publicKey: null,
      subjectConfigured: false,
      reason: 'VAPID_SUBJECT must be a mailto: email address or https: origin URL.',
    };
  }

  // Validate signing details cleanly with web-push without mutating module-level state.
  try {
    getVapidHeaders('https://push.sasyam.invalid', subject, publicKey, privateKey, 'aes128gcm');
  } catch {
    return {
      configured: false,
      publicKey: null,
      subjectConfigured: false,
      reason: 'VAPID key pair failed cryptographic header validation.',
    };
  }

  return {
    configured: true,
    publicKey,
    subjectConfigured: true,
  };
}

export function getValidatedVapidConfig(): ValidatedVapidConfig | null {
  const status = getVapidStatus();
  if (!status.configured || !status.publicKey) {
    return null;
  }
  const privateKey = process.env.VAPID_PRIVATE_KEY?.trim() || '';
  const subject = process.env.VAPID_SUBJECT?.trim() || '';
  if (!privateKey || !subject) return null;
  return {
    configured: true,
    publicKey: status.publicKey,
    privateKey,
    subject,
  };
}

function truncateSafeText(raw: string, maxLen: number): string {
  const normalized = String(raw || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

export function buildSafePushPayload(
  alert: Pick<AlertRecord, 'id' | 'fieldId' | 'alertType' | 'severity' | 'title' | 'message'>,
  fieldName?: string,
  now: Date = new Date(),
  customContent?: { title: string; body: string }
): SafeWebPushPayload {
  const safeField = fieldName ? truncateSafeText(fieldName, 40) : '';
  const baseTitle = truncateSafeText(alert.title || 'Sasyam Field Alert', 80);
  const title = customContent
    ? customContent.title
    : safeField && !baseTitle.toLowerCase().includes(safeField.toLowerCase())
      ? `${safeField}: ${baseTitle}`.slice(0, 100)
      : baseTitle;

  const urlParams = new URLSearchParams({
    view: 'notifications',
    fieldId: alert.fieldId,
    alertId: alert.id,
  });

  const payload: SafeWebPushPayload = {
    alertId: alert.id,
    fieldId: alert.fieldId,
    alertType: alert.alertType,
    severity: alert.severity,
    title,
    message: customContent
      ? customContent.body
      : truncateSafeText(alert.message || 'Check field irrigation status in Sasyam AI.', 160),
    url: `/?${urlParams.toString()}`,
    sentAt: now.toISOString(),
  };
  if (
    customContent &&
    Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_PUSH_TEMPLATE_PAYLOAD_BYTES
  ) {
    throw new NotificationTemplateError(
      'PUSH_PAYLOAD_TOO_LARGE',
      'Rendered Web Push payload exceeds the supported size.'
    );
  }
  return payload;
}

export function computePushRetryAt(attemptNumber: number, now: Date = new Date()): string | null {
  if (attemptNumber >= MAX_PUSH_ATTEMPTS) return null;
  const idx = Math.min(Math.max(attemptNumber - 1, 0), PUSH_RETRY_BACKOFF_MS.length - 1);
  const delayMs = PUSH_RETRY_BACKOFF_MS[idx];
  return new Date(now.getTime() + delayMs).toISOString();
}

export function classifyPushFailure(err: unknown): PushDispatchFailure {
  const e = err as {
    statusCode?: unknown;
    code?: unknown;
    message?: unknown;
    body?: unknown;
  };
  const statusCode =
    typeof e?.statusCode === 'number' && Number.isFinite(e.statusCode) ? e.statusCode : null;
  const rawMessage = truncateSafeText(String(e?.message || e?.body || 'Push delivery failed'), 240);
  const rawCode = typeof e?.code === 'string' && e.code ? e.code.toUpperCase() : '';

  if (statusCode === 404 || statusCode === 410) {
    return {
      statusCode,
      errorCode: `HTTP_${statusCode}_SUBSCRIPTION_EXPIRED`,
      errorMessage: rawMessage || 'Push subscription expired or unsubscribed.',
      retryable: false,
      expiredSubscription: true,
    };
  }

  if (statusCode === 429 || (statusCode !== null && statusCode >= 500 && statusCode <= 599)) {
    return {
      statusCode,
      errorCode: `HTTP_${statusCode}_TRANSIENT`,
      errorMessage: rawMessage || `Push service returned HTTP ${statusCode}`,
      retryable: true,
      expiredSubscription: false,
    };
  }

  if (statusCode !== null && statusCode >= 400 && statusCode < 500) {
    return {
      statusCode,
      errorCode: `HTTP_${statusCode}_PERMANENT`,
      errorMessage: rawMessage || `Push service rejected payload with HTTP ${statusCode}`,
      retryable: false,
      expiredSubscription: false,
    };
  }

  if (rawCode === 'SSRF_BLOCKED' || rawCode.startsWith('INVALID_ENDPOINT') || rawCode === 'UNSAFE_ENDPOINT_PORT' || rawCode === 'MALFORMED_HOSTNAME') {
    return {
      statusCode: null,
      errorCode: rawCode,
      errorMessage: rawMessage || 'Push endpoint blocked by destination security policy.',
      retryable: false,
      expiredSubscription: false,
    };
  }

  // Local encryption, ECDH key format, VAPID header, and payload validation failures are permanent.
  const lowerMsg = rawMessage.toLowerCase();
  if (
    rawCode.startsWith('ERR_CRYPTO') ||
    lowerMsg.includes('p256dh') ||
    lowerMsg.includes('auth secret') ||
    lowerMsg.includes('subscription') ||
    lowerMsg.includes('vapid') ||
    lowerMsg.includes('unsupported content encoding') ||
    lowerMsg.includes('public key') ||
    lowerMsg.includes('private key') ||
    lowerMsg.includes('invalid url')
  ) {
    return {
      statusCode: null,
      errorCode: rawCode || 'LOCAL_PUSH_VALIDATION_ERROR',
      errorMessage: rawMessage,
      retryable: false,
      expiredSubscription: false,
    };
  }

  if (isRetryableNetworkError(err)) {
    return {
      statusCode,
      errorCode: rawCode || 'NETWORK_TRANSIENT',
      errorMessage: rawMessage || 'Transient push network error.',
      retryable: true,
      expiredSubscription: false,
    };
  }

  return {
    statusCode,
    errorCode: rawCode || 'PUSH_PERMANENT_ERROR',
    errorMessage: rawMessage,
    retryable: false,
    expiredSubscription: false,
  };
}

function getPublicTestPushErrorMessage(failure: PushDispatchFailure | null): string {
  if (!failure) return 'Failed to deliver test Web Push.';
  if (failure.expiredSubscription) {
    return 'Browser push subscription has expired and was deactivated. Re-enable push on this browser.';
  }
  if (
    failure.errorCode === 'SSRF_BLOCKED' ||
    failure.errorCode.startsWith('INVALID_ENDPOINT') ||
    failure.errorCode === 'UNSAFE_ENDPOINT_PORT'
  ) {
    return 'Push subscription endpoint failed destination security validation.';
  }
  if (failure.errorCode === 'PUSH_TIMEOUT' || failure.errorCode === 'ETIMEDOUT' || failure.errorCode === 'ESOCKETTIMEDOUT') {
    return 'Browser push service request timed out.';
  }
  if (failure.errorCode === 'LOCAL_PUSH_VALIDATION_ERROR') {
    return 'Stored browser subscription keys are invalid. Re-subscribe this browser.';
  }
  return 'Browser push service rejected or failed to accept the test notification.';
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err: any = new Error(`Push request timed out after ${timeoutMs}ms`);
      err.code = 'PUSH_TIMEOUT';
      reject(err);
    }, timeoutMs);
  });
  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

const defaultWebPushTransport: WebPushTransport = async (subscription, payload, options) => {
  const agent = options.agent;
  try {
    const res = await sendNotification(subscription, payload, {
      ...options,
      timeout: options.timeout ?? PUSH_REQUEST_TIMEOUT_MS,
    });
    return {
      statusCode: res.statusCode,
      headers: res.headers,
      body: res.body,
    };
  } finally {
    if (agent && typeof agent.destroy === 'function') {
      agent.destroy();
    }
  }
};

async function deactivatePushSubscription(subscriptionId: string, nowIso: string): Promise<void> {
  await db.run(
    `UPDATE push_subscriptions
     SET active = ?, last_failure_at = ?, updated_at = ?
     WHERE id = ?`,
    [db.toBool(false), nowIso, nowIso, subscriptionId]
  );
}

async function markPushSubscriptionSuccess(subscriptionId: string, nowIso: string): Promise<void> {
  await db.run(
    `UPDATE push_subscriptions
     SET last_success_at = ?, updated_at = ?
     WHERE id = ?`,
    [nowIso, nowIso, subscriptionId]
  );
}

async function markPushSubscriptionFailure(subscriptionId: string, nowIso: string): Promise<void> {
  await db.run(
    `UPDATE push_subscriptions
     SET last_failure_at = ?, updated_at = ?
     WHERE id = ?`,
    [nowIso, nowIso, subscriptionId]
  );
}

export function mapDeliveryRow(row: any): NotificationDeliveryRecord {
  return {
    id: String(row.id),
    alertId: row.alert_id ? String(row.alert_id) : null,
    fieldId: String(row.field_id),
    recipientPrincipalType: row.recipient_principal_type,
    recipientPrincipalId: String(row.recipient_principal_id),
    recipientFarmerId: row.recipient_farmer_id ? String(row.recipient_farmer_id) : null,
    recipientMembershipId: row.recipient_membership_id ? String(row.recipient_membership_id) : null,
    recipientRole: row.recipient_role,
    channel: row.channel,
    status: row.status,
    idempotencyKey: String(row.idempotency_key),
    attemptCount: Number(row.attempt_count || 0),
    nextRetryAt: row.next_retry_at ? String(row.next_retry_at) : null,
    providerMessageId: row.provider_message_id ? String(row.provider_message_id) : null,
    providerStatus: row.provider_status ? String(row.provider_status) : null,
    lastError: row.last_error ? String(row.last_error) : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
    sentAt: row.sent_at ? String(row.sent_at) : null,
    deliveredAt: row.delivered_at ? String(row.delivered_at) : null,
    failedAt: row.failed_at ? String(row.failed_at) : null,
  };
}

function mapAttemptRow(row: any): NotificationDeliveryAttemptRecord {
  return {
    id: String(row.id),
    deliveryId: String(row.delivery_id),
    attemptNumber: Number(row.attempt_number),
    provider: String(row.provider),
    providerMessageId: row.provider_message_id ? String(row.provider_message_id) : null,
    requestTimestamp: String(row.request_timestamp),
    responseTimestamp: row.response_timestamp ? String(row.response_timestamp) : null,
    responseStatus:
      row.response_status !== null && row.response_status !== undefined
        ? Number(row.response_status)
        : null,
    errorCode: row.error_code ? String(row.error_code) : null,
    errorMessage: row.error_message ? String(row.error_message) : null,
    result: row.result,
    createdAt: String(row.created_at),
  };
}

export async function recordDeliveryAttempt(params: {
  deliveryId: string;
  attemptNumber: number;
  provider?: string;
  providerMessageId?: string | null;
  requestTimestamp: string;
  responseTimestamp?: string | null;
  responseStatus?: number | null;
  errorCode?: string | null;
  errorMessage?: string | null;
  result: NotificationDeliveryAttemptRecord['result'];
  tx?: DatabaseTransaction;
}): Promise<void> {
  const conn = params.tx ?? db;
  let attemptNum = Math.max(1, Math.floor(params.attemptNumber));

  const insertAttempt = async (num: number) => {
    const id = `NDA-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
    await conn.run(
      `INSERT INTO notification_delivery_attempts (
        id, delivery_id, attempt_number, provider, provider_message_id,
        request_timestamp, response_timestamp, response_status,
        error_code, error_message, result, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        params.deliveryId,
        num,
        params.provider || 'web-push',
        params.providerMessageId ?? null,
        params.requestTimestamp,
        params.responseTimestamp ?? null,
        params.responseStatus ?? null,
        params.errorCode ?? null,
        params.errorMessage ?? null,
        params.result,
        params.responseTimestamp || params.requestTimestamp,
      ]
    );
  };

  if (params.tx) {
    // Inside a PostgreSQL transaction, let any constraint failure abort cleanly rather than
    // catching and continuing on an aborted transaction; callers pass sequential attemptNum.
    await insertAttempt(attemptNum);
    return;
  }

  for (let retry = 0; retry < 3; retry += 1) {
    try {
      await insertAttempt(attemptNum);
      return;
    } catch (err) {
      if (isUniqueViolationError(err) && retry < 2) {
        const maxRow = await conn.get<{ max_num: number | null }>(
          'SELECT MAX(attempt_number) AS max_num FROM notification_delivery_attempts WHERE delivery_id = ?',
          [params.deliveryId]
        );
        attemptNum = Math.max(attemptNum, Number(maxRow?.max_num || 0)) + 1;
        continue;
      }
      throw err;
    }
  }
}

/**
 * Enqueue logical Web Push deliveries for all PUSH-eligible recipients of a newly created ACTIVE alert.
 * Reuses `resolveFieldNotificationRecipients({ includeViewers: false })` and `idempotency_key`
 * so repeated calls never duplicate logical deliveries.
 */
export async function enqueueWebPushDeliveriesForAlert(
  alert: Pick<AlertRecord, 'id' | 'fieldId' | 'severity' | 'status'>,
  nowOrOptions: Date | { now?: Date; reactivationEpoch?: number } = new Date()
): Promise<{
  enqueuedIds: string[];
  skippedExistingCount: number;
}> {
  if (alert.status !== 'ACTIVE') {
    return { enqueuedIds: [], skippedExistingCount: 0 };
  }

  const now = nowOrOptions instanceof Date ? nowOrOptions : (nowOrOptions.now ?? new Date());
  const reactivationEpoch =
    nowOrOptions instanceof Date ? 0 : Math.max(0, Math.floor(nowOrOptions.reactivationEpoch || 0));

  const resolved = await resolveFieldNotificationRecipients({
    fieldId: alert.fieldId,
    severity: alert.severity,
    includeViewers: false,
  });

  const nowIso = now.toISOString();
  const enqueuedIds: string[] = [];
  let skippedExistingCount = 0;

  for (const recipient of resolved.recipients) {
    if (!recipient.eligibleChannels.includes('PUSH')) {
      continue;
    }

    const idempotencyKey =
      reactivationEpoch > 0
        ? `push:${alert.id}:r${reactivationEpoch}:${recipient.principalType}:${recipient.principalId}`
        : `push:${alert.id}:${recipient.principalType}:${recipient.principalId}`;
    const deliveryId = `NDL-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;

    try {
      await db.run(
        `INSERT INTO notification_deliveries (
          id, alert_id, field_id,
          recipient_principal_type, recipient_principal_id,
          recipient_farmer_id, recipient_membership_id, recipient_role,
          channel, status, idempotency_key, attempt_count,
          created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'PUSH', 'QUEUED', ?, 0, ?, ?)`,
        [
          deliveryId,
          alert.id,
          alert.fieldId,
          recipient.principalType,
          recipient.principalId,
          recipient.farmerId,
          recipient.membershipId,
          recipient.role,
          idempotencyKey,
          nowIso,
          nowIso,
        ]
      );
      enqueuedIds.push(deliveryId);
    } catch (err) {
      if (isUniqueViolationError(err)) {
        skippedExistingCount += 1;
        continue;
      }
      throw err;
    }
  }

  return { enqueuedIds, skippedExistingCount };
}

/**
 * Cancel pending (`QUEUED` or `RETRY_PENDING`) Web Push deliveries when an alert is
 * acknowledged, resolved, or muted.
 */
export async function cancelPendingDeliveriesForAlert(
  alertId: string,
  reason: string = 'Alert no longer active',
  now: Date = new Date()
): Promise<number> {
  const pendingRows = await db.all<any>(
    `SELECT id, attempt_count
     FROM notification_deliveries
     WHERE alert_id = ? AND channel = 'PUSH' AND status IN ('QUEUED', 'RETRY_PENDING')`,
    [alertId]
  );

  if (pendingRows.length === 0) return 0;

  const nowIso = now.toISOString();
  const safeReason = truncateSafeText(reason, 200);
  let cancelledCount = 0;

  for (const row of pendingRows) {
    const res = await db.run(
      `UPDATE notification_deliveries
       SET status = 'CANCELLED',
           next_retry_at = NULL,
           last_error = ?,
           updated_at = ?
       WHERE id = ? AND status IN ('QUEUED', 'RETRY_PENDING')`,
      [safeReason, nowIso, row.id]
    );

    if ((res.changes || 0) === 1) {
      cancelledCount += 1;
      await recordDeliveryAttempt({
        deliveryId: String(row.id),
        attemptNumber: Number(row.attempt_count || 0) + 1,
        requestTimestamp: nowIso,
        responseTimestamp: nowIso,
        errorCode: 'ALERT_NOT_ACTIVE',
        errorMessage: safeReason,
        result: 'CANCELLED',
      });
    }
  }

  return cancelledCount;
}

async function findActiveSubscriptionsForRecipient(params: {
  principalType: NotificationPrincipalType;
  principalId: string;
  farmerId: string | null;
  membershipId: string | null;
}): Promise<any[]> {
  const activeVal = db.toBool(true);
  if (params.farmerId) {
    return db.all<any>(
      `SELECT * FROM push_subscriptions
       WHERE active = ? AND (farmer_id = ? OR (principal_type = 'FARMER' AND principal_id = ?))
       ORDER BY updated_at DESC`,
      [activeVal, params.farmerId, params.farmerId]
    );
  }
  return db.all<any>(
    `SELECT * FROM push_subscriptions
     WHERE active = ? AND (
       (principal_type = ? AND principal_id = ?)
       OR (? IS NOT NULL AND membership_id = ?)
     )
     ORDER BY updated_at DESC`,
    [
      activeVal,
      params.principalType,
      params.principalId,
      params.membershipId,
      params.membershipId,
    ]
  );
}

async function sendToSubscriptions(params: {
  subscriptions: any[];
  payload: SafeWebPushPayload;
  vapid: ValidatedVapidConfig;
  urgency: Urgency;
  ttlSeconds: number;
  topic?: string;
  nowIso: string;
  transport: WebPushTransport;
  dnsResolver?: PushDnsResolver;
  timeoutMs?: number;
}): Promise<{
  sent: boolean;
  sentCount: number;
  providerMessageId: string | null;
  responseStatus: number | null;
  lastFailure: PushDispatchFailure | null;
  deactivatedSubscriptionIds: string[];
}> {
  const payloadString = JSON.stringify(params.payload);
  const timeoutMs = Math.max(50, Math.min(Number(params.timeoutMs ?? PUSH_REQUEST_TIMEOUT_MS), 30_000));
  const dnsResolver = params.dnsResolver ?? defaultPushDnsResolver;
  let sentCount = 0;
  let firstSuccessStatus: number | null = null;
  let firstProviderMsgId: string | null = null;
  let retryableFailure: PushDispatchFailure | null = null;
  let permanentFailure: PushDispatchFailure | null = null;
  const deactivatedSubscriptionIds: string[] = [];

  for (const sub of params.subscriptions) {
    let pinnedAgent: ReturnType<typeof createPinnedSsrfSafeHttpsAgent> | undefined;
    try {
      const dnsCheck = await validatePushEndpointWithDns(String(sub.endpoint), dnsResolver);
      if (!dnsCheck.valid || !dnsCheck.hostname || !dnsCheck.addresses || dnsCheck.addresses.length === 0) {
        const err: any = new Error(dnsCheck.error || 'Push endpoint failed SSRF destination check.');
        err.code = dnsCheck.errorCode || 'SSRF_BLOCKED';
        throw err;
      }

      pinnedAgent = createPinnedSsrfSafeHttpsAgent(dnsCheck.hostname, dnsCheck.addresses);

      const response = await runWithTimeout(
        params.transport(
          {
            endpoint: dnsCheck.normalizedEndpoint || String(sub.endpoint),
            keys: {
              p256dh: String(sub.p256dh_key),
              auth: String(sub.auth_key),
            },
          },
          payloadString,
          {
            TTL: params.ttlSeconds,
            urgency: params.urgency,
            topic: params.topic,
            timeout: timeoutMs,
            agent: pinnedAgent,
            vapidDetails: {
              subject: params.vapid.subject,
              publicKey: params.vapid.publicKey,
              privateKey: params.vapid.privateKey,
            },
          }
        ),
        timeoutMs + 250
      );

      if (response.statusCode >= 200 && response.statusCode < 300) {
        sentCount += 1;
        if (firstSuccessStatus === null) {
          firstSuccessStatus = response.statusCode;
          const locationHeader = response.headers?.location || response.headers?.Location;
          firstProviderMsgId = Array.isArray(locationHeader)
            ? locationHeader[0] || null
            : locationHeader || null;
        }
        await markPushSubscriptionSuccess(String(sub.id), params.nowIso);
      } else {
        const failure = classifyPushFailure({
          statusCode: response.statusCode,
          message: response.body || `Unexpected HTTP ${response.statusCode}`,
        });
        if (failure.expiredSubscription) {
          await deactivatePushSubscription(String(sub.id), params.nowIso);
          deactivatedSubscriptionIds.push(String(sub.id));
        } else {
          await markPushSubscriptionFailure(String(sub.id), params.nowIso);
        }
        if (failure.retryable && !retryableFailure) retryableFailure = failure;
        if (!failure.retryable && !permanentFailure) permanentFailure = failure;
      }
    } catch (err) {
      const failure = classifyPushFailure(err);
      if (failure.expiredSubscription) {
        await deactivatePushSubscription(String(sub.id), params.nowIso);
        deactivatedSubscriptionIds.push(String(sub.id));
      } else {
        await markPushSubscriptionFailure(String(sub.id), params.nowIso);
      }
      if (failure.retryable && !retryableFailure) retryableFailure = failure;
      if (!failure.retryable && !permanentFailure) permanentFailure = failure;
    } finally {
      if (pinnedAgent && typeof pinnedAgent.destroy === 'function') {
        pinnedAgent.destroy();
      }
    }
  }

  return {
    sent: sentCount > 0,
    sentCount,
    providerMessageId: firstProviderMsgId,
    responseStatus: firstSuccessStatus,
    lastFailure: retryableFailure || permanentFailure,
    deactivatedSubscriptionIds,
  };
}

export async function dispatchClaimedWebPushDelivery(params: {
  candidate: any;
  alertRow: any;
  deliveryId: string;
  nextAttemptNumber: number;
  requestTimestamp: string;
  now: Date;
  nowIso: string;
  vapid: ValidatedVapidConfig;
  transport?: WebPushTransport;
  dnsResolver?: PushDnsResolver;
  timeoutMs?: number;
  customContent?: { title: string; body: string };
}): Promise<{
  outcome: 'SENT' | 'RETRY_PENDING' | 'FAILED';
  deactivatedSubscriptionIds: string[];
}> {
  const {
    candidate,
    alertRow,
    deliveryId,
    nextAttemptNumber,
    requestTimestamp,
    now,
    nowIso,
    vapid,
  } = params;
  const transport = params.transport ?? defaultWebPushTransport;

  // Look up active subscriptions bound to this recipient.
  const activeSubs = await findActiveSubscriptionsForRecipient({
    principalType: candidate.recipient_principal_type,
    principalId: String(candidate.recipient_principal_id),
    farmerId: candidate.recipient_farmer_id ? String(candidate.recipient_farmer_id) : null,
    membershipId: candidate.recipient_membership_id ? String(candidate.recipient_membership_id) : null,
  });

  if (activeSubs.length === 0) {
    const errMsg = 'No active Web Push subscriptions available for recipient.';
    await db.run(
      `UPDATE notification_deliveries
       SET status = 'FAILED',
           attempt_count = ?,
           next_retry_at = NULL,
           provider_status = 'NO_ACTIVE_SUBSCRIPTION',
           last_error = ?,
           failed_at = ?,
           updated_at = ?
       WHERE id = ?`,
      [nextAttemptNumber, errMsg, nowIso, nowIso, deliveryId]
    );
    await recordDeliveryAttempt({
      deliveryId,
      attemptNumber: nextAttemptNumber,
      requestTimestamp,
      responseTimestamp: nowIso,
      errorCode: 'NO_ACTIVE_SUBSCRIPTION',
      errorMessage: errMsg,
      result: 'PERMANENT_FAILURE',
    });
    return { outcome: 'FAILED', deactivatedSubscriptionIds: [] };
  }

  // Send minimal non-sensitive alert payload to all active subscriptions of this recipient.
  const severity = alertRow.severity as AlertSeverity;
  const payload = buildSafePushPayload(
    {
      id: String(alertRow.id),
      fieldId: String(alertRow.field_id),
      alertType: String(alertRow.alert_type),
      severity,
      title: String(alertRow.title),
      message: String(alertRow.message),
    },
    alertRow.field_name ? String(alertRow.field_name) : undefined,
    now,
    params.customContent
  );

  const urgency: Urgency =
    severity === 'CRITICAL' ? 'high' : severity === 'WARNING' ? 'normal' : 'low';
  const ttlSeconds = severity === 'CRITICAL' ? 3600 : severity === 'WARNING' ? 7200 : 14400;
  const topic = String(alertRow.id).replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || undefined;

  const sendRes = await sendToSubscriptions({
    subscriptions: activeSubs,
    payload,
    vapid,
    urgency,
    ttlSeconds,
    topic,
    nowIso,
    transport,
    dnsResolver: params.dnsResolver,
    timeoutMs: params.timeoutMs,
  });

  if (sendRes.sent) {
    await db.run(
      `UPDATE notification_deliveries
       SET status = 'SENT',
           attempt_count = ?,
           next_retry_at = NULL,
           provider_message_id = ?,
           provider_status = ?,
           last_error = NULL,
           sent_at = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        nextAttemptNumber,
        sendRes.providerMessageId,
        `HTTP_${sendRes.responseStatus ?? 201}`,
        nowIso,
        nowIso,
        deliveryId,
      ]
    );
    await recordDeliveryAttempt({
      deliveryId,
      attemptNumber: nextAttemptNumber,
      requestTimestamp,
      responseTimestamp: nowIso,
      responseStatus: sendRes.responseStatus ?? 201,
      providerMessageId: sendRes.providerMessageId,
      result: 'SENT',
    });
    return {
      outcome: 'SENT',
      deactivatedSubscriptionIds: sendRes.deactivatedSubscriptionIds,
    };
  }

  const failure = sendRes.lastFailure || {
    statusCode: null,
    errorCode: 'PUSH_FAILED',
    errorMessage: 'Push dispatch failed without provider response.',
    retryable: false,
    expiredSubscription: false,
  };
  const nextRetryAt = failure.retryable ? computePushRetryAt(nextAttemptNumber, now) : null;

  if (failure.retryable && nextRetryAt) {
    await db.run(
      `UPDATE notification_deliveries
       SET status = 'RETRY_PENDING',
           attempt_count = ?,
           next_retry_at = ?,
           provider_status = ?,
           last_error = ?,
           updated_at = ?
       WHERE id = ?`,
      [
        nextAttemptNumber,
        nextRetryAt,
        failure.errorCode,
        failure.errorMessage,
        nowIso,
        deliveryId,
      ]
    );
    await recordDeliveryAttempt({
      deliveryId,
      attemptNumber: nextAttemptNumber,
      requestTimestamp,
      responseTimestamp: nowIso,
      responseStatus: failure.statusCode,
      errorCode: failure.errorCode,
      errorMessage: failure.errorMessage,
      result: 'RETRYABLE_FAILURE',
    });
    return {
      outcome: 'RETRY_PENDING',
      deactivatedSubscriptionIds: sendRes.deactivatedSubscriptionIds,
    };
  }

  await db.run(
    `UPDATE notification_deliveries
     SET status = 'FAILED',
         attempt_count = ?,
         next_retry_at = NULL,
         provider_status = ?,
         last_error = ?,
         failed_at = ?,
         updated_at = ?
     WHERE id = ?`,
    [
      nextAttemptNumber,
      failure.errorCode,
      failure.errorMessage,
      nowIso,
      nowIso,
      deliveryId,
    ]
  );
  await recordDeliveryAttempt({
    deliveryId,
    attemptNumber: nextAttemptNumber,
    requestTimestamp,
    responseTimestamp: nowIso,
    responseStatus: failure.statusCode,
    errorCode: failure.errorCode,
    errorMessage: failure.errorMessage,
    result: 'PERMANENT_FAILURE',
  });
  return {
    outcome: 'FAILED',
    deactivatedSubscriptionIds: sendRes.deactivatedSubscriptionIds,
  };
}

export interface ProcessDeliveriesSummary {
  vapidConfigured: boolean;
  claimedCount: number;
  recoveredCount: number;
  sentCount: number;
  retryScheduledCount: number;
  failedCount: number;
  cancelledCount: number;
  deactivatedSubscriptionIds: string[];
  deliveries: NotificationDeliveryRecord[];
}

/**
 * Worker processor for `QUEUED`, due `RETRY_PENDING`, and stale `PROCESSING` Web Push deliveries.
 * Uses atomic conditional status updates so concurrent workers cannot double-claim or double-send
 * the same logical delivery, and recovers crashed `PROCESSING` leases without resetting attempt counts.
 */
export async function processQueuedWebPushDeliveries(options: {
  alertId?: string;
  limit?: number;
  now?: Date;
  transport?: WebPushTransport;
  dnsResolver?: PushDnsResolver;
  processingLeaseMs?: number;
  timeoutMs?: number;
} = {}): Promise<ProcessDeliveriesSummary> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const leaseMs = getProcessingLeaseMs(options.processingLeaseMs);
  const staleCutoffIso = new Date(now.getTime() - leaseMs).toISOString();
  const staleConditionSql = db.isPostgres()
    ? 'updated_at <= ?'
    : 'datetime(updated_at) <= datetime(?)';
  const limit = Math.min(Math.max(Number(options.limit || 25), 1), 100);
  const transport = options.transport ?? defaultWebPushTransport;

  const vapid = getValidatedVapidConfig();
  if (!vapid) {
    return {
      vapidConfigured: false,
      claimedCount: 0,
      recoveredCount: 0,
      sentCount: 0,
      retryScheduledCount: 0,
      failedCount: 0,
      cancelledCount: 0,
      deactivatedSubscriptionIds: [],
      deliveries: [],
    };
  }

  const candidateParams: any[] = [nowIso, nowIso, staleCutoffIso];
  let alertClause = '';
  if (options.alertId) {
    alertClause = 'AND alert_id = ?';
    candidateParams.push(options.alertId);
  }
  candidateParams.push(limit);

  const candidates = await db.all<any>(
    `SELECT *
     FROM notification_deliveries
     WHERE channel = 'PUSH'
       AND (
         (status = 'QUEUED' AND (next_retry_at IS NULL OR next_retry_at <= ?))
         OR (status = 'RETRY_PENDING' AND (next_retry_at IS NULL OR next_retry_at <= ?))
         OR (status = 'PROCESSING' AND ${staleConditionSql})
       )
       ${alertClause}
     ORDER BY created_at ASC
     LIMIT ?`,
    candidateParams
  );

  const summary: ProcessDeliveriesSummary = {
    vapidConfigured: true,
    claimedCount: 0,
    recoveredCount: 0,
    sentCount: 0,
    retryScheduledCount: 0,
    failedCount: 0,
    cancelledCount: 0,
    deactivatedSubscriptionIds: [],
    deliveries: [],
  };

  for (const candidate of candidates) {
    const isStaleRecovery = candidate.status === 'PROCESSING';
    const claimRes = isStaleRecovery
      ? await db.run(
          `UPDATE notification_deliveries
           SET status = 'PROCESSING', updated_at = ?
           WHERE id = ? AND status = 'PROCESSING' AND ${staleConditionSql}`,
          [nowIso, candidate.id, staleCutoffIso]
        )
      : await db.run(
          `UPDATE notification_deliveries
           SET status = 'PROCESSING', updated_at = ?
           WHERE id = ? AND status IN ('QUEUED', 'RETRY_PENDING') AND (next_retry_at IS NULL OR next_retry_at <= ?)`,
          [nowIso, candidate.id, nowIso]
        );
    if ((claimRes.changes || 0) !== 1) {
      continue;
    }
    summary.claimedCount += 1;
    if (isStaleRecovery) {
      summary.recoveredCount += 1;
    }

    const deliveryId = String(candidate.id);
    const maxAttemptRow = await db.get<{ max_num: number | null }>(
      'SELECT MAX(attempt_number) AS max_num FROM notification_delivery_attempts WHERE delivery_id = ?',
      [deliveryId]
    );
    const priorAttempts = Math.max(
      Number(candidate.attempt_count || 0),
      Number(maxAttemptRow?.max_num || 0)
    );
    const nextAttemptNumber = priorAttempts + 1;
    const requestTimestamp = nowIso;

    // 1. Verify parent alert is still ACTIVE (never dispatch after ack/mute/resolve).
    const alertRow = candidate.alert_id
      ? await db.get<any>(
          `SELECT a.*, f.name AS field_name
           FROM alerts a
           LEFT JOIN fields f ON f.id = a.field_id
           WHERE a.id = ?`,
          [candidate.alert_id]
        )
      : null;

    if (!alertRow || alertRow.status !== 'ACTIVE') {
      const cancelReason = !alertRow
        ? 'Alert no longer exists.'
        : `Alert status is ${alertRow.status}; pending push cancelled.`;
      await db.run(
        `UPDATE notification_deliveries
         SET status = 'CANCELLED', next_retry_at = NULL, last_error = ?, updated_at = ?
         WHERE id = ?`,
        [cancelReason, nowIso, deliveryId]
      );
      await recordDeliveryAttempt({
        deliveryId,
        attemptNumber: nextAttemptNumber,
        requestTimestamp,
        responseTimestamp: nowIso,
        errorCode: 'ALERT_NOT_ACTIVE',
        errorMessage: cancelReason,
        result: 'CANCELLED',
      });
      summary.cancelledCount += 1;
      const refreshed = await db.get<any>('SELECT * FROM notification_deliveries WHERE id = ?', [deliveryId]);
      if (refreshed) summary.deliveries.push(mapDeliveryRow(refreshed));
      continue;
    }

    // 2. Re-verify recipient eligibility right before dispatch (catches role demotion, opt-out, membership removal).
    const resolved = await resolveFieldNotificationRecipients({
      fieldId: String(alertRow.field_id),
      severity: alertRow.severity as AlertSeverity,
      includeViewers: false,
    });
    const currentRecipient = resolved.recipients.find(
      (r) =>
        r.principalType === candidate.recipient_principal_type &&
        r.principalId === candidate.recipient_principal_id
    );

    if (!currentRecipient || !currentRecipient.eligibleChannels.includes('PUSH')) {
      const cancelReason = 'Recipient is no longer eligible for Web Push on this field.';
      await db.run(
        `UPDATE notification_deliveries
         SET status = 'CANCELLED', next_retry_at = NULL, last_error = ?, updated_at = ?
         WHERE id = ?`,
        [cancelReason, nowIso, deliveryId]
      );
      await recordDeliveryAttempt({
        deliveryId,
        attemptNumber: nextAttemptNumber,
        requestTimestamp,
        responseTimestamp: nowIso,
        errorCode: 'RECIPIENT_INELIGIBLE',
        errorMessage: cancelReason,
        result: 'CANCELLED',
      });
      summary.cancelledCount += 1;
      const refreshed = await db.get<any>('SELECT * FROM notification_deliveries WHERE id = ?', [deliveryId]);
      if (refreshed) summary.deliveries.push(mapDeliveryRow(refreshed));
      continue;
    }

    // 2b. Enforce MAX_PUSH_ATTEMPTS on recovered stale leases without resetting attempt counts.
    if (isStaleRecovery && priorAttempts >= MAX_PUSH_ATTEMPTS) {
      const exhaustMsg = 'Recovered expired PROCESSING lease after reaching maximum retry attempts.';
      await db.run(
        `UPDATE notification_deliveries
         SET status = 'FAILED',
             attempt_count = ?,
             next_retry_at = NULL,
             provider_status = 'MAX_ATTEMPTS_EXHAUSTED_ON_RECOVERY',
             last_error = ?,
             failed_at = ?,
             updated_at = ?
         WHERE id = ?`,
        [priorAttempts, exhaustMsg, nowIso, nowIso, deliveryId]
      );
      await recordDeliveryAttempt({
        deliveryId,
        attemptNumber: nextAttemptNumber,
        requestTimestamp,
        responseTimestamp: nowIso,
        errorCode: 'MAX_ATTEMPTS_EXHAUSTED_ON_RECOVERY',
        errorMessage: exhaustMsg,
        result: 'PERMANENT_FAILURE',
      });
      summary.failedCount += 1;
      const refreshed = await db.get<any>('SELECT * FROM notification_deliveries WHERE id = ?', [deliveryId]);
      if (refreshed) summary.deliveries.push(mapDeliveryRow(refreshed));
      continue;
    }

    const pushRes = await dispatchClaimedWebPushDelivery({
      candidate,
      alertRow,
      deliveryId,
      nextAttemptNumber,
      requestTimestamp,
      now,
      nowIso,
      vapid,
      transport,
      dnsResolver: options.dnsResolver,
      timeoutMs: options.timeoutMs,
    });
    if (pushRes.deactivatedSubscriptionIds.length > 0) {
      summary.deactivatedSubscriptionIds.push(...pushRes.deactivatedSubscriptionIds);
    }
    if (pushRes.outcome === 'SENT') summary.sentCount += 1;
    else if (pushRes.outcome === 'RETRY_PENDING') summary.retryScheduledCount += 1;
    else summary.failedCount += 1;

    const refreshed = await db.get<any>('SELECT * FROM notification_deliveries WHERE id = ?', [deliveryId]);
    if (refreshed) summary.deliveries.push(mapDeliveryRow(refreshed));
  }

  return summary;
}

/**
 * Fail-safe database-only enqueue called when an alert is `CREATED` or `REACTIVATED` after mute expiry.
 * Never performs outbound network requests inside telemetry ingestion or alert evaluation, and never
 * throws to callers. Actual HTTP push delivery runs in `processQueuedWebPushDeliveries()`.
 */
export async function enqueueWebPushForAlertSafely(
  alert: Pick<AlertRecord, 'id' | 'fieldId' | 'severity' | 'status'>,
  options: { now?: Date; reactivationEpoch?: number } = {}
): Promise<void> {
  try {
    await enqueueWebPushDeliveriesForAlert(alert, {
      now: options.now,
      reactivationEpoch: options.reactivationEpoch,
    });
  } catch (err) {
    console.warn('[WebPush] Fail-safe alert enqueue failed:', err);
  }
}

/**
 * Backward-compatible alias retained for callers expecting `triggerImmediateWebPushForAlert`.
 * Enqueues durable `QUEUED` records without blocking telemetry ingestion on network I/O.
 */
export async function triggerImmediateWebPushForAlert(
  alert: Pick<AlertRecord, 'id' | 'fieldId' | 'severity' | 'status'>,
  options: { now?: Date; reactivationEpoch?: number } = {}
): Promise<void> {
  await enqueueWebPushForAlertSafely(alert, options);
}

/**
 * Sends a test push strictly to the authenticated farmer's own active browser push subscription(s).
 * Never exposes raw upstream provider response bodies or internal network details to HTTP callers.
 */
export async function sendTestPushToFarmer(
  farmerId: string,
  options: {
    now?: Date;
    transport?: WebPushTransport;
    dnsResolver?: PushDnsResolver;
    timeoutMs?: number;
  } = {}
): Promise<{
  ok: boolean;
  statusCode: number;
  error?: string;
  attemptedCount: number;
  sentCount: number;
  deactivatedCount: number;
}> {
  const vapid = getValidatedVapidConfig();
  if (!vapid) {
    return {
      ok: false,
      statusCode: 503,
      error: 'Web Push is not configured on this server (missing or invalid VAPID keys).',
      attemptedCount: 0,
      sentCount: 0,
      deactivatedCount: 0,
    };
  }

  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const activeSubs = await db.all<any>(
    `SELECT * FROM push_subscriptions
     WHERE active = ? AND (farmer_id = ? OR (principal_type = 'FARMER' AND principal_id = ?))
     ORDER BY updated_at DESC`,
    [db.toBool(true), farmerId, farmerId]
  );

  if (activeSubs.length === 0) {
    return {
      ok: false,
      statusCode: 400,
      error: 'No active browser push subscription found for your account.',
      attemptedCount: 0,
      sentCount: 0,
      deactivatedCount: 0,
    };
  }

  const payload: SafeWebPushPayload = {
    alertId: `TEST-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
    fieldId: 'ALL',
    alertType: 'TEST_NOTIFICATION',
    severity: 'INFO',
    title: 'Sasyam AI Test Alert',
    message: 'Browser Web Push notifications are active for your Sasyam account.',
    url: '/?view=settings',
    sentAt: nowIso,
  };

  const sendRes = await sendToSubscriptions({
    subscriptions: activeSubs,
    payload,
    vapid,
    urgency: 'normal',
    ttlSeconds: 300,
    nowIso,
    transport: options.transport ?? defaultWebPushTransport,
    dnsResolver: options.dnsResolver,
    timeoutMs: options.timeoutMs,
  });

  if (!sendRes.sent) {
    return {
      ok: false,
      statusCode: 502,
      error: getPublicTestPushErrorMessage(sendRes.lastFailure),
      attemptedCount: activeSubs.length,
      sentCount: 0,
      deactivatedCount: sendRes.deactivatedSubscriptionIds.length,
    };
  }

  return {
    ok: true,
    statusCode: 200,
    attemptedCount: activeSubs.length,
    sentCount: sendRes.sentCount,
    deactivatedCount: sendRes.deactivatedSubscriptionIds.length,
  };
}

export async function listDeliveryAttempts(deliveryId: string): Promise<NotificationDeliveryAttemptRecord[]> {
  const rows = await db.all<any>(
    `SELECT * FROM notification_delivery_attempts
     WHERE delivery_id = ?
     ORDER BY attempt_number ASC`,
    [deliveryId]
  );
  return rows.map(mapAttemptRow);
}
