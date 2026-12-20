import crypto from 'crypto';
import { db, type DatabaseTransaction } from '@/lib/db';
import { normalizeEmail, normalizeIndianPhone } from '@/lib/notifications/validation';

export type SuppressionChannel = 'SMS' | 'EMAIL';

export type SuppressionReason =
  | 'TWILIO_STOP'
  | 'TWILIO_21610'
  | 'SENDGRID_BOUNCE'
  | 'SENDGRID_DROPPED'
  | 'SENDGRID_SPAM_REPORT'
  | 'SENDGRID_UNSUBSCRIBE'
  | 'SIGNED_UNSUBSCRIBE_LINK'
  | 'USER_OPT_OUT';

export const MIN_NOTIFICATION_HMAC_SECRET_LENGTH = 16;

export interface NotificationHmacConfigStatus {
  configured: boolean;
  legacyVerificationConfigured: boolean;
  reason?: string;
}

/**
 * Validates and returns the dedicated `NOTIFICATION_HMAC_SECRET`.
 * Never falls back to `CRON_SECRET` so scheduler bearer credentials and persistent
 * suppression/unsubscribe HMAC keys remain cryptographically independent.
 */
export function getNotificationHmacConfigStatus(): NotificationHmacConfigStatus {
  const legacyRaw = process.env.NOTIFICATION_HMAC_SECRET_LEGACY?.trim() || '';
  const configured = process.env.NOTIFICATION_HMAC_SECRET?.trim() || '';
  const hasValidLegacy =
    legacyRaw.length >= MIN_NOTIFICATION_HMAC_SECRET_LENGTH && legacyRaw !== configured;

  if (!configured) {
    if (process.env.NODE_ENV === 'production') {
      return {
        configured: false,
        legacyVerificationConfigured: hasValidLegacy,
        reason: 'NOTIFICATION_HMAC_SECRET is required in production (do not reuse CRON_SECRET).',
      };
    }
    return {
      configured: true,
      legacyVerificationConfigured:
        legacyRaw.length >= MIN_NOTIFICATION_HMAC_SECRET_LENGTH &&
        legacyRaw !== 'sasyam-nonprod-suppression-hmac-key',
    };
  }
  if (configured.length < MIN_NOTIFICATION_HMAC_SECRET_LENGTH) {
    return {
      configured: false,
      legacyVerificationConfigured: hasValidLegacy,
      reason: `NOTIFICATION_HMAC_SECRET must be at least ${MIN_NOTIFICATION_HMAC_SECRET_LENGTH} characters.`,
    };
  }
  return { configured: true, legacyVerificationConfigured: hasValidLegacy };
}

export function getNotificationHmacSecret(): string {
  const configured = process.env.NOTIFICATION_HMAC_SECRET?.trim() || '';
  if (configured) {
    if (configured.length < MIN_NOTIFICATION_HMAC_SECRET_LENGTH) {
      throw new Error(
        `NOTIFICATION_HMAC_SECRET must be at least ${MIN_NOTIFICATION_HMAC_SECRET_LENGTH} characters.`
      );
    }
    return configured;
  }

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'NOTIFICATION_HMAC_SECRET must be configured in production (minimum 16 characters; CRON_SECRET fallback is disallowed).'
    );
  }
  return 'sasyam-nonprod-suppression-hmac-key';
}

/**
 * Module-private read-only accessor for `NOTIFICATION_HMAC_SECRET_LEGACY`.
 * Used strictly to verify historical suppressions and unexpired unsubscribe links
 * created prior to dedicated-key enforcement. Never used to sign new tokens or hashes,
 * and never falls back automatically to `CRON_SECRET`.
 */
function getLegacyNotificationHmacSecretForVerifyOnly(primarySecret: string): string | null {
  const legacy = process.env.NOTIFICATION_HMAC_SECRET_LEGACY?.trim() || '';
  if (!legacy || legacy.length < MIN_NOTIFICATION_HMAC_SECRET_LENGTH || legacy === primarySecret) {
    return null;
  }
  return legacy;
}

function timingSafeMatchBase64UrlHmac(payload: string, providedBase64Url: string, secret: string): boolean {
  const expected = crypto
    .createHmac('sha256', secret)
    .update(payload, 'utf8')
    .digest('base64url');
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(providedBase64Url, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    const dummy = crypto.createHash('sha256').update(providedBuf).digest();
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

/**
 * Verifies a base64url HMAC-SHA256 signature against the primary `NOTIFICATION_HMAC_SECRET`
 * first, falling back read-only to `NOTIFICATION_HMAC_SECRET_LEGACY` if configured.
 * Fails closed whenever the primary `NOTIFICATION_HMAC_SECRET` is missing or invalid.
 */
export function verifyHmacSignatureWithLegacyFallback(
  domainPayload: string,
  providedBase64UrlSig: string
): { matched: boolean; primaryConfigured: boolean } {
  let primarySecret: string;
  try {
    primarySecret = getNotificationHmacSecret();
  } catch {
    return { matched: false, primaryConfigured: false };
  }

  if (timingSafeMatchBase64UrlHmac(domainPayload, providedBase64UrlSig, primarySecret)) {
    return { matched: true, primaryConfigured: true };
  }

  const legacySecret = getLegacyNotificationHmacSecretForVerifyOnly(primarySecret);
  if (legacySecret && timingSafeMatchBase64UrlHmac(domainPayload, providedBase64UrlSig, legacySecret)) {
    return { matched: true, primaryConfigured: true };
  }

  return { matched: false, primaryConfigured: true };
}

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

export function normalizeSuppressionDestination(
  channel: SuppressionChannel,
  rawDestination: string | null | undefined
): string | null {
  if (!rawDestination) return null;
  return channel === 'SMS'
    ? normalizeIndianPhone(rawDestination)
    : normalizeEmail(rawDestination);
}

function computeDestinationHmacWithSecret(
  channel: SuppressionChannel,
  normalizedDestination: string,
  secret: string
): string {
  return crypto
    .createHmac('sha256', secret)
    .update(`sasyam:suppression:v1:${channel}:${normalizedDestination}`, 'utf8')
    .digest('hex');
}

/**
 * Computes a domain-separated keyed HMAC-SHA256 identifier using the primary
 * `NOTIFICATION_HMAC_SECRET` only so `notification_suppressions` never stores
 * unnecessary raw phone numbers or email addresses, and legacy keys never create hashes.
 */
export function computeDestinationHmac(
  channel: SuppressionChannel,
  normalizedDestination: string
): string {
  const secret = getNotificationHmacSecret();
  return computeDestinationHmacWithSecret(channel, normalizedDestination, secret);
}

/**
 * Masks contact values cleanly for logs and diagnostics (`+91******3210`, `s***@domain.com`).
 */
export function maskContactAddress(
  channel: SuppressionChannel,
  rawDestination: string | null | undefined
): string {
  const value = String(rawDestination || '').trim();
  if (!value) return '[unknown]';
  if (channel === 'SMS') {
    if (value.length <= 4) return '***';
    return `${value.slice(0, Math.min(3, value.length - 4))}***${value.slice(-4)}`;
  }
  const atIdx = value.indexOf('@');
  if (atIdx <= 0) return '***';
  const local = value.slice(0, atIdx);
  const domain = value.slice(atIdx + 1);
  return `${local[0]}***@${domain}`;
}

export async function isDestinationSuppressed(
  channel: SuppressionChannel,
  rawDestination: string | null | undefined,
  tx?: DatabaseTransaction
): Promise<{ suppressed: boolean; reason?: string }> {
  const normalized = normalizeSuppressionDestination(channel, rawDestination);
  if (!normalized) {
    return { suppressed: false };
  }

  const conn = tx ?? db;
  const primarySecret = getNotificationHmacSecret();
  const primaryHmac = computeDestinationHmacWithSecret(channel, normalized, primarySecret);
  const legacySecret = getLegacyNotificationHmacSecretForVerifyOnly(primarySecret);
  const legacyHmac = legacySecret
    ? computeDestinationHmacWithSecret(channel, normalized, legacySecret)
    : null;

  const row = legacyHmac
    ? await conn.get<{ reason: string }>(
        `SELECT reason
         FROM notification_suppressions
         WHERE channel = ? AND destination_hmac IN (?, ?) AND active = ?
         ORDER BY CASE WHEN destination_hmac = ? THEN 0 ELSE 1 END
         LIMIT 1`,
        [channel, primaryHmac, legacyHmac, db.toBool(true), primaryHmac]
      )
    : await conn.get<{ reason: string }>(
        `SELECT reason
         FROM notification_suppressions
         WHERE channel = ? AND destination_hmac = ? AND active = ?
         LIMIT 1`,
        [channel, primaryHmac, db.toBool(true)]
      );
  if (!row) return { suppressed: false };
  return { suppressed: true, reason: String(row.reason) };
}

export async function suppressDestination(params: {
  channel: SuppressionChannel;
  destination: string;
  reason: SuppressionReason;
  sourceProvider: 'twilio' | 'sendgrid' | 'sasyam';
  sourceEvent?: string | null;
  now?: Date;
  tx?: DatabaseTransaction;
}): Promise<boolean> {
  const normalized = normalizeSuppressionDestination(params.channel, params.destination);
  if (!normalized) return false;

  const conn = params.tx ?? db;
  const nowIso = (params.now ?? new Date()).toISOString();
  const destHmac = computeDestinationHmac(params.channel, normalized);
  const id = `SUP-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;

  await conn.run(
    `INSERT INTO notification_suppressions (
      id, channel, destination_hmac, reason, source_provider, source_event,
      active, suppressed_at, lifted_at, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)
    ON CONFLICT (channel, destination_hmac) DO UPDATE SET
      reason = EXCLUDED.reason,
      source_provider = EXCLUDED.source_provider,
      source_event = EXCLUDED.source_event,
      active = EXCLUDED.active,
      suppressed_at = EXCLUDED.suppressed_at,
      lifted_at = NULL,
      updated_at = EXCLUDED.updated_at`,
    [
      id,
      params.channel,
      destHmac,
      params.reason,
      params.sourceProvider,
      params.sourceEvent ?? null,
      db.toBool(true),
      nowIso,
      nowIso,
      nowIso,
    ]
  );
  return true;
}

export async function liftDestinationSuppression(params: {
  channel: SuppressionChannel;
  destination: string;
  now?: Date;
  tx?: DatabaseTransaction;
}): Promise<boolean> {
  const normalized = normalizeSuppressionDestination(params.channel, params.destination);
  if (!normalized) return false;

  const conn = params.tx ?? db;
  const nowIso = (params.now ?? new Date()).toISOString();
  const primarySecret = getNotificationHmacSecret();
  const primaryHmac = computeDestinationHmacWithSecret(params.channel, normalized, primarySecret);
  const legacySecret = getLegacyNotificationHmacSecretForVerifyOnly(primarySecret);
  const legacyHmac = legacySecret
    ? computeDestinationHmacWithSecret(params.channel, normalized, legacySecret)
    : null;

  const res = legacyHmac
    ? await conn.run(
        `UPDATE notification_suppressions
         SET active = ?, lifted_at = ?, updated_at = ?
         WHERE channel = ? AND destination_hmac IN (?, ?) AND active = ?`,
        [db.toBool(false), nowIso, nowIso, params.channel, primaryHmac, legacyHmac, db.toBool(true)]
      )
    : await conn.run(
        `UPDATE notification_suppressions
         SET active = ?, lifted_at = ?, updated_at = ?
         WHERE channel = ? AND destination_hmac = ? AND active = ?`,
        [db.toBool(false), nowIso, nowIso, params.channel, primaryHmac, db.toBool(true)]
      );
  return (res.changes || 0) > 0;
}

/**
 * Atomically records an inbound webhook event key in `notification_webhook_events` to guarantee
 * replay and duplicate-delivery idempotency across concurrent webhook calls.
 */
export async function recordWebhookEventIdempotently(params: {
  provider: 'twilio' | 'sendgrid' | 'textbee';
  eventKey: string;
  eventType: string;
  providerMessageId?: string | null;
  deliveryId?: string | null;
  statusApplied?: string | null;
  now?: Date;
  tx?: DatabaseTransaction;
}): Promise<{ inserted: boolean; id?: string }> {
  const conn = params.tx ?? db;
  const id = `NWE-${crypto.randomUUID().slice(0, 12).toUpperCase()}`;
  const nowIso = (params.now ?? new Date()).toISOString();
  if (params.tx) {
    // Inside an explicit transaction (especially PostgreSQL), use ON CONFLICT DO NOTHING
    // instead of catching 23505 so the transaction never enters 25P02 aborted state.
    const res = await conn.run(
      `INSERT INTO notification_webhook_events (
        id, provider, event_key, event_type, provider_message_id,
        delivery_id, status_applied, received_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (provider, event_key) DO NOTHING`,
      [
        id,
        params.provider,
        params.eventKey.slice(0, 255),
        params.eventType.slice(0, 64),
        params.providerMessageId ?? null,
        params.deliveryId ?? null,
        params.statusApplied ?? null,
        nowIso,
        nowIso,
      ]
    );
    return (res.changes || 0) === 1 ? { inserted: true, id } : { inserted: false };
  }

  try {
    await conn.run(
      `INSERT INTO notification_webhook_events (
        id, provider, event_key, event_type, provider_message_id,
        delivery_id, status_applied, received_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        params.provider,
        params.eventKey.slice(0, 255),
        params.eventType.slice(0, 64),
        params.providerMessageId ?? null,
        params.deliveryId ?? null,
        params.statusApplied ?? null,
        nowIso,
        nowIso,
      ]
    );
    return { inserted: true, id };
  } catch (err) {
    if (isUniqueViolationError(err)) {
      return { inserted: false };
    }
    throw err;
  }
}

export async function updateWebhookEventAppliedStatus(
  eventId: string,
  deliveryId: string | null,
  statusApplied: string,
  tx?: DatabaseTransaction
): Promise<void> {
  const conn = tx ?? db;
  await conn.run(
    `UPDATE notification_webhook_events
     SET delivery_id = COALESCE(?, delivery_id),
         status_applied = ?
     WHERE id = ?`,
    [deliveryId, statusApplied, eventId]
  );
}
