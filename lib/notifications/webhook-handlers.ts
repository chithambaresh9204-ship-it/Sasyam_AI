import crypto from 'crypto';
import { db, type DatabaseTransaction } from '@/lib/db';
import {
  liftDestinationSuppression,
  recordWebhookEventIdempotently,
  suppressDestination,
  updateWebhookEventAppliedStatus,
} from '@/lib/notifications/suppressions';
import { recordDeliveryAttempt } from '@/lib/notifications/web-push-service';
import {
  getCanonicalTwilioWebhookUrl,
  verifyTwilioStatusCorrelationToken,
  verifyTwilioWebhookSignature,
} from '@/lib/notifications/twilio-sms-service';
import {
  normalizeSendGridMessageId,
  verifySendGridWebhookSignature,
  verifySignedUnsubscribeToken,
} from '@/lib/notifications/sendgrid-email-service';
import { normalizeEmail, normalizeIndianPhone } from '@/lib/notifications/validation';

const TWILIO_STOP_KEYWORDS = new Set(['STOP', 'STOPALL', 'UNSUBSCRIBE', 'CANCEL', 'END', 'QUIT']);
const TWILIO_START_KEYWORDS = new Set(['START', 'UNSTOP', 'YES']);
const TERMINAL_STATUSES = new Set(['DELIVERED', 'FAILED', 'CANCELLED']);

async function getNextAttemptNumber(
  deliveryId: string,
  currentCount: number,
  conn: DatabaseTransaction | typeof db = db
): Promise<number> {
  const maxRow = await conn.get<{ max_num: number | null }>(
    'SELECT MAX(attempt_number) AS max_num FROM notification_delivery_attempts WHERE delivery_id = ?',
    [deliveryId]
  );
  return Math.max(Number(currentCount || 0), Number(maxRow?.max_num || 0)) + 1;
}

async function resolveDeliverySmsPhone(
  delivery: any,
  conn: DatabaseTransaction | typeof db = db
): Promise<string | null> {
  if (delivery.recipient_farmer_id) {
    const farmer = await conn.get<{ phone: string }>('SELECT phone FROM farmers WHERE id = ?', [
      delivery.recipient_farmer_id,
    ]);
    if (farmer?.phone) return farmer.phone;
  }
  if (delivery.recipient_membership_id) {
    const mem = await conn.get<{ member_phone: string }>(
      'SELECT member_phone FROM field_memberships WHERE id = ?',
      [delivery.recipient_membership_id]
    );
    if (mem?.member_phone) return mem.member_phone;
  }
  return null;
}

async function upsertAccountEmailOptOut(
  farmerId: string,
  nowIso: string,
  conn: DatabaseTransaction | typeof db
): Promise<void> {
  const scopeKey = `farmer:${farmerId}:account`;
  const newPrefId = `npref-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
  await conn.run(
    `INSERT INTO notification_channel_preferences (
      id, farmer_id, field_id, principal_type, principal_id, scope_key,
      push_enabled, sms_enabled, email_enabled, minimum_severity, daily_summary_enabled,
      quiet_hours_enabled, timezone, email_opted_out_at, created_at, updated_at
    ) VALUES (?, ?, NULL, 'FARMER', ?, ?, ?, ?, ?, 'WARNING', ?, ?, 'Asia/Kolkata', ?, ?, ?)
    ON CONFLICT (scope_key) DO UPDATE SET
      email_enabled = EXCLUDED.email_enabled,
      email_opted_out_at = EXCLUDED.email_opted_out_at,
      updated_at = EXCLUDED.updated_at`,
    [
      newPrefId,
      farmerId,
      farmerId,
      scopeKey,
      db.toBool(false),
      db.toBool(false),
      db.toBool(false),
      db.toBool(false),
      db.toBool(false),
      nowIso,
      nowIso,
      nowIso,
    ]
  );
}

export async function handleTwilioWebhookRequest(params: {
  formParams: Record<string, string>;
  rawQuery?: string;
  queryParams?: Record<string, string>;
  providedSignature: string | null;
  now?: Date;
}): Promise<{
  statusCode: number;
  body: Record<string, unknown>;
}> {
  const authToken = process.env.TWILIO_AUTH_TOKEN?.trim() || '';
  const canonicalBaseUrl = getCanonicalTwilioWebhookUrl();

  if (!authToken || !canonicalBaseUrl) {
    return {
      statusCode: 503,
      body: {
        success: false,
        error: 'Twilio webhook verification is not configured (TWILIO_AUTH_TOKEN / PUBLIC_APP_URL missing).',
      },
    };
  }

  const rawQuery = params.rawQuery && params.rawQuery.startsWith('?') ? params.rawQuery : '';
  const verificationUrl = `${canonicalBaseUrl}${rawQuery}`;

  const validSig = verifyTwilioWebhookSignature({
    canonicalUrl: verificationUrl,
    formParams: params.formParams,
    providedSignature: params.providedSignature,
    authToken,
  });
  if (!validSig) {
    return {
      statusCode: 401,
      body: { success: false, error: 'Unauthorized: Invalid Twilio webhook signature.' },
    };
  }

  const now = params.now ?? new Date();
  const nowIso = now.toISOString();
  const fp = params.formParams;
  const qp = params.queryParams || (rawQuery ? Object.fromEntries(new URLSearchParams(rawQuery)) : {});

  const messageSid = (fp.MessageSid || fp.SmsSid || '').trim();
  const rawStatus = (fp.MessageStatus || fp.SmsStatus || '').trim().toLowerCase();
  const rawBody = (fp.Body || '').trim();
  const rawFrom = (fp.From || '').trim();
  const rawTo = (fp.To || '').trim();
  const errorCode = (fp.ErrorCode || '').trim();

  // 1. Handle Inbound SMS STOP / START keyword webhooks
  if (rawBody && rawFrom && (!rawStatus || rawStatus === 'received')) {
    const firstWord = rawBody.split(/\s+/)[0].toUpperCase().replace(/[^A-Z]/g, '');
    const eventKey = messageSid
      ? `inbound:${messageSid}:${firstWord || 'MSG'}`
      : `inbound:${crypto.createHash('sha256').update(`${rawFrom}:${rawBody}:${nowIso.slice(0, 16)}`).digest('hex').slice(0, 24)}`;

    return db.transaction(async (tx) => {
      const dedup = await recordWebhookEventIdempotently({
        provider: 'twilio',
        eventKey,
        eventType: `INBOUND_${firstWord || 'MESSAGE'}`,
        providerMessageId: messageSid || null,
        now,
        tx,
      });
      if (!dedup.inserted) {
        return { statusCode: 200, body: { success: true, deduplicated: true } };
      }

      const normalizedFrom = normalizeIndianPhone(rawFrom);
      if (normalizedFrom && TWILIO_STOP_KEYWORDS.has(firstWord)) {
        await suppressDestination({
          channel: 'SMS',
          destination: normalizedFrom,
          reason: 'TWILIO_STOP',
          sourceProvider: 'twilio',
          sourceEvent: messageSid || firstWord,
          now,
          tx,
        });
        if (dedup.id) {
          await updateWebhookEventAppliedStatus(dedup.id, null, 'SUPPRESSED_STOP', tx);
        }
        return { statusCode: 200, body: { success: true, action: 'SUPPRESSED_STOP' } };
      }

      if (normalizedFrom && TWILIO_START_KEYWORDS.has(firstWord)) {
        // Lifts only destination suppression; never clears an independent account-level opt-out.
        await liftDestinationSuppression({
          channel: 'SMS',
          destination: normalizedFrom,
          now,
          tx,
        });
        if (dedup.id) {
          await updateWebhookEventAppliedStatus(dedup.id, null, 'SUPPRESSION_LIFTED_START', tx);
        }
        return {
          statusCode: 200,
          body: { success: true, action: 'SUPPRESSION_LIFTED_START' },
        };
      }

      if (dedup.id) {
        await updateWebhookEventAppliedStatus(dedup.id, null, 'IGNORED_INBOUND', tx);
      }
      return { statusCode: 200, body: { success: true, action: 'IGNORED' } };
    });
  }

  // 2. Handle Outbound StatusCallback webhooks
  if (!messageSid || !rawStatus) {
    return {
      statusCode: 400,
      body: { success: false, error: 'Missing Twilio MessageSid or MessageStatus.' },
    };
  }

  const eventKey = `status:${messageSid}:${rawStatus}:${errorCode}`;
  return db.transaction(async (tx) => {
    const dedup = await recordWebhookEventIdempotently({
      provider: 'twilio',
      eventKey,
      eventType: rawStatus,
      providerMessageId: messageSid,
      now,
      tx,
    });
    if (!dedup.inserted) {
      return { statusCode: 200, body: { success: true, deduplicated: true } };
    }

    let delivery = await tx.get<any>(
      `SELECT * FROM notification_deliveries
       WHERE channel = 'SMS' AND provider_message_id = ?
       LIMIT 1`,
      [messageSid]
    );

    const corrDeliveryId = typeof qp.sasyam_cid === 'string' ? qp.sasyam_cid.trim() : '';
    const corrSig = typeof qp.sasyam_sig === 'string' ? qp.sasyam_sig.trim() : '';

    // Prevent mismatched correlation IDs from updating an unrelated delivery sharing a SID
    if (delivery && corrDeliveryId && String(delivery.id) !== corrDeliveryId) {
      delivery = null;
    } else if (!delivery) {
      // Correlate timed-out SUBMISSION_UNKNOWN SMS deliveries only when Twilio's signature covers a
      // valid HMAC-authenticated delivery correlation token, the delivery has NULL provider_message_id,
      // the callback recipient `To` matches the stored phone, and the MessageSid is unbound.
      const normalizedCallbackTo = normalizeIndianPhone(rawTo);
      if (corrDeliveryId && corrSig && normalizedCallbackTo) {
        const candidate = await tx.get<any>(
          `SELECT * FROM notification_deliveries
           WHERE id = ? AND channel = 'SMS' AND status = 'SUBMISSION_UNKNOWN' AND provider_message_id IS NULL
           LIMIT 1`,
          [corrDeliveryId]
        );
        if (candidate) {
          const existingSidOwner = await tx.get<{ id: string }>(
            `SELECT id FROM notification_deliveries
             WHERE channel = 'SMS' AND provider_message_id = ?
             LIMIT 1`,
            [messageSid]
          );
          const storedPhone = normalizeIndianPhone(await resolveDeliverySmsPhone(candidate, tx));
          const tokenValid =
            !existingSidOwner &&
            storedPhone &&
            storedPhone === normalizedCallbackTo &&
            verifyTwilioStatusCorrelationToken({
              deliveryId: corrDeliveryId,
              toPhone: storedPhone,
              providedMac: corrSig,
            });
          if (tokenValid) {
            delivery = candidate;
          }
        }
      }
    }

    if (!delivery) {
      if (dedup.id) {
        await updateWebhookEventAppliedStatus(dedup.id, null, 'UNMATCHED_SID', tx);
      }
      return { statusCode: 200, body: { success: true, matched: false } };
    }

    const currentStatus = String(delivery.status);
    let appliedStatus = 'NOOP_TERMINAL';

    if (rawStatus === 'delivered') {
      if (!TERMINAL_STATUSES.has(currentStatus)) {
        const updateRes = await tx.run(
          `UPDATE notification_deliveries
           SET status = 'DELIVERED',
               provider_message_id = COALESCE(provider_message_id, ?),
               provider_status = 'delivered',
               delivered_at = ?,
               last_error = NULL,
               updated_at = ?
           WHERE id = ?
             AND status NOT IN ('DELIVERED', 'FAILED', 'CANCELLED')
             AND (
               provider_message_id = ?
               OR (
                 provider_message_id IS NULL
                 AND NOT EXISTS (
                   SELECT 1 FROM notification_deliveries AS other
                   WHERE other.channel = 'SMS' AND other.provider_message_id = ? AND other.id <> ?
                 )
               )
             )`,
          [messageSid, nowIso, nowIso, delivery.id, messageSid, messageSid, delivery.id]
        );
        if ((updateRes.changes || 0) === 1) {
          const nextAtt = await getNextAttemptNumber(
            String(delivery.id),
            Number(delivery.attempt_count || 0),
            tx
          );
          await recordDeliveryAttempt({
            deliveryId: String(delivery.id),
            attemptNumber: nextAtt,
            provider: 'twilio-webhook',
            providerMessageId: messageSid,
            requestTimestamp: nowIso,
            responseTimestamp: nowIso,
            responseStatus: 200,
            result: 'DELIVERED',
            tx,
          });
          appliedStatus = 'DELIVERED';
        }
      }
    } else if (rawStatus === 'undelivered' || rawStatus === 'failed' || rawStatus === 'canceled') {
      if (!TERMINAL_STATUSES.has(currentStatus)) {
        const provCode = errorCode ? `TWILIO_${errorCode}` : rawStatus.toUpperCase();
        const errSummary = errorCode
          ? `Twilio delivery reported ${rawStatus} (code ${errorCode}).`
          : `Twilio delivery reported ${rawStatus}.`;
        const updateRes = await tx.run(
          `UPDATE notification_deliveries
           SET status = 'FAILED',
               provider_message_id = COALESCE(provider_message_id, ?),
               provider_status = ?,
               failed_at = ?,
               last_error = ?,
               updated_at = ?
           WHERE id = ?
             AND status NOT IN ('DELIVERED', 'FAILED', 'CANCELLED')
             AND (
               provider_message_id = ?
               OR (
                 provider_message_id IS NULL
                 AND NOT EXISTS (
                   SELECT 1 FROM notification_deliveries AS other
                   WHERE other.channel = 'SMS' AND other.provider_message_id = ? AND other.id <> ?
                 )
               )
             )`,
          [messageSid, provCode, nowIso, errSummary, nowIso, delivery.id, messageSid, messageSid, delivery.id]
        );
        if ((updateRes.changes || 0) === 1) {
          const nextAtt = await getNextAttemptNumber(
            String(delivery.id),
            Number(delivery.attempt_count || 0),
            tx
          );
          await recordDeliveryAttempt({
            deliveryId: String(delivery.id),
            attemptNumber: nextAtt,
            provider: 'twilio-webhook',
            providerMessageId: messageSid,
            requestTimestamp: nowIso,
            responseTimestamp: nowIso,
            errorCode: provCode,
            errorMessage: errSummary,
            result: 'PERMANENT_FAILURE',
            tx,
          });
          if (errorCode === '21610') {
            const phone = await resolveDeliverySmsPhone(delivery, tx);
            if (phone) {
              await suppressDestination({
                channel: 'SMS',
                destination: phone,
                reason: 'TWILIO_21610',
                sourceProvider: 'twilio',
                sourceEvent: messageSid,
                now,
                tx,
              });
            }
          }
          appliedStatus = 'FAILED';
        }
      }
    } else if (rawStatus === 'queued' || rawStatus === 'accepted' || rawStatus === 'sending' || rawStatus === 'sent') {
      if (!TERMINAL_STATUSES.has(currentStatus)) {
        if (currentStatus === 'SUBMISSION_UNKNOWN') {
          const updateRes = await tx.run(
            `UPDATE notification_deliveries
             SET status = 'SENT',
                 provider_message_id = COALESCE(provider_message_id, ?),
                 provider_status = ?,
                 sent_at = COALESCE(sent_at, ?),
                 last_error = NULL,
                 updated_at = ?
             WHERE id = ?
               AND status = 'SUBMISSION_UNKNOWN'
               AND (
                 provider_message_id = ?
                 OR (
                   provider_message_id IS NULL
                   AND NOT EXISTS (
                     SELECT 1 FROM notification_deliveries AS other
                     WHERE other.channel = 'SMS' AND other.provider_message_id = ? AND other.id <> ?
                   )
                 )
               )`,
            [messageSid, rawStatus, nowIso, nowIso, delivery.id, messageSid, messageSid, delivery.id]
          );
          if ((updateRes.changes || 0) === 1) {
            appliedStatus = 'RECONCILED_SENT';
          }
        } else {
          const updateRes = await tx.run(
            `UPDATE notification_deliveries
             SET provider_status = ?,
                 updated_at = ?
             WHERE id = ? AND status NOT IN ('DELIVERED', 'FAILED', 'CANCELLED')`,
            [rawStatus, nowIso, delivery.id]
          );
          if ((updateRes.changes || 0) === 1) {
            appliedStatus = 'UPDATED_INFLIGHT';
          }
        }
      }
    }

    if (dedup.id) {
      await updateWebhookEventAppliedStatus(dedup.id, String(delivery.id), appliedStatus, tx);
    }

    return {
      statusCode: 200,
      body: {
        success: true,
        matched: true,
        deliveryId: delivery.id,
        statusApplied: appliedStatus,
      },
    };
  });
}

async function findEmailDeliveryForSendGridEvent(
  ev: Record<string, any>,
  conn: DatabaseTransaction | typeof db = db
): Promise<any | null> {
  const rawMsgId = typeof ev.sg_message_id === 'string' ? ev.sg_message_id.trim() : '';
  const normalizedMsgId = normalizeSendGridMessageId(rawMsgId);
  if (rawMsgId || normalizedMsgId) {
    const candidates = Array.from(new Set([normalizedMsgId, rawMsgId].filter(Boolean))) as string[];
    const placeholders = candidates.map(() => '?').join(', ');
    const matched = await conn.get<any>(
      `SELECT * FROM notification_deliveries
       WHERE channel = 'EMAIL' AND provider_message_id IN (${placeholders})
       LIMIT 1`,
      candidates
    );
    if (matched) return matched;
  }

  // Only allow reconciling a SUBMISSION_UNKNOWN record by verified signed custom_arg when
  // provider_message_id was never recorded, the event email matches the recipient's email,
  // and the normalized SendGrid message ID is not already assigned to another EMAIL delivery.
  const customDeliveryId =
    typeof ev.sasyam_delivery_id === 'string' && ev.sasyam_delivery_id.trim()
      ? ev.sasyam_delivery_id.trim()
      : '';
  const eventEmail = normalizeEmail(ev.email);
  if (customDeliveryId && eventEmail) {
    if (normalizedMsgId) {
      const existingOwner = await conn.get<{ id: string }>(
        `SELECT id FROM notification_deliveries
         WHERE channel = 'EMAIL' AND provider_message_id = ? AND id <> ?
         LIMIT 1`,
        [normalizedMsgId, customDeliveryId]
      );
      if (existingOwner) {
        return null;
      }
    }

    const unknownRow = await conn.get<any>(
      `SELECT * FROM notification_deliveries
       WHERE id = ? AND channel = 'EMAIL' AND status = 'SUBMISSION_UNKNOWN' AND provider_message_id IS NULL
       LIMIT 1`,
      [customDeliveryId]
    );
    if (unknownRow && unknownRow.recipient_farmer_id) {
      const farmer = await conn.get<{ email: string }>('SELECT email FROM farmers WHERE id = ?', [
        unknownRow.recipient_farmer_id,
      ]);
      if (farmer && normalizeEmail(farmer.email) === eventEmail) {
        return unknownRow;
      }
    }
    if (unknownRow && unknownRow.recipient_membership_id) {
      const mem = await conn.get<{ member_email: string | null }>(
        'SELECT member_email FROM field_memberships WHERE id = ?',
        [unknownRow.recipient_membership_id]
      );
      if (mem?.member_email && normalizeEmail(mem.member_email) === eventEmail) {
        return unknownRow;
      }
    }
  }

  return null;
}

export async function handleSendGridWebhookRequest(params: {
  rawBody: string;
  signature: string | null;
  timestamp: string | null;
  now?: Date;
}): Promise<{
  statusCode: number;
  body: Record<string, unknown>;
}> {
  const publicKey = process.env.SENDGRID_WEBHOOK_PUBLIC_KEY?.trim() || '';
  if (!publicKey) {
    return {
      statusCode: 503,
      body: {
        success: false,
        error: 'SendGrid webhook verification public key is not configured.',
      },
    };
  }

  const now = params.now ?? new Date();
  const sigCheck = verifySendGridWebhookSignature({
    rawBody: params.rawBody,
    signature: params.signature,
    timestamp: params.timestamp,
    publicKey,
    now,
  });
  if (!sigCheck.valid) {
    return {
      statusCode: 401,
      body: { success: false, error: sigCheck.reason || 'Invalid SendGrid webhook signature.' },
    };
  }

  let events: unknown;
  try {
    events = JSON.parse(params.rawBody);
  } catch {
    return { statusCode: 400, body: { success: false, error: 'Invalid JSON payload.' } };
  }
  if (!Array.isArray(events)) {
    return { statusCode: 400, body: { success: false, error: 'SendGrid webhook expects an array of events.' } };
  }

  const nowIso = now.toISOString();
  let processedCount = 0;
  let deduplicatedCount = 0;

  for (const item of events) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    const ev = item as Record<string, any>;
    const eventType = String(ev.event || '').trim().toLowerCase();
    const sgEventId = typeof ev.sg_event_id === 'string' ? ev.sg_event_id.trim() : '';
    const sgMessageId = typeof ev.sg_message_id === 'string' ? ev.sg_message_id.trim() : '';
    const normalizedSgMessageId = normalizeSendGridMessageId(sgMessageId);
    const eventEmail = normalizeEmail(ev.email);

    if (!eventType || !sgEventId) {
      continue;
    }

    const eventOutcome = await db.transaction(async (tx) => {
      const dedup = await recordWebhookEventIdempotently({
        provider: 'sendgrid',
        eventKey: sgEventId,
        eventType,
        providerMessageId: normalizedSgMessageId || sgMessageId || null,
        now,
        tx,
      });
      if (!dedup.inserted) {
        return { deduplicated: true };
      }

      const delivery = await findEmailDeliveryForSendGridEvent(ev, tx);
      const currentStatus = delivery ? String(delivery.status) : null;
      let statusApplied = delivery ? 'NOOP_TERMINAL' : 'UNMATCHED';

      const msgIdGuardSql = `(
        provider_message_id IS NOT NULL
        OR NOT EXISTS (
          SELECT 1 FROM notification_deliveries AS other
          WHERE other.channel = 'EMAIL' AND other.provider_message_id = ? AND other.id <> ?
        )
      )`;

      if (delivery && currentStatus) {
        if (eventType === 'delivered') {
          if (!TERMINAL_STATUSES.has(currentStatus)) {
            const updateRes = normalizedSgMessageId
              ? await tx.run(
                  `UPDATE notification_deliveries
                   SET status = 'DELIVERED',
                       provider_message_id = COALESCE(provider_message_id, ?),
                       provider_status = 'delivered',
                       delivered_at = ?,
                       last_error = NULL,
                       updated_at = ?
                   WHERE id = ?
                     AND status NOT IN ('DELIVERED', 'FAILED', 'CANCELLED')
                     AND ${msgIdGuardSql}`,
                  [normalizedSgMessageId, nowIso, nowIso, delivery.id, normalizedSgMessageId, delivery.id]
                )
              : await tx.run(
                  `UPDATE notification_deliveries
                   SET status = 'DELIVERED',
                       provider_status = 'delivered',
                       delivered_at = ?,
                       last_error = NULL,
                       updated_at = ?
                   WHERE id = ? AND status NOT IN ('DELIVERED', 'FAILED', 'CANCELLED')`,
                  [nowIso, nowIso, delivery.id]
                );

            if ((updateRes.changes || 0) === 1) {
              const nextAtt = await getNextAttemptNumber(
                String(delivery.id),
                Number(delivery.attempt_count || 0),
                tx
              );
              await recordDeliveryAttempt({
                deliveryId: String(delivery.id),
                attemptNumber: nextAtt,
                provider: 'sendgrid-webhook',
                providerMessageId:
                  normalizedSgMessageId ||
                  normalizeSendGridMessageId(delivery.provider_message_id) ||
                  delivery.provider_message_id ||
                  null,
                requestTimestamp: nowIso,
                responseTimestamp: nowIso,
                responseStatus: 200,
                result: 'DELIVERED',
                tx,
              });
              statusApplied = 'DELIVERED';
            }
          }
        } else if (eventType === 'processed') {
          if (!TERMINAL_STATUSES.has(currentStatus)) {
            if (currentStatus === 'SUBMISSION_UNKNOWN') {
              const updateRes = normalizedSgMessageId
                ? await tx.run(
                    `UPDATE notification_deliveries
                     SET status = 'SENT',
                         provider_message_id = COALESCE(provider_message_id, ?),
                         provider_status = 'processed',
                         sent_at = COALESCE(sent_at, ?),
                         last_error = NULL,
                         updated_at = ?
                     WHERE id = ?
                       AND status = 'SUBMISSION_UNKNOWN'
                       AND ${msgIdGuardSql}`,
                    [normalizedSgMessageId, nowIso, nowIso, delivery.id, normalizedSgMessageId, delivery.id]
                  )
                : await tx.run(
                    `UPDATE notification_deliveries
                     SET status = 'SENT',
                         provider_status = 'processed',
                         sent_at = COALESCE(sent_at, ?),
                         last_error = NULL,
                         updated_at = ?
                     WHERE id = ? AND status = 'SUBMISSION_UNKNOWN'`,
                    [nowIso, nowIso, delivery.id]
                  );
              if ((updateRes.changes || 0) === 1) {
                statusApplied = 'RECONCILED_SENT';
              }
            } else {
              const updateRes = await tx.run(
                `UPDATE notification_deliveries
                 SET provider_status = 'processed',
                     updated_at = ?
                 WHERE id = ? AND status NOT IN ('DELIVERED', 'FAILED', 'CANCELLED')`,
                [nowIso, delivery.id]
              );
              if ((updateRes.changes || 0) === 1) {
                statusApplied = 'PROCESSED';
              }
            }
          }
        } else if (eventType === 'deferred') {
          if (!TERMINAL_STATUSES.has(currentStatus)) {
            // SendGrid is still retrying SMTP delivery internally: update provider_status only,
            // never schedule an application-level retry or create a duplicate delivery.
            const updateRes = normalizedSgMessageId
              ? await tx.run(
                  `UPDATE notification_deliveries
                   SET provider_message_id = COALESCE(provider_message_id, ?),
                       provider_status = 'deferred',
                       updated_at = ?
                   WHERE id = ?
                     AND status NOT IN ('DELIVERED', 'FAILED', 'CANCELLED')
                     AND ${msgIdGuardSql}`,
                  [normalizedSgMessageId, nowIso, delivery.id, normalizedSgMessageId, delivery.id]
                )
              : await tx.run(
                  `UPDATE notification_deliveries
                   SET provider_status = 'deferred',
                       updated_at = ?
                   WHERE id = ? AND status NOT IN ('DELIVERED', 'FAILED', 'CANCELLED')`,
                  [nowIso, delivery.id]
                );
            if ((updateRes.changes || 0) === 1) {
              statusApplied = 'DEFERRED_INFLIGHT';
            }
          }
        } else if (eventType === 'bounce' || eventType === 'dropped') {
          if (!TERMINAL_STATUSES.has(currentStatus)) {
            const provCode = eventType === 'bounce' ? 'SENDGRID_BOUNCE' : 'SENDGRID_DROPPED';
            const updateRes = normalizedSgMessageId
              ? await tx.run(
                  `UPDATE notification_deliveries
                   SET status = 'FAILED',
                       provider_message_id = COALESCE(provider_message_id, ?),
                       provider_status = ?,
                       failed_at = ?,
                       last_error = ?,
                       updated_at = ?
                   WHERE id = ?
                     AND status NOT IN ('DELIVERED', 'FAILED', 'CANCELLED')
                     AND ${msgIdGuardSql}`,
                  [
                    normalizedSgMessageId,
                    provCode,
                    nowIso,
                    `SendGrid reported email ${eventType}.`,
                    nowIso,
                    delivery.id,
                    normalizedSgMessageId,
                    delivery.id,
                  ]
                )
              : await tx.run(
                  `UPDATE notification_deliveries
                   SET status = 'FAILED',
                       provider_status = ?,
                       failed_at = ?,
                       last_error = ?,
                       updated_at = ?
                   WHERE id = ? AND status NOT IN ('DELIVERED', 'FAILED', 'CANCELLED')`,
                  [provCode, nowIso, `SendGrid reported email ${eventType}.`, nowIso, delivery.id]
                );

            if ((updateRes.changes || 0) === 1) {
              const nextAtt = await getNextAttemptNumber(
                String(delivery.id),
                Number(delivery.attempt_count || 0),
                tx
              );
              await recordDeliveryAttempt({
                deliveryId: String(delivery.id),
                attemptNumber: nextAtt,
                provider: 'sendgrid-webhook',
                providerMessageId:
                  normalizedSgMessageId ||
                  normalizeSendGridMessageId(delivery.provider_message_id) ||
                  delivery.provider_message_id ||
                  null,
                requestTimestamp: nowIso,
                responseTimestamp: nowIso,
                errorCode: provCode,
                errorMessage: `SendGrid reported email ${eventType}.`,
                result: 'PERMANENT_FAILURE',
                tx,
              });
              statusApplied = 'FAILED';
            }
          }
        }
      }

      // Handle suppression & verified unsubscribe events atomically inside the event transaction
      if (eventEmail) {
        if (eventType === 'bounce') {
          await suppressDestination({
            channel: 'EMAIL',
            destination: eventEmail,
            reason: 'SENDGRID_BOUNCE',
            sourceProvider: 'sendgrid',
            sourceEvent: sgEventId,
            now,
            tx,
          });
        } else if (eventType === 'dropped') {
          await suppressDestination({
            channel: 'EMAIL',
            destination: eventEmail,
            reason: 'SENDGRID_DROPPED',
            sourceProvider: 'sendgrid',
            sourceEvent: sgEventId,
            now,
            tx,
          });
        } else if (eventType === 'spamreport') {
          await suppressDestination({
            channel: 'EMAIL',
            destination: eventEmail,
            reason: 'SENDGRID_SPAM_REPORT',
            sourceProvider: 'sendgrid',
            sourceEvent: sgEventId,
            now,
            tx,
          });
        } else if (eventType === 'unsubscribe' || eventType === 'group_unsubscribe') {
          await suppressDestination({
            channel: 'EMAIL',
            destination: eventEmail,
            reason: 'SENDGRID_UNSUBSCRIBE',
            sourceProvider: 'sendgrid',
            sourceEvent: sgEventId,
            now,
            tx,
          });
        }
      }

      // Only opt out a specific matched farmer preference when corroborated by the signed delivery's owner,
      // creating the account-level preference row if only a field-level consent row existed.
      if (
        delivery &&
        (eventType === 'unsubscribe' || eventType === 'group_unsubscribe' || eventType === 'spamreport') &&
        delivery.recipient_farmer_id
      ) {
        const farmerRow = await tx.get<{ email: string }>('SELECT email FROM farmers WHERE id = ?', [
          delivery.recipient_farmer_id,
        ]);
        if (farmerRow && eventEmail && normalizeEmail(farmerRow.email) === eventEmail) {
          await upsertAccountEmailOptOut(String(delivery.recipient_farmer_id), nowIso, tx);
        }
      }

      if (dedup.id) {
        await updateWebhookEventAppliedStatus(
          dedup.id,
          delivery ? String(delivery.id) : null,
          statusApplied,
          tx
        );
      }

      return { deduplicated: false };
    });

    if (eventOutcome.deduplicated) {
      deduplicatedCount += 1;
    } else {
      processedCount += 1;
    }
  }

  return {
    statusCode: 200,
    body: {
      success: true,
      processedCount,
      deduplicatedCount,
    },
  };
}

/**
 * Processes a signed single-use unsubscribe token transactionally so token consumption,
 * account-level email opt-out persistence, and destination suppression commit or roll back atomically.
 */
export async function processSignedUnsubscribeToken(
  rawToken: string,
  nowOrOptions:
    | Date
    | {
        now?: Date;
        beforeCommitTestHook?: (tx: DatabaseTransaction) => Promise<void>;
      } = new Date()
): Promise<{
  statusCode: number;
  body: Record<string, unknown>;
}> {
  const now = nowOrOptions instanceof Date ? nowOrOptions : (nowOrOptions.now ?? new Date());
  const beforeCommitTestHook =
    nowOrOptions instanceof Date ? undefined : nowOrOptions.beforeCommitTestHook;

  const verified = verifySignedUnsubscribeToken(rawToken, now);
  if (!verified.valid || !verified.payload) {
    return {
      statusCode: 401,
      body: { success: false, error: verified.reason || 'Invalid or expired unsubscribe token.' },
    };
  }

  const p = verified.payload;
  const nowIso = now.toISOString();

  return db.transaction(async (tx) => {
    const dedup = await recordWebhookEventIdempotently({
      provider: 'sendgrid',
      eventKey: `signed-unsub:${p.jti}`,
      eventType: 'SIGNED_UNSUBSCRIBE',
      now,
      tx,
    });
    if (!dedup.inserted) {
      return {
        statusCode: 409,
        body: { success: false, error: 'Unsubscribe link has already been used.' },
      };
    }

    if (p.subType === 'FARMER') {
      const farmer = await tx.get<{ id: string; email: string | null }>(
        'SELECT id, email FROM farmers WHERE id = ?',
        [p.subId]
      );
      if (!farmer) {
        throw Object.assign(new Error('UNSUB_ACCOUNT_NOT_FOUND'), { statusCode: 404 });
      }

      await upsertAccountEmailOptOut(farmer.id, nowIso, tx);

      if (farmer.email) {
        await suppressDestination({
          channel: 'EMAIL',
          destination: farmer.email,
          reason: 'SIGNED_UNSUBSCRIBE_LINK',
          sourceProvider: 'sendgrid',
          sourceEvent: p.jti,
          now,
          tx,
        });
      }
    } else {
      const mem = await tx.get<{ id: string; member_email: string | null }>(
        'SELECT id, member_email FROM field_memberships WHERE id = ?',
        [p.subId]
      );
      if (!mem) {
        throw Object.assign(new Error('UNSUB_PRINCIPAL_NOT_FOUND'), { statusCode: 404 });
      }
      if (mem.member_email) {
        await suppressDestination({
          channel: 'EMAIL',
          destination: mem.member_email,
          reason: 'SIGNED_UNSUBSCRIBE_LINK',
          sourceProvider: 'sendgrid',
          sourceEvent: p.jti,
          now,
          tx,
        });
      }
    }

    if (dedup.id) {
      await updateWebhookEventAppliedStatus(dedup.id, null, 'UNSUBSCRIBED', tx);
    }

    if (beforeCommitTestHook) {
      await beforeCommitTestHook(tx);
    }

    return {
      statusCode: 200,
      body: {
        success: true,
        message: 'Email alert notifications have been opted out for your account.',
      },
    };
  }).catch((err: any) => {
    if (err?.statusCode === 404) {
      return {
        statusCode: 404,
        body: {
          success: false,
          error:
            err.message === 'UNSUB_PRINCIPAL_NOT_FOUND'
              ? 'Subscription principal not found.'
              : 'Account not found.',
        },
      };
    }
    throw err;
  });
}
