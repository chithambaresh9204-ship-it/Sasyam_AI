import crypto from 'crypto';
import { db } from '@/lib/db';
import type {
  AlertRecord,
  AlertSeverity,
  NotificationChannel,
  NotificationDeliveryRecord,
  NotificationTemplateLanguage,
} from '@/lib/db/types';
import { resolveFieldNotificationRecipients } from '@/lib/notifications/recipient-resolver';
import { type PushDnsResolver } from '@/lib/notifications/push-endpoint-security';
import {
  computePushRetryAt,
  buildSafePushPayload,
  dispatchClaimedWebPushDelivery,
  getProcessingLeaseMs,
  getValidatedVapidConfig,
  mapDeliveryRow,
  MAX_PUSH_ATTEMPTS,
  recordDeliveryAttempt,
  type WebPushTransport,
} from '@/lib/notifications/web-push-service';
import { evaluateQuietHoursSchedule } from '@/lib/notifications/quiet-hours';
import { suppressDestination } from '@/lib/notifications/suppressions';
import {
  buildSafeSmsAlertBody,
  getTwilioConfigStatus,
  sendTwilioSms,
  type TwilioHttpTransport,
} from '@/lib/notifications/twilio-sms-service';
import {
  getTextBeeBatchStatus,
  getTextBeeConfigStatus,
  mapTextBeeStatusToDeliveryStatus,
  sendTextBeeSms,
  type TextBeeHttpTransport,
} from '@/lib/notifications/textbee-sms-service';
import {
  buildSafeAlertEmail,
  getSendGridConfigStatus,
  sendSendGridEmail,
  type SendGridHttpTransport,
} from '@/lib/notifications/sendgrid-email-service';
import { resolveNotificationTemplate } from '@/lib/notifications/template-resolver';
import {
  NotificationTemplateError,
  renderNotificationTemplate,
  type RenderedNotificationContent,
} from '@/lib/notifications/template-renderer';

export const MAX_DELIVERY_ATTEMPTS = MAX_PUSH_ATTEMPTS;

function isUniqueViolationError(err: unknown): boolean {
  const e = err as { code?: string; message?: string };
  if (!e) return false;
  if (
    e.code === '23505' ||
    e.code === 'SQLITE_CONSTRAINT' ||
    e.code === 'SQLITE_CONSTRAINT_UNIQUE'
  ) {
    return true;
  }
  const msg = String(e.message || '').toLowerCase();
  return msg.includes('unique constraint') || msg.includes('duplicate key');
}

function truncateSafeError(raw: string, maxLen: number): string {
  const clean = String(raw || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Enqueues independent `PUSH`, `SMS`, and `EMAIL` notification deliveries for an `ACTIVE` alert.
 * Respects per-recipient consent, opt-outs, severity thresholds, destination suppressions,
 * idempotency keys (per channel and mute reactivation epoch), and quiet-hours deferral (`next_retry_at`).
 */
export async function enqueueAlertDeliveries(
  alert: Pick<AlertRecord, 'id' | 'fieldId' | 'severity' | 'status'>,
  options: {
    now?: Date;
    reactivationEpoch?: number;
    channels?: NotificationChannel[];
  } = {}
): Promise<{
  enqueuedIds: string[];
  skippedExistingCount: number;
  deferredQuietHoursCount: number;
}> {
  if (alert.status !== 'ACTIVE') {
    return { enqueuedIds: [], skippedExistingCount: 0, deferredQuietHoursCount: 0 };
  }

  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const reactivationEpoch = Math.max(0, Math.floor(options.reactivationEpoch || 0));
  const allowedChannelSet = options.channels ? new Set(options.channels) : null;

  const resolved = await resolveFieldNotificationRecipients({
    fieldId: alert.fieldId,
    severity: alert.severity,
    includeViewers: false,
  });

  const enqueuedIds: string[] = [];
  let skippedExistingCount = 0;
  let deferredQuietHoursCount = 0;

  for (const recipient of resolved.recipients) {
    const quietEval = evaluateQuietHoursSchedule({
      now,
      quietHoursEnabled: recipient.quietHoursEnabled,
      quietHoursStart: recipient.quietHoursStart,
      quietHoursEnd: recipient.quietHoursEnd,
      timezone: recipient.timezone,
    });

    for (const channel of recipient.eligibleChannels) {
      if (allowedChannelSet && !allowedChannelSet.has(channel)) {
        continue;
      }

      const channelPrefix = channel.toLowerCase();
      const idempotencyKey =
        reactivationEpoch > 0
          ? `${channelPrefix}:${alert.id}:r${reactivationEpoch}:${recipient.principalType}:${recipient.principalId}`
          : `${channelPrefix}:${alert.id}:${recipient.principalType}:${recipient.principalId}`;
      const deliveryId = `NDL-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;

      const deferredUntilIso = quietEval.inQuietHours ? quietEval.resumeAtIso : null;
      const deferredNote = deferredUntilIso
        ? `Deferred during quiet hours (${recipient.timezone}).`
        : null;

      try {
        await db.run(
          `INSERT INTO notification_deliveries (
            id, alert_id, field_id,
            recipient_principal_type, recipient_principal_id,
            recipient_farmer_id, recipient_membership_id, recipient_role,
            channel, status, idempotency_key, attempt_count, next_retry_at,
            last_error, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'QUEUED', ?, 0, ?, ?, ?, ?)`,
          [
            deliveryId,
            alert.id,
            alert.fieldId,
            recipient.principalType,
            recipient.principalId,
            recipient.farmerId,
            recipient.membershipId,
            recipient.role,
            channel,
            idempotencyKey,
            deferredUntilIso,
            deferredNote,
            nowIso,
            nowIso,
          ]
        );
        enqueuedIds.push(deliveryId);
        if (deferredUntilIso) {
          deferredQuietHoursCount += 1;
        }
      } catch (err) {
        if (isUniqueViolationError(err)) {
          skippedExistingCount += 1;
          continue;
        }
        throw err;
      }
    }
  }

  return { enqueuedIds, skippedExistingCount, deferredQuietHoursCount };
}

export async function enqueueAlertDeliveriesSafely(
  alert: Pick<AlertRecord, 'id' | 'fieldId' | 'severity' | 'status'>,
  options: { now?: Date; reactivationEpoch?: number } = {}
): Promise<void> {
  try {
    await enqueueAlertDeliveries(alert, options);
  } catch (err) {
    console.warn('[DeliveryWorker] Fail-safe alert enqueue failed:', err);
  }
}

/**
 * Cancels all pending `QUEUED` (including quiet-hours deferred) and `RETRY_PENDING`
 * deliveries across `PUSH`, `SMS`, and `EMAIL` without touching terminal states or `SUBMISSION_UNKNOWN`.
 */
export async function cancelPendingDeliveriesForAlert(
  alertId: string,
  reason: string = 'Alert no longer active',
  now: Date = new Date()
): Promise<number> {
  const pendingRows = await db.all<any>(
    `SELECT id, attempt_count
     FROM notification_deliveries
     WHERE alert_id = ? AND status IN ('QUEUED', 'RETRY_PENDING')`,
    [alertId]
  );

  if (pendingRows.length === 0) return 0;

  const nowIso = now.toISOString();
  const safeReason = truncateSafeError(reason, 200);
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
      const maxAttemptRow = await db.get<{ max_num: number | null }>(
        'SELECT MAX(attempt_number) AS max_num FROM notification_delivery_attempts WHERE delivery_id = ?',
        [row.id]
      );
      const nextAttempt =
        Math.max(Number(row.attempt_count || 0), Number(maxAttemptRow?.max_num || 0)) + 1;
      await recordDeliveryAttempt({
        deliveryId: String(row.id),
        attemptNumber: nextAttempt,
        provider: 'worker',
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

export interface UnifiedProcessDeliveriesSummary {
  channelsConfigured: {
    push: boolean;
    sms: boolean;
    email: boolean;
  };
  claimedCount: number;
  recoveredCount: number;
  deferredQuietHoursCount: number;
  sentCount: number;
  retryScheduledCount: number;
  submissionUnknownCount: number;
  failedCount: number;
  cancelledCount: number;
  deactivatedSubscriptionIds: string[];
  deliveries: NotificationDeliveryRecord[];
}

/**
 * Unified server-side delivery worker for `PUSH`, `SMS`, and `EMAIL`.
 * - Enforces quiet-hours scheduling, alert active status, consent, and suppression checks before dispatch.
 * - Routes strictly by `candidate.channel` so SMS/Email never cross into Web Push and vice versa.
 * - Uses atomic conditional CAS claims & 5-minute stale `PROCESSING` recovery.
 * - Never auto-retries `SUBMISSION_UNKNOWN`.
 */
export async function processQueuedDeliveries(options: {
  alertId?: string;
  channel?: NotificationChannel;
  limit?: number;
  now?: Date;
  processingLeaseMs?: number;
  timeoutMs?: number;
  pushTransport?: WebPushTransport;
  pushDnsResolver?: PushDnsResolver;
  twilioTransport?: TwilioHttpTransport;
  textBeeTransport?: TextBeeHttpTransport;
  sendGridTransport?: SendGridHttpTransport;
} = {}): Promise<UnifiedProcessDeliveriesSummary> {
  const now = options.now ?? new Date();
  const nowIso = now.toISOString();
  const leaseMs = getProcessingLeaseMs(options.processingLeaseMs);
  const staleCutoffIso = new Date(now.getTime() - leaseMs).toISOString();
  const staleConditionSql = db.isPostgres()
    ? 'updated_at <= ?'
    : 'datetime(updated_at) <= datetime(?)';
  const limit = Math.min(Math.max(Number(options.limit || 25), 1), 100);

  const vapid = getValidatedVapidConfig();
  const textBeeStatus = getTextBeeConfigStatus();
  const twilioStatus = getTwilioConfigStatus();
  const sendGridStatus = getSendGridConfigStatus();

  const summary: UnifiedProcessDeliveriesSummary = {
    channelsConfigured: {
      push: Boolean(vapid),
      sms: textBeeStatus.configured || twilioStatus.configured,
      email: sendGridStatus.configured,
    },
    claimedCount: 0,
    recoveredCount: 0,
    deferredQuietHoursCount: 0,
    sentCount: 0,
    retryScheduledCount: 0,
    submissionUnknownCount: 0,
    failedCount: 0,
    cancelledCount: 0,
    deactivatedSubscriptionIds: [],
    deliveries: [],
  };

  const whereClauses: string[] = [
    `(
      (status = 'QUEUED' AND (next_retry_at IS NULL OR next_retry_at <= ?))
      OR (status = 'RETRY_PENDING' AND (next_retry_at IS NULL OR next_retry_at <= ?))
      OR (status = 'PROCESSING' AND ${staleConditionSql})
    )`,
  ];
  const candidateParams: any[] = [nowIso, nowIso, staleCutoffIso];

  if (options.channel) {
    whereClauses.push('channel = ?');
    candidateParams.push(options.channel);
  }
  // Preserve Web Push queue if VAPID is unconfigured (never touch QUEUED PUSH items until configured).
  if (!vapid && options.channel !== 'SMS' && options.channel !== 'EMAIL') {
    whereClauses.push("channel <> 'PUSH'");
  }
  if (options.alertId) {
    whereClauses.push('alert_id = ?');
    candidateParams.push(options.alertId);
  }
  candidateParams.push(limit);

  const candidates = await db.all<any>(
    `SELECT *
     FROM notification_deliveries
     WHERE ${whereClauses.join(' AND ')}
     ORDER BY created_at ASC
     LIMIT ?`,
    candidateParams
  );

  for (const candidate of candidates) {
    const channel = String(candidate.channel) as NotificationChannel;
    if (channel === 'PUSH' && !vapid) {
      continue;
    }

    const isStaleRecovery = candidate.status === 'PROCESSING';
    let claimRes: { changes: number };
    if (isStaleRecovery) {
      claimRes = await db.run(
        `UPDATE notification_deliveries
         SET status = 'PROCESSING', updated_at = ?
         WHERE id = ? AND status = 'PROCESSING' AND ${staleConditionSql}`,
        [nowIso, candidate.id, staleCutoffIso]
      );
    } else if (candidate.status === 'QUEUED') {
      claimRes = await db.run(
        `UPDATE notification_deliveries
         SET status = 'PROCESSING', updated_at = ?
         WHERE id = ? AND status = 'QUEUED' AND (next_retry_at IS NULL OR next_retry_at <= ?)`,
        [nowIso, candidate.id, nowIso]
      );
    } else {
      claimRes = await db.run(
        `UPDATE notification_deliveries
         SET status = 'PROCESSING', updated_at = ?
         WHERE id = ? AND status = 'RETRY_PENDING' AND (next_retry_at IS NULL OR next_retry_at <= ?)`,
        [nowIso, candidate.id, nowIso]
      );
    }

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

    // 1. Verify parent alert is still ACTIVE.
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
        : `Alert status is ${alertRow.status}; pending delivery cancelled.`;
      await db.run(
        `UPDATE notification_deliveries
         SET status = 'CANCELLED', next_retry_at = NULL, last_error = ?, updated_at = ?
         WHERE id = ?`,
        [cancelReason, nowIso, deliveryId]
      );
      await recordDeliveryAttempt({
        deliveryId,
        attemptNumber: nextAttemptNumber,
        provider: channel.toLowerCase(),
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

    // 2. Re-verify recipient RBAC, consent, opt-out, contact validation, and destination suppression.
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

    if (!currentRecipient || !currentRecipient.eligibleChannels.includes(channel)) {
      const decisionReason =
        currentRecipient?.channelDecisions.find((d) => d.channel === channel)?.reason ||
        `Recipient is no longer eligible for ${channel} on this field.`;
      await db.run(
        `UPDATE notification_deliveries
         SET status = 'CANCELLED', next_retry_at = NULL, last_error = ?, updated_at = ?
         WHERE id = ?`,
        [truncateSafeError(decisionReason, 220), nowIso, deliveryId]
      );
      await recordDeliveryAttempt({
        deliveryId,
        attemptNumber: nextAttemptNumber,
        provider: channel.toLowerCase(),
        requestTimestamp,
        responseTimestamp: nowIso,
        errorCode: 'RECIPIENT_INELIGIBLE',
        errorMessage: truncateSafeError(decisionReason, 220),
        result: 'CANCELLED',
      });
      summary.cancelledCount += 1;
      const refreshed = await db.get<any>('SELECT * FROM notification_deliveries WHERE id = ?', [deliveryId]);
      if (refreshed) summary.deliveries.push(mapDeliveryRow(refreshed));
      continue;
    }

    // 2b. Check quiet hours at dispatch time (keeps QUEUED without incrementing attempt_count).
    const quietEval = evaluateQuietHoursSchedule({
      now,
      quietHoursEnabled: currentRecipient.quietHoursEnabled,
      quietHoursStart: currentRecipient.quietHoursStart,
      quietHoursEnd: currentRecipient.quietHoursEnd,
      timezone: currentRecipient.timezone,
    });
    if (quietEval.inQuietHours && quietEval.resumeAtIso) {
      await db.run(
        `UPDATE notification_deliveries
         SET status = 'QUEUED',
             next_retry_at = ?,
             last_error = ?,
             updated_at = ?
         WHERE id = ?`,
        [
          quietEval.resumeAtIso,
          `Deferred during quiet hours (${currentRecipient.timezone}).`,
          nowIso,
          deliveryId,
        ]
      );
      summary.deferredQuietHoursCount += 1;
      const refreshed = await db.get<any>('SELECT * FROM notification_deliveries WHERE id = ?', [deliveryId]);
      if (refreshed) summary.deliveries.push(mapDeliveryRow(refreshed));
      continue;
    }

    // 2c. Enforce retry limit on recovered stale PROCESSING leases without resetting attempt count.
    if (isStaleRecovery && priorAttempts >= MAX_DELIVERY_ATTEMPTS) {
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
        provider: channel.toLowerCase(),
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

    let renderedContent: RenderedNotificationContent | undefined;
    let resolvedEmailLanguage: NotificationTemplateLanguage = currentRecipient.preferredLanguage;
    let customSmsBody: string | undefined;
    try {
      const templateResolution = await resolveNotificationTemplate({
        alert: alertRow,
        channel,
        language: currentRecipient.preferredLanguage,
        now,
      });
      resolvedEmailLanguage = templateResolution.resolvedLanguage;
      if (templateResolution.template) {
        renderedContent = renderNotificationTemplate(
          templateResolution.template,
          templateResolution.variables
        );

        if (channel === 'SMS') {
          customSmsBody = buildSafeSmsAlertBody(
            {
              alertType: String(alertRow.alert_type),
              severity: alertRow.severity as AlertSeverity,
              title: String(alertRow.title),
              message: String(alertRow.message),
            },
            alertRow.field_name ? String(alertRow.field_name) : undefined,
            renderedContent.body
          );
        } else if (channel === 'PUSH') {
          buildSafePushPayload(
            {
              id: String(alertRow.id),
              fieldId: String(alertRow.field_id),
              alertType: String(alertRow.alert_type),
              severity: alertRow.severity as AlertSeverity,
              title: String(alertRow.title),
              message: String(alertRow.message),
            },
            alertRow.field_name ? String(alertRow.field_name) : undefined,
            now,
            { title: renderedContent.title || '', body: renderedContent.body }
          );
        }
      }
    } catch (error) {
      if (!(error instanceof NotificationTemplateError)) throw error;

      const safeFailure = 'Notification template rendering failed.';
      await db.run(
        `UPDATE notification_deliveries
         SET status = 'FAILED',
             attempt_count = ?,
             next_retry_at = NULL,
             provider_status = 'TEMPLATE_RENDER_FAILED',
             last_error = ?,
             failed_at = ?,
             updated_at = ?
         WHERE id = ?`,
        [nextAttemptNumber, safeFailure, nowIso, nowIso, deliveryId]
      );
      await recordDeliveryAttempt({
        deliveryId,
        attemptNumber: nextAttemptNumber,
        provider: 'worker',
        requestTimestamp,
        responseTimestamp: nowIso,
        errorCode: 'TEMPLATE_RENDER_FAILED',
        errorMessage: safeFailure,
        result: 'PERMANENT_FAILURE',
      });
      summary.failedCount += 1;
      const refreshed = await db.get<any>('SELECT * FROM notification_deliveries WHERE id = ?', [deliveryId]);
      if (refreshed) summary.deliveries.push(mapDeliveryRow(refreshed));
      continue;
    }

    // 3. Strictly route dispatch by `channel`.
    if (channel === 'PUSH') {
      const pushRes = await dispatchClaimedWebPushDelivery({
        candidate,
        alertRow,
        deliveryId,
        nextAttemptNumber,
        requestTimestamp,
        now,
        nowIso,
        vapid: vapid!,
        transport: options.pushTransport,
        dnsResolver: options.pushDnsResolver,
        timeoutMs: options.timeoutMs,
        customContent:
          renderedContent?.title && renderedContent.body
            ? { title: renderedContent.title, body: renderedContent.body }
            : undefined,
      });
      if (pushRes.deactivatedSubscriptionIds.length > 0) {
        summary.deactivatedSubscriptionIds.push(...pushRes.deactivatedSubscriptionIds);
      }
      if (pushRes.outcome === 'SENT') summary.sentCount += 1;
      else if (pushRes.outcome === 'RETRY_PENDING') summary.retryScheduledCount += 1;
      else summary.failedCount += 1;
    } else if (channel === 'SMS') {
      const smsBody =
        customSmsBody ||
        buildSafeSmsAlertBody(
          {
            alertType: String(alertRow.alert_type),
            severity: alertRow.severity as AlertSeverity,
            title: String(alertRow.title),
            message: String(alertRow.message),
          },
          alertRow.field_name ? String(alertRow.field_name) : undefined
        );

      const useTextBee =
        Boolean(options.textBeeTransport) ||
        (textBeeStatus.configured && !options.twilioTransport);
      const activeSmsProvider = useTextBee ? 'textbee' : 'twilio';

      // Pre-retry check: if a prior attempt already stored a TextBee smsBatchId,
      // check its status before submitting again to prevent duplicate SMS.
      let alreadyAcceptedBatch = false;
      if (useTextBee && candidate.provider_message_id) {
        const existingBatch = await getTextBeeBatchStatus({
          smsBatchId: String(candidate.provider_message_id),
          timeoutMs: options.timeoutMs,
          transport: options.textBeeTransport,
        });
        if (existingBatch.ok && existingBatch.status) {
          const mapped = mapTextBeeStatusToDeliveryStatus(existingBatch.status);
          if (mapped === 'SENT' || mapped === 'DELIVERED') {
            await db.run(
              `UPDATE notification_deliveries
               SET status = ?,
                   next_retry_at = NULL,
                   provider_status = ?,
                   delivered_at = COALESCE(delivered_at, ?),
                   updated_at = ?
               WHERE id = ?`,
              [
                mapped,
                existingBatch.status,
                mapped === 'DELIVERED' ? nowIso : null,
                nowIso,
                deliveryId,
              ]
            );
            summary.sentCount += 1;
            alreadyAcceptedBatch = true;
          }
        }
      }

      if (alreadyAcceptedBatch) {
        const refreshed = await db.get<any>('SELECT * FROM notification_deliveries WHERE id = ?', [deliveryId]);
        if (refreshed) summary.deliveries.push(mapDeliveryRow(refreshed));
        continue;
      }

      const smsRes = useTextBee
        ? await sendTextBeeSms({
            toPhone: currentRecipient.phone || '',
            body: smsBody,
            deliveryId,
            idempotencyKey: candidate.idempotency_key || deliveryId,
            timeoutMs: options.timeoutMs,
            transport: options.textBeeTransport,
          })
        : await sendTwilioSms({
            toPhone: currentRecipient.phone || '',
            body: smsBody,
            deliveryId,
            timeoutMs: options.timeoutMs,
            transport: options.twilioTransport,
          });

      if (smsRes.outcome === 'SENT') {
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
            smsRes.providerMessageId,
            smsRes.providerStatus || 'queued',
            nowIso,
            nowIso,
            deliveryId,
          ]
        );
        await recordDeliveryAttempt({
          deliveryId,
          attemptNumber: nextAttemptNumber,
          provider: activeSmsProvider,
          providerMessageId: smsRes.providerMessageId,
          requestTimestamp,
          responseTimestamp: nowIso,
          responseStatus: smsRes.responseStatus,
          result: 'SENT',
        });
        summary.sentCount += 1;
      } else if (smsRes.outcome === 'SUBMISSION_UNKNOWN') {
        await db.run(
          `UPDATE notification_deliveries
           SET status = 'SUBMISSION_UNKNOWN',
               attempt_count = ?,
               next_retry_at = NULL,
               provider_status = ?,
               last_error = ?,
               updated_at = ?
           WHERE id = ?`,
          [
            nextAttemptNumber,
            smsRes.providerStatus || 'SUBMISSION_UNKNOWN',
            smsRes.errorMessage,
            nowIso,
            deliveryId,
          ]
        );
        await recordDeliveryAttempt({
          deliveryId,
          attemptNumber: nextAttemptNumber,
          provider: activeSmsProvider,
          requestTimestamp,
          responseTimestamp: nowIso,
          responseStatus: smsRes.responseStatus,
          errorCode: smsRes.errorCode,
          errorMessage: smsRes.errorMessage,
          result: 'SUBMISSION_UNKNOWN',
        });
        summary.submissionUnknownCount += 1;
      } else if (smsRes.outcome === 'RETRYABLE_FAILURE') {
        const nextRetryAt = computePushRetryAt(nextAttemptNumber, now);
        if (nextRetryAt) {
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
              smsRes.errorCode,
              smsRes.errorMessage,
              nowIso,
              deliveryId,
            ]
          );
          await recordDeliveryAttempt({
            deliveryId,
            attemptNumber: nextAttemptNumber,
            provider: 'twilio',
            requestTimestamp,
            responseTimestamp: nowIso,
            responseStatus: smsRes.responseStatus,
            errorCode: smsRes.errorCode,
            errorMessage: smsRes.errorMessage,
            result: 'RETRYABLE_FAILURE',
          });
          summary.retryScheduledCount += 1;
        } else {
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
              smsRes.errorCode,
              smsRes.errorMessage,
              nowIso,
              nowIso,
              deliveryId,
            ]
          );
          await recordDeliveryAttempt({
            deliveryId,
            attemptNumber: nextAttemptNumber,
            provider: 'twilio',
            requestTimestamp,
            responseTimestamp: nowIso,
            responseStatus: smsRes.responseStatus,
            errorCode: smsRes.errorCode,
            errorMessage: smsRes.errorMessage,
            result: 'PERMANENT_FAILURE',
          });
          summary.failedCount += 1;
        }
      } else {
        if (smsRes.unsubscribedDestination && currentRecipient.phone) {
          await suppressDestination({
            channel: 'SMS',
            destination: currentRecipient.phone,
            reason: 'TWILIO_21610',
            sourceProvider: 'twilio',
            sourceEvent: deliveryId,
            now,
          });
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
            smsRes.errorCode,
            smsRes.errorMessage,
            nowIso,
            nowIso,
            deliveryId,
          ]
        );
        await recordDeliveryAttempt({
          deliveryId,
          attemptNumber: nextAttemptNumber,
          provider: 'twilio',
          requestTimestamp,
          responseTimestamp: nowIso,
          responseStatus: smsRes.responseStatus,
          errorCode: smsRes.errorCode,
          errorMessage: smsRes.errorMessage,
          result: 'PERMANENT_FAILURE',
        });
        summary.failedCount += 1;
      }
    } else if (channel === 'EMAIL') {
      const emailContent = buildSafeAlertEmail({
        alert: {
          id: String(alertRow.id),
          fieldId: String(alertRow.field_id),
          alertType: String(alertRow.alert_type),
          severity: alertRow.severity as AlertSeverity,
          title: String(alertRow.title),
          message: String(alertRow.message),
        },
        fieldName: alertRow.field_name ? String(alertRow.field_name) : undefined,
        principalType: currentRecipient.principalType,
        principalId: currentRecipient.principalId,
        language: resolvedEmailLanguage === 'ta' ? 'ta' : 'en',
        template:
          renderedContent?.subject && renderedContent.body
            ? { subject: renderedContent.subject, body: renderedContent.body }
            : undefined,
      });

      const emailRes = await sendSendGridEmail({
        toEmail: currentRecipient.email || '',
        subject: emailContent.subject,
        textBody: emailContent.textBody,
        htmlBody: emailContent.htmlBody,
        deliveryId,
        alertId: String(alertRow.id),
        timeoutMs: options.timeoutMs,
        transport: options.sendGridTransport,
      });

      if (emailRes.outcome === 'SENT') {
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
            emailRes.providerMessageId,
            emailRes.providerStatus || 'accepted',
            nowIso,
            nowIso,
            deliveryId,
          ]
        );
        await recordDeliveryAttempt({
          deliveryId,
          attemptNumber: nextAttemptNumber,
          provider: 'sendgrid',
          providerMessageId: emailRes.providerMessageId,
          requestTimestamp,
          responseTimestamp: nowIso,
          responseStatus: emailRes.responseStatus,
          result: 'SENT',
        });
        summary.sentCount += 1;
      } else if (emailRes.outcome === 'SUBMISSION_UNKNOWN') {
        await db.run(
          `UPDATE notification_deliveries
           SET status = 'SUBMISSION_UNKNOWN',
               attempt_count = ?,
               next_retry_at = NULL,
               provider_status = ?,
               last_error = ?,
               updated_at = ?
           WHERE id = ?`,
          [
            nextAttemptNumber,
            emailRes.providerStatus || 'SUBMISSION_UNKNOWN',
            emailRes.errorMessage,
            nowIso,
            deliveryId,
          ]
        );
        await recordDeliveryAttempt({
          deliveryId,
          attemptNumber: nextAttemptNumber,
          provider: 'sendgrid',
          requestTimestamp,
          responseTimestamp: nowIso,
          responseStatus: emailRes.responseStatus,
          errorCode: emailRes.errorCode,
          errorMessage: emailRes.errorMessage,
          result: 'SUBMISSION_UNKNOWN',
        });
        summary.submissionUnknownCount += 1;
      } else if (emailRes.outcome === 'RETRYABLE_FAILURE') {
        const nextRetryAt = computePushRetryAt(nextAttemptNumber, now);
        if (nextRetryAt) {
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
              emailRes.errorCode,
              emailRes.errorMessage,
              nowIso,
              deliveryId,
            ]
          );
          await recordDeliveryAttempt({
            deliveryId,
            attemptNumber: nextAttemptNumber,
            provider: 'sendgrid',
            requestTimestamp,
            responseTimestamp: nowIso,
            responseStatus: emailRes.responseStatus,
            errorCode: emailRes.errorCode,
            errorMessage: emailRes.errorMessage,
            result: 'RETRYABLE_FAILURE',
          });
          summary.retryScheduledCount += 1;
        } else {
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
              emailRes.errorCode,
              emailRes.errorMessage,
              nowIso,
              nowIso,
              deliveryId,
            ]
          );
          await recordDeliveryAttempt({
            deliveryId,
            attemptNumber: nextAttemptNumber,
            provider: 'sendgrid',
            requestTimestamp,
            responseTimestamp: nowIso,
            responseStatus: emailRes.responseStatus,
            errorCode: emailRes.errorCode,
            errorMessage: emailRes.errorMessage,
            result: 'PERMANENT_FAILURE',
          });
          summary.failedCount += 1;
        }
      } else {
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
            emailRes.errorCode,
            emailRes.errorMessage,
            nowIso,
            nowIso,
            deliveryId,
          ]
        );
        await recordDeliveryAttempt({
          deliveryId,
          attemptNumber: nextAttemptNumber,
          provider: 'sendgrid',
          requestTimestamp,
          responseTimestamp: nowIso,
          responseStatus: emailRes.responseStatus,
          errorCode: emailRes.errorCode,
          errorMessage: emailRes.errorMessage,
          result: 'PERMANENT_FAILURE',
        });
        summary.failedCount += 1;
      }
    }

    const refreshed = await db.get<any>('SELECT * FROM notification_deliveries WHERE id = ?', [deliveryId]);
    if (refreshed) summary.deliveries.push(mapDeliveryRow(refreshed));
  }

  return summary;
}

const TEXTBEE_TERMINAL_STATUSES = new Set(['DELIVERED', 'FAILED', 'CANCELLED']);
const TEXTBEE_STATUS_RANK: Record<string, number> = {
  QUEUED: 1,
  RETRY_PENDING: 1,
  PROCESSING: 2,
  SUBMISSION_UNKNOWN: 2,
  SENT: 3,
  DELIVERED: 4,
  FAILED: 4,
  CANCELLED: 4,
};

let textBeeReconcileInFlight = false;

/**
 * Queries TextBee batch status for an existing SMS delivery and updates `notification_deliveries`.
 * Never resubmits an SMS and never overwrites terminal DELIVERED/FAILED/CANCELLED deliveries.
 */
export async function reconcileTextBeeDeliveryStatus(params: {
  deliveryId: string;
  timeoutMs?: number;
  transport?: TextBeeHttpTransport;
}): Promise<{
  updated: boolean;
  status: string | null;
  providerStatus: string | null;
  rateLimited?: boolean;
  error?: string;
}> {
  const row = await db.get<any>(
    `SELECT id, channel, status, provider_status, provider_message_id
     FROM notification_deliveries
     WHERE id = ?
       AND NOT EXISTS (
         SELECT 1 FROM notification_delivery_attempts a
         WHERE a.delivery_id = notification_deliveries.id
           AND a.provider = 'twilio'
       )`,
    [params.deliveryId]
  );
  if (!row || row.channel !== 'SMS' || !row.provider_message_id) {
    return {
      updated: false,
      status: row?.status || null,
      providerStatus: null,
      error: 'TextBee SMS delivery with smsBatchId not found.',
    };
  }

  const currentStatus = String(row.status || '').toUpperCase();
  if (TEXTBEE_TERMINAL_STATUSES.has(currentStatus)) {
    return {
      updated: false,
      status: currentStatus,
      providerStatus: row.provider_status || null,
    };
  }

  const batchRes = await getTextBeeBatchStatus({
    smsBatchId: String(row.provider_message_id),
    timeoutMs: params.timeoutMs ?? 5000,
    transport: params.transport,
  });
  if (!batchRes.ok || !batchRes.status) {
    return {
      updated: false,
      status: currentStatus,
      providerStatus: row.provider_status || null,
      rateLimited: batchRes.rateLimited,
      error: batchRes.error || 'Could not retrieve TextBee batch status.',
    };
  }

  const mappedStatus = batchRes.mappedStatus ?? mapTextBeeStatusToDeliveryStatus(batchRes.status);
  const currentRank = TEXTBEE_STATUS_RANK[currentStatus] ?? 0;
  const targetRank = TEXTBEE_STATUS_RANK[mappedStatus] ?? 0;

  // Never downgrade SENT to QUEUED/PROCESSING/SUBMISSION_UNKNOWN
  if (targetRank < currentRank) {
    return {
      updated: false,
      status: currentStatus,
      providerStatus: row.provider_status || null,
    };
  }

  const providerStatusText = String(batchRes.status).slice(0, 64);
  if (mappedStatus === currentStatus && providerStatusText === String(row.provider_status || '')) {
    return {
      updated: false,
      status: currentStatus,
      providerStatus: providerStatusText,
    };
  }

  const nowIso = new Date().toISOString();
  const msg0 = batchRes.messages?.[0];
  const deliveredAtVal = msg0?.deliveredAt || nowIso;
  const failedAtVal = msg0?.failedAt || nowIso;
  const sentAtVal = msg0?.sentAt || (mappedStatus === 'SENT' ? nowIso : null);
  const failErr =
    mappedStatus === 'FAILED'
      ? msg0?.errorMessage || msg0?.errorCode || `TextBee status: ${batchRes.status}`
      : null;

  await db.run(
    `UPDATE notification_deliveries
     SET status = ?,
         provider_status = ?,
         sent_at = COALESCE(sent_at, ?),
         delivered_at = CASE WHEN ? = 'DELIVERED' THEN COALESCE(delivered_at, ?) ELSE delivered_at END,
         failed_at = CASE WHEN ? = 'FAILED' THEN COALESCE(failed_at, ?) ELSE failed_at END,
         last_error = CASE WHEN ? = 'FAILED' THEN ? ELSE NULL END,
         updated_at = ?
     WHERE id = ?
       AND status NOT IN ('DELIVERED', 'FAILED', 'CANCELLED')`,
    [
      mappedStatus,
      providerStatusText,
      sentAtVal,
      mappedStatus,
      deliveredAtVal,
      mappedStatus,
      failedAtVal,
      mappedStatus,
      failErr,
      nowIso,
      params.deliveryId,
    ]
  );

  return {
    updated: true,
    status: mappedStatus,
    providerStatus: providerStatusText,
  };
}

/**
 * Polling fallback for missed TextBee webhook events and pending TextBee SMS deliveries.
 * Processes at most 10 non-terminal TextBee records per cycle with concurrency protection.
 */
export async function reconcilePendingTextBeeDeliveries(params: {
  limit?: number;
  timeoutMs?: number;
  transport?: TextBeeHttpTransport;
} = {}): Promise<{
  skipped: boolean;
  reason?: string;
  checkedCount: number;
  updatedCount: number;
  rateLimited: boolean;
  errors: string[];
}> {
  if (textBeeReconcileInFlight) {
    return {
      skipped: true,
      reason: 'ALREADY_RUNNING',
      checkedCount: 0,
      updatedCount: 0,
      rateLimited: false,
      errors: [],
    };
  }

  textBeeReconcileInFlight = true;
  try {
    const safeLimit = Math.max(1, Math.min(10, Math.floor(params.limit ?? 10)));
    const timeoutMs = params.timeoutMs ?? 5000;

    const rows = await db.all<{ id: string }>(
      `SELECT id
       FROM notification_deliveries
       WHERE channel = 'SMS'
         AND provider_message_id IS NOT NULL
         AND status IN ('QUEUED', 'PROCESSING', 'SENT', 'RETRY_PENDING', 'SUBMISSION_UNKNOWN')
         AND NOT EXISTS (
           SELECT 1 FROM notification_delivery_attempts a
           WHERE a.delivery_id = notification_deliveries.id
             AND a.provider = 'twilio'
         )
       ORDER BY updated_at ASC
       LIMIT ?`,
      [safeLimit]
    );

    let checkedCount = 0;
    let updatedCount = 0;
    let rateLimited = false;
    const errors: string[] = [];

    for (const row of rows) {
      checkedCount += 1;
      const res = await reconcileTextBeeDeliveryStatus({
        deliveryId: row.id,
        timeoutMs,
        transport: params.transport,
      });
      if (res.updated) {
        updatedCount += 1;
      }
      if (res.rateLimited) {
        rateLimited = true;
        if (res.error) errors.push(res.error);
        break;
      }
      if (res.error) {
        errors.push(res.error);
      }
    }

    return {
      skipped: false,
      checkedCount,
      updatedCount,
      rateLimited,
      errors,
    };
  } finally {
    textBeeReconcileInFlight = false;
  }
}
