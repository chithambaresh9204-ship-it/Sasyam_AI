import crypto from 'crypto';
import { db } from '@/lib/db';
import {
  recordWebhookEventIdempotently,
  updateWebhookEventAppliedStatus,
} from '@/lib/notifications/suppressions';
import {
  mapTextBeeStatusToDeliveryStatus,
  sanitizeTextBeeMessage,
  type MappedTextBeeDeliveryStatus,
} from '@/lib/notifications/textbee-sms-service';

const TERMINAL_STATUSES = new Set(['DELIVERED', 'FAILED', 'CANCELLED']);
const DEFAULT_WEBHOOK_TOLERANCE_SECONDS = 300;

export const SUPPORTED_TEXTBEE_WEBHOOK_EVENTS = new Set([
  'MESSAGE_SENT',
  'MESSAGE_DELIVERED',
  'MESSAGE_FAILED',
  'UNKNOWN_STATE',
]);

export interface ParsedTextBeeSignature {
  timestampRaw: string;
  timestampSeconds: number;
  v1Signatures: string[];
}

export function parseTextBeeSignatureHeader(
  headerValue: string | null | undefined
): ParsedTextBeeSignature | null {
  const raw = String(headerValue || '').trim();
  if (!raw) return null;

  let timestampRaw = '';
  const v1Signatures: string[] = [];

  for (const part of raw.split(',')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (!val) continue;
    if (key === 't') {
      timestampRaw = val;
    } else if (key === 'v1') {
      v1Signatures.push(val.toLowerCase());
    }
  }

  if (!timestampRaw || v1Signatures.length === 0) {
    return null;
  }

  const parsedNum = Number(timestampRaw);
  if (!Number.isFinite(parsedNum) || parsedNum <= 0) {
    return null;
  }

  // Support both Unix seconds and Unix milliseconds if ever provided
  const timestampSeconds = parsedNum > 1e12 ? Math.floor(parsedNum / 1000) : Math.floor(parsedNum);
  return { timestampRaw, timestampSeconds, v1Signatures };
}

export function verifyTextBeeWebhookSignature(params: {
  rawBody: string;
  signatureHeader: string | null | undefined;
  secret?: string;
  now?: Date;
  maxAgeSeconds?: number;
}): { ok: boolean; reason?: 'MISSING_SECRET' | 'MISSING_OR_MALFORMED_SIGNATURE' | 'EXPIRED_TIMESTAMP' | 'INVALID_SIGNATURE' } {
  const secret = (params.secret ?? process.env.TEXTBEE_WEBHOOK_SECRET ?? '').trim();
  if (!secret) {
    return { ok: false, reason: 'MISSING_SECRET' };
  }

  const parsed = parseTextBeeSignatureHeader(params.signatureHeader);
  if (!parsed) {
    return { ok: false, reason: 'MISSING_OR_MALFORMED_SIGNATURE' };
  }

  const nowSeconds = Math.floor((params.now ?? new Date()).getTime() / 1000);
  const tolerance = params.maxAgeSeconds ?? DEFAULT_WEBHOOK_TOLERANCE_SECONDS;
  if (Math.abs(nowSeconds - parsed.timestampSeconds) > tolerance) {
    return { ok: false, reason: 'EXPIRED_TIMESTAMP' };
  }

  const signedPayload = `${parsed.timestampRaw}.${params.rawBody}`;
  const expectedHex = crypto
    .createHmac('sha256', secret)
    .update(signedPayload, 'utf8')
    .digest('hex')
    .toLowerCase();
  const expectedBuf = Buffer.from(expectedHex, 'utf8');

  const matched = parsed.v1Signatures.some((sig) => {
    const providedBuf = Buffer.from(sig, 'utf8');
    if (providedBuf.length !== expectedBuf.length) return false;
    return crypto.timingSafeEqual(providedBuf, expectedBuf);
  });

  if (!matched) {
    return { ok: false, reason: 'INVALID_SIGNATURE' };
  }

  return { ok: true };
}

function mapTextBeeWebhookEventToStatus(
  webhookEvent: string,
  payloadStatus: string | undefined
): MappedTextBeeDeliveryStatus {
  const eventNorm = webhookEvent.trim().toUpperCase();
  if (eventNorm === 'MESSAGE_DELIVERED') return 'DELIVERED';
  if (eventNorm === 'MESSAGE_FAILED') return 'FAILED';
  if (eventNorm === 'MESSAGE_SENT') return 'SENT';
  if (eventNorm === 'UNKNOWN_STATE') return 'SUBMISSION_UNKNOWN';
  return mapTextBeeStatusToDeliveryStatus(payloadStatus);
}

const STATUS_RANK: Record<string, number> = {
  QUEUED: 1,
  RETRY_PENDING: 1,
  PROCESSING: 2,
  SUBMISSION_UNKNOWN: 2,
  SENT: 3,
  DELIVERED: 4,
  FAILED: 4,
  CANCELLED: 4,
};

export async function handleTextBeeWebhookRequest(params: {
  rawBody: string;
  signatureHeader: string | null | undefined;
  secret?: string;
  expectedDeviceId?: string;
  now?: Date;
}): Promise<{
  statusCode: number;
  body: Record<string, unknown>;
}> {
  const sigCheck = verifyTextBeeWebhookSignature({
    rawBody: params.rawBody,
    signatureHeader: params.signatureHeader,
    secret: params.secret,
    now: params.now,
  });

  if (!sigCheck.ok) {
    if (sigCheck.reason === 'MISSING_SECRET') {
      return {
        statusCode: 503,
        body: {
          success: false,
          error: 'TextBee webhook verification is not configured (TEXTBEE_WEBHOOK_SECRET missing).',
        },
      };
    }
    return {
      statusCode: 401,
      body: {
        success: false,
        error:
          sigCheck.reason === 'EXPIRED_TIMESTAMP'
            ? 'TextBee webhook timestamp expired.'
            : 'Invalid TextBee webhook signature.',
        code: sigCheck.reason,
      },
    };
  }

  let rawJson: any;
  try {
    rawJson = params.rawBody ? JSON.parse(params.rawBody) : null;
  } catch {
    return {
      statusCode: 400,
      body: { success: false, error: 'Invalid JSON payload.' },
    };
  }

  if (!rawJson || typeof rawJson !== 'object') {
    return {
      statusCode: 400,
      body: { success: false, error: 'Webhook payload must be a JSON object.' },
    };
  }

  const payload =
    rawJson.data && typeof rawJson.data === 'object' ? { ...rawJson, ...rawJson.data } : rawJson;

  const webhookEvent = String(payload.webhookEvent || payload.event || '').trim().toUpperCase();
  if (!webhookEvent) {
    return {
      statusCode: 400,
      body: { success: false, error: 'Missing webhookEvent field.' },
    };
  }

  const configuredDeviceId = (
    params.expectedDeviceId ??
    process.env.TEXTBEE_DEVICE_ID ??
    ''
  ).trim();
  const payloadDeviceId = payload.deviceId ? String(payload.deviceId).trim() : '';

  if (configuredDeviceId && payloadDeviceId && payloadDeviceId !== configuredDeviceId) {
    return {
      statusCode: 403,
      body: {
        success: false,
        error: 'Webhook deviceId does not match configured TextBee device.',
        code: 'WRONG_DEVICE_ID',
      },
    };
  }

  if (!SUPPORTED_TEXTBEE_WEBHOOK_EVENTS.has(webhookEvent)) {
    return {
      statusCode: 200,
      body: {
        success: true,
        ignored: true,
        reason: 'UNSUPPORTED_EVENT',
        webhookEvent,
      },
    };
  }

  const smsBatchId = payload.smsBatchId ? String(payload.smsBatchId).trim() : '';
  const smsId = payload.smsId ? String(payload.smsId).trim() : '';
  const providerMessageId = smsBatchId || smsId;
  const payloadStatus = payload.status ? String(payload.status).trim() : undefined;
  const recipient = payload.recipient ? String(payload.recipient).trim() : undefined;

  const explicitIdempotencyKey = payload.idempotencyKey
    ? String(payload.idempotencyKey).trim()
    : '';
  const eventKey =
    explicitIdempotencyKey ||
    `tb:${webhookEvent}:${smsBatchId || 'nobatch'}:${smsId || 'nomsg'}:${payloadStatus || ''}`;

  const now = params.now ?? new Date();
  const nowIso = now.toISOString();

  return await db.transaction(async (tx) => {
    const dedup = await recordWebhookEventIdempotently({
      provider: 'textbee',
      eventKey,
      eventType: webhookEvent,
      providerMessageId: providerMessageId || null,
      now,
      tx,
    });

    if (!dedup.inserted || !dedup.id) {
      return {
        statusCode: 200,
        body: {
          success: true,
          duplicate: true,
          webhookEvent,
        },
      };
    }

    if (!providerMessageId) {
      await updateWebhookEventAppliedStatus(dedup.id, null, 'MISSING_MESSAGE_ID', tx);
      return {
        statusCode: 200,
        body: {
          success: true,
          unmatched: true,
          reason: 'MISSING_MESSAGE_ID',
        },
      };
    }

    // Match ONLY TextBee SMS deliveries; never touch SendGrid, Twilio, or Web Push
    let delivery = await tx.get<any>(
      `SELECT id, status, channel, sent_at, delivered_at, failed_at, last_error
       FROM notification_deliveries
       WHERE channel = 'SMS'
         AND provider_message_id = ?
         AND NOT EXISTS (
           SELECT 1 FROM notification_delivery_attempts a
           WHERE a.delivery_id = notification_deliveries.id
             AND a.provider IN ('twilio', 'sendgrid', 'web_push')
         )
       LIMIT 1`,
      [providerMessageId]
    );

    if (!delivery && smsBatchId && smsId && smsId !== smsBatchId) {
      delivery = await tx.get<any>(
        `SELECT id, status, channel, sent_at, delivered_at, failed_at, last_error
         FROM notification_deliveries
         WHERE channel = 'SMS'
           AND provider_message_id = ?
           AND NOT EXISTS (
             SELECT 1 FROM notification_delivery_attempts a
             WHERE a.delivery_id = notification_deliveries.id
               AND a.provider IN ('twilio', 'sendgrid', 'web_push')
           )
         LIMIT 1`,
        [smsId]
      );
    }

    if (!delivery) {
      await updateWebhookEventAppliedStatus(dedup.id, null, 'UNMATCHED', tx);
      return {
        statusCode: 200,
        body: {
          success: true,
          unmatched: true,
          smsBatchId: smsBatchId || null,
        },
      };
    }

    const currentStatus = String(delivery.status || '').toUpperCase();
    const targetStatus = mapTextBeeWebhookEventToStatus(webhookEvent, payloadStatus);

    if (TERMINAL_STATUSES.has(currentStatus)) {
      await updateWebhookEventAppliedStatus(dedup.id, delivery.id, 'IGNORED_TERMINAL', tx);
      return {
        statusCode: 200,
        body: {
          success: true,
          ignored: true,
          reason: 'TERMINAL_STATUS_PROTECTED',
          deliveryId: delivery.id,
          currentStatus,
        },
      };
    }

    const currentRank = STATUS_RANK[currentStatus] ?? 0;
    const targetRank = STATUS_RANK[targetStatus] ?? 0;
    if (targetRank < currentRank) {
      await updateWebhookEventAppliedStatus(dedup.id, delivery.id, 'IGNORED_OUT_OF_ORDER', tx);
      return {
        statusCode: 200,
        body: {
          success: true,
          ignored: true,
          reason: 'OUT_OF_ORDER_PROTECTED',
          deliveryId: delivery.id,
          currentStatus,
          targetStatus,
        },
      };
    }

    const providerStatusText = String(payloadStatus || webhookEvent).slice(0, 64);
    const sentAtVal = payload.sentAt ? String(payload.sentAt) : targetStatus === 'SENT' ? nowIso : null;
    const deliveredAtVal = payload.deliveredAt ? String(payload.deliveredAt) : nowIso;
    const failedAtVal = payload.failedAt ? String(payload.failedAt) : nowIso;

    const rawErrParts = [
      payload.errorCode ? String(payload.errorCode).trim() : '',
      payload.errorMessage ? String(payload.errorMessage).trim() : '',
    ].filter(Boolean);
    const safeError =
      targetStatus === 'FAILED'
        ? (
            sanitizeTextBeeMessage(
              rawErrParts.join(': ') || `TextBee webhook ${webhookEvent}`,
              recipient,
              process.env.TEXTBEE_API_KEY
            ) || `TextBee webhook ${webhookEvent}`
          ).slice(0, 500)
        : null;

    await tx.run(
      `UPDATE notification_deliveries
       SET status = ?,
           provider_status = ?,
           sent_at = COALESCE(sent_at, ?),
           delivered_at = CASE WHEN ? = 'DELIVERED' THEN COALESCE(delivered_at, ?) ELSE delivered_at END,
           failed_at = CASE WHEN ? = 'FAILED' THEN COALESCE(failed_at, ?) ELSE failed_at END,
           last_error = CASE WHEN ? = 'FAILED' THEN ? ELSE last_error END,
           updated_at = ?
       WHERE id = ?`,
      [
        targetStatus,
        providerStatusText,
        sentAtVal,
        targetStatus,
        deliveredAtVal,
        targetStatus,
        failedAtVal,
        targetStatus,
        safeError,
        nowIso,
        delivery.id,
      ]
    );

    await updateWebhookEventAppliedStatus(dedup.id, delivery.id, targetStatus, tx);

    return {
      statusCode: 200,
      body: {
        success: true,
        deliveryId: delivery.id,
        status: targetStatus,
        webhookEvent,
      },
    };
  });
}
