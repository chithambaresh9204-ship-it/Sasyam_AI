import crypto from 'crypto';
import type { AlertRecord } from '@/lib/db/types';
import {
  getNotificationHmacSecret,
  verifyHmacSignatureWithLegacyFallback,
} from '@/lib/notifications/suppressions';
import { getCanonicalPublicAppUrl } from '@/lib/notifications/twilio-sms-service';
import { normalizeEmail } from '@/lib/notifications/validation';

export const SENDGRID_REQUEST_TIMEOUT_MS = 5000;
export const DEFAULT_UNSUBSCRIBE_TOKEN_TTL_SECONDS = 7 * 24 * 60 * 60;

/**
 * Normalizes SendGrid `X-Message-Id` / `sg_message_id` values across pipeline stages.
 * SendGrid appends `.filter...` routing metadata on Event Webhook callbacks (e.g.
 * `14c5d75ce93.dfd.64b469.filter0001.16648.5515E0B88.0`). Stripping strictly from
 * `.filter` onward preserves dots that are part of the base SendGrid message ID.
 */
export function normalizeSendGridMessageId(
  rawMessageId: string | null | undefined
): string | null {
  const trimmed = typeof rawMessageId === 'string' ? rawMessageId.trim() : '';
  if (!trimmed) return null;
  const filterIdx = trimmed.indexOf('.filter');
  if (filterIdx > 0) {
    return trimmed.slice(0, filterIdx);
  }
  return trimmed;
}

export interface SendGridConfigStatus {
  configured: boolean;
  webhookConfigured: boolean;
  fromEmail: string | null;
  fromName: string;
  reason?: string;
}

export interface ValidatedSendGridConfig {
  configured: true;
  apiKey: string;
  fromEmail: string;
  fromName: string;
  webhookPublicKey: string | null;
}

export interface SendGridHttpResponse {
  statusCode: number;
  headers: Record<string, string | undefined>;
  bodyText: string;
}

export type SendGridHttpTransport = (
  url: string,
  init: {
    method: 'POST';
    headers: Record<string, string>;
    body: string;
    timeoutMs: number;
  }
) => Promise<SendGridHttpResponse>;

export interface SendGridSendOutcome {
  outcome: 'SENT' | 'RETRYABLE_FAILURE' | 'PERMANENT_FAILURE' | 'SUBMISSION_UNKNOWN';
  providerMessageId: string | null;
  providerStatus: string | null;
  responseStatus: number | null;
  errorCode: string | null;
  errorMessage: string;
}

function getUnsubscribeTokenSecret(): string {
  try {
    return getNotificationHmacSecret();
  } catch {
    return '';
  }
}

export function getSendGridConfigStatus(): SendGridConfigStatus {
  const apiKey = process.env.SENDGRID_API_KEY?.trim() || '';
  const fromEmail = normalizeEmail(process.env.SENDGRID_FROM_EMAIL);
  const fromName = process.env.SENDGRID_FROM_NAME?.trim() || 'Sasyam AI Alerts';
  const webhookPublicKey = process.env.SENDGRID_WEBHOOK_PUBLIC_KEY?.trim() || '';

  if (!apiKey && !process.env.SENDGRID_FROM_EMAIL?.trim()) {
    return {
      configured: false,
      webhookConfigured: Boolean(webhookPublicKey),
      fromEmail: null,
      fromName,
      reason: 'SendGrid environment variables are not configured.',
    };
  }

  if (!apiKey || !apiKey.startsWith('SG.')) {
    return {
      configured: false,
      webhookConfigured: Boolean(webhookPublicKey),
      fromEmail,
      fromName,
      reason: 'SENDGRID_API_KEY is missing or malformed.',
    };
  }

  if (!fromEmail) {
    return {
      configured: false,
      webhookConfigured: Boolean(webhookPublicKey),
      fromEmail: null,
      fromName,
      reason: 'Verified SENDGRID_FROM_EMAIL address is required.',
    };
  }

  return {
    configured: true,
    webhookConfigured: Boolean(webhookPublicKey),
    fromEmail,
    fromName,
  };
}

export function getValidatedSendGridConfig(): ValidatedSendGridConfig | null {
  const status = getSendGridConfigStatus();
  if (!status.configured || !status.fromEmail) return null;
  return {
    configured: true,
    apiKey: process.env.SENDGRID_API_KEY!.trim(),
    fromEmail: status.fromEmail,
    fromName: status.fromName,
    webhookPublicKey: process.env.SENDGRID_WEBHOOK_PUBLIC_KEY?.trim() || null,
  };
}

export function escapeHtml(raw: string): string {
  return String(raw || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function truncateCleanText(raw: string, maxLen: number): string {
  const normalized = String(raw || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

export interface SignedUnsubscribeTokenPayload {
  subType: 'FARMER' | 'TEAM_MEMBER';
  subId: string;
  channel: 'EMAIL';
  jti: string;
  exp: number;
}

/**
 * Creates a signed, single-purpose, expiring unsubscribe token (`tokenPayload.hmac`) without exposing
 * raw email addresses in URLs or permitting unsigned opt-out attacks.
 */
export function createSignedUnsubscribeToken(params: {
  principalType: 'FARMER' | 'TEAM_MEMBER';
  principalId: string;
  now?: Date;
  ttlSeconds?: number;
}): string | null {
  const secret = getUnsubscribeTokenSecret();
  if (!secret) return null;

  const nowSec = Math.floor((params.now ?? new Date()).getTime() / 1000);
  const ttl = Math.max(60, params.ttlSeconds ?? DEFAULT_UNSUBSCRIBE_TOKEN_TTL_SECONDS);
  const payload: SignedUnsubscribeTokenPayload = {
    subType: params.principalType,
    subId: params.principalId,
    channel: 'EMAIL',
    jti: crypto.randomUUID(),
    exp: nowSec + ttl,
  };
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const sig = crypto
    .createHmac('sha256', secret)
    .update(`sasyam:unsub:v1:${encodedPayload}`, 'utf8')
    .digest('base64url');
  return `${encodedPayload}.${sig}`;
}

export function verifySignedUnsubscribeToken(
  token: string,
  now: Date = new Date()
): { valid: boolean; payload?: SignedUnsubscribeTokenPayload; reason?: string } {
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 2 || !parts[0] || !parts[1]) {
    const checkConfigured = verifyHmacSignatureWithLegacyFallback('sasyam:unsub:v1:', '');
    if (!checkConfigured.primaryConfigured) {
      return { valid: false, reason: 'Unsubscribe signing key is not configured.' };
    }
    return { valid: false, reason: 'Malformed unsubscribe token.' };
  }

  const [encodedPayload, providedSig] = parts;
  const sigCheck = verifyHmacSignatureWithLegacyFallback(
    `sasyam:unsub:v1:${encodedPayload}`,
    providedSig
  );
  if (!sigCheck.primaryConfigured) {
    return { valid: false, reason: 'Unsubscribe signing key is not configured.' };
  }
  if (!sigCheck.matched) {
    return { valid: false, reason: 'Invalid unsubscribe token signature.' };
  }

  let parsed: SignedUnsubscribeTokenPayload;
  try {
    parsed = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString('utf8'));
  } catch {
    return { valid: false, reason: 'Invalid unsubscribe token payload.' };
  }

  if (
    !parsed ||
    (parsed.subType !== 'FARMER' && parsed.subType !== 'TEAM_MEMBER') ||
    typeof parsed.subId !== 'string' ||
    !parsed.subId ||
    parsed.channel !== 'EMAIL' ||
    typeof parsed.jti !== 'string' ||
    !parsed.jti ||
    typeof parsed.exp !== 'number'
  ) {
    return { valid: false, reason: 'Incomplete unsubscribe token claims.' };
  }

  const nowSec = Math.floor(now.getTime() / 1000);
  if (parsed.exp < nowSec) {
    return { valid: false, reason: 'Unsubscribe token has expired.' };
  }

  return { valid: true, payload: parsed };
}

export function buildSafeAlertEmail(params: {
  alert: Pick<AlertRecord, 'id' | 'fieldId' | 'alertType' | 'severity' | 'title' | 'message'>;
  fieldName?: string;
  principalType?: 'FARMER' | 'TEAM_MEMBER';
  principalId?: string;
  language?: 'en' | 'ta';
  template?: { subject: string; body: string };
}): {
  subject: string;
  textBody: string;
  htmlBody: string;
} {
  const safeField = truncateCleanText(params.fieldName || 'Field', 50);
  const safeTitle = truncateCleanText(params.alert.title || params.alert.alertType, 90);
  const safeMessage = params.template
    ? String(params.template.body).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ').trim()
    : truncateCleanText(params.alert.message || 'Check field irrigation status in Sasyam AI.', 280);
  const displayTitle = params.template
    ? String(params.template.subject).replace(/[\u0000-\u001F\u007F]/g, ' ').trim()
    : safeTitle;
  const subject = params.template
    ? displayTitle
    : `[Sasyam AI][${params.alert.severity}] ${safeField}: ${safeTitle}`.slice(0, 140);

  const origin = getCanonicalPublicAppUrl();
  const actionUrl = origin
    ? `${origin}/?view=notifications&fieldId=${encodeURIComponent(params.alert.fieldId)}&alertId=${encodeURIComponent(params.alert.id)}`
    : null;
  const settingsUrl = origin ? `${origin}/?view=settings` : null;

  let unsubscribeUrl: string | null = null;
  if (origin && params.principalType && params.principalId) {
    const token = createSignedUnsubscribeToken({
      principalType: params.principalType,
      principalId: params.principalId,
    });
    if (token) {
      unsubscribeUrl = `${origin}/api/notifications/unsubscribe?token=${encodeURIComponent(token)}`;
    }
  }

  const textLines = [
    `Sasyam AI Irrigation Alert (${params.alert.severity})`,
    `Field: ${safeField}`,
    `Summary: ${displayTitle}`,
    `Details: ${safeMessage}`,
  ];
  if (actionUrl) textLines.push(`View in Sasyam AI: ${actionUrl}`);
  if (settingsUrl) textLines.push(`Manage preferences: ${settingsUrl}`);
  if (unsubscribeUrl) textLines.push(`Unsubscribe from Sasyam AI alert emails: ${unsubscribeUrl}`);

  const htmlLang = params.language === 'ta' ? 'ta' : 'en';
  const htmlBody = [
    '<!DOCTYPE html>',
    `<html lang="${htmlLang}"><body>`,
    '<div style="font-family:Arial,\'Noto Sans Tamil\',\'Latha\',sans-serif;max-width:560px;margin:0 auto;padding:20px;color:#1c251e;">',
    `<p style="font-size:12px;text-transform:uppercase;letter-spacing:0.08em;color:#5c685e;margin:0 0 8px;">Sasyam AI Alert · ${escapeHtml(params.alert.severity)}</p>`,
    `<h2 style="margin:0 0 12px;font-size:18px;color:#111;">${escapeHtml(safeField)}: ${escapeHtml(displayTitle)}</h2>`,
    `<p style="font-size:14px;line-height:1.5;margin:0 0 16px;">${escapeHtml(safeMessage).replace(/\r?\n/g, '<br>')}</p>`,
    actionUrl
      ? `<p style="margin:0 0 16px;"><a href="${escapeHtml(actionUrl)}" style="display:inline-block;padding:10px 18px;background:#1d281f;color:#fff;text-decoration:none;border-radius:999px;font-size:13px;font-weight:bold;">Open Sasyam AI</a></p>`
      : '',
    '<hr style="border:none;border-top:1px solid #e2e6e2;margin:16px 0;" />',
    `<p style="font-size:11px;color:#5c685e;margin:0;">${
      settingsUrl ? `<a href="${escapeHtml(settingsUrl)}">Manage notification preferences</a>` : 'Manage notification preferences inside Sasyam AI Settings'
    }${
      unsubscribeUrl ? ` · <a href="${escapeHtml(unsubscribeUrl)}">Unsubscribe from email alerts</a>` : ''
    }</p>`,
    '</div>',
    '</body></html>',
  ].join('');

  return {
    subject,
    textBody: textLines.join('\n'),
    htmlBody,
  };
}

const defaultSendGridTransport: SendGridHttpTransport = async (url, init) => {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), init.timeoutMs);
  try {
    const res = await fetch(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      signal: controller.signal,
      redirect: 'error',
    });
    const bodyText = await res.text();
    const headers: Record<string, string | undefined> = {
      'x-message-id': res.headers.get('x-message-id') ?? undefined,
    };
    return {
      statusCode: res.status,
      headers,
      bodyText,
    };
  } finally {
    clearTimeout(timer);
  }
};

function isPreConnectError(err: unknown): boolean {
  const e = err as { code?: unknown; cause?: { code?: unknown } };
  const code = String(e?.code || e?.cause?.code || '').toUpperCase();
  return (
    code === 'ECONNREFUSED' ||
    code === 'ENOTFOUND' ||
    code === 'EAI_AGAIN' ||
    code === 'EHOSTUNREACH' ||
    code === 'ENETUNREACH' ||
    code === 'EADDRNOTAVAIL' ||
    code === 'EPERM' ||
    code === 'EACCES' ||
    code === 'UND_ERR_CONNECT_TIMEOUT'
  );
}

function isAmbiguousPostSendError(err: unknown): boolean {
  const e = err as { name?: unknown; code?: unknown; message?: unknown; cause?: { code?: unknown } };
  const name = String(e?.name || '');
  const code = String(e?.code || e?.cause?.code || '').toUpperCase();
  const msg = String(e?.message || '').toLowerCase();
  return (
    name === 'AbortError' ||
    name === 'TimeoutError' ||
    code === 'ETIMEDOUT' ||
    code === 'ESOCKETTIMEDOUT' ||
    code === 'ECONNRESET' ||
    code === 'ECONNABORTED' ||
    code === 'EPIPE' ||
    code === 'UND_ERR_HEADERS_TIMEOUT' ||
    code === 'UND_ERR_BODY_TIMEOUT' ||
    code === 'UND_ERR_SOCKET' ||
    code === 'UND_ERR_ABORTED' ||
    code === 'ERR_STREAM_PREMATURE_CLOSE' ||
    code === 'ERR_HTTP2_STREAM_CANCEL' ||
    code === 'ERR_HTTP2_SESSION_ERROR' ||
    msg.includes('aborted') ||
    msg.includes('timeout') ||
    msg.includes('other side closed') ||
    msg.includes('socket hang up') ||
    msg.includes('premature close')
  );
}

/**
 * Dispatches an email via SendGrid `/v3/mail/send`.
 * - HTTP 202 returns `SENT` (never `DELIVERED`, which requires a verified Event Webhook).
 * - Post-transmission timeout/reset returns `SUBMISSION_UNKNOWN` without auto-retrying.
 * - Never logs recipient emails, message contents, or API keys.
 */
export async function sendSendGridEmail(params: {
  toEmail: string;
  subject: string;
  textBody: string;
  htmlBody: string;
  deliveryId?: string;
  alertId?: string;
  timeoutMs?: number;
  transport?: SendGridHttpTransport;
}): Promise<SendGridSendOutcome> {
  const cfg = getValidatedSendGridConfig();
  if (!cfg) {
    return {
      outcome: 'PERMANENT_FAILURE',
      providerMessageId: null,
      providerStatus: 'CHANNEL_UNCONFIGURED',
      responseStatus: null,
      errorCode: 'SENDGRID_NOT_CONFIGURED',
      errorMessage: 'SendGrid API key or verified sender email is not configured.',
    };
  }

  const normalizedTo = normalizeEmail(params.toEmail);
  if (!normalizedTo) {
    return {
      outcome: 'PERMANENT_FAILURE',
      providerMessageId: null,
      providerStatus: 'INVALID_DESTINATION',
      responseStatus: null,
      errorCode: 'INVALID_EMAIL_ADDRESS',
      errorMessage: 'Recipient email address is invalid.',
    };
  }

  const payload = {
    personalizations: [
      {
        to: [{ email: normalizedTo }],
        ...(params.deliveryId || params.alertId
          ? {
              custom_args: {
                ...(params.deliveryId ? { sasyam_delivery_id: params.deliveryId } : {}),
                ...(params.alertId ? { sasyam_alert_id: params.alertId } : {}),
              },
            }
          : {}),
      },
    ],
    from: {
      email: cfg.fromEmail,
      name: cfg.fromName,
    },
    subject: params.subject,
    content: [
      { type: 'text/plain', value: params.textBody },
      { type: 'text/html', value: params.htmlBody },
    ],
  };

  const timeoutMs = Math.max(50, Math.min(Number(params.timeoutMs ?? SENDGRID_REQUEST_TIMEOUT_MS), 30_000));
  const transport = params.transport ?? defaultSendGridTransport;

  let res: SendGridHttpResponse;
  try {
    res = await transport('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${cfg.apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
      timeoutMs,
    });
  } catch (err) {
    if (isPreConnectError(err)) {
      return {
        outcome: 'RETRYABLE_FAILURE',
        providerMessageId: null,
        providerStatus: 'NETWORK_CONNECT_ERROR',
        responseStatus: null,
        errorCode: 'SENDGRID_CONNECT_ERROR',
        errorMessage: 'Transient connection error reaching SendGrid API.',
      };
    }
    if (isAmbiguousPostSendError(err)) {
      return {
        outcome: 'SUBMISSION_UNKNOWN',
        providerMessageId: null,
        providerStatus: 'SUBMISSION_UNKNOWN',
        responseStatus: null,
        errorCode: 'SENDGRID_TIMEOUT_OR_RESET',
        errorMessage: 'SendGrid request timed out or reset after transmission; awaiting webhook reconciliation.',
      };
    }
    return {
      outcome: 'SUBMISSION_UNKNOWN',
      providerMessageId: null,
      providerStatus: 'SUBMISSION_UNKNOWN',
      responseStatus: null,
      errorCode: 'SENDGRID_AMBIGUOUS_TRANSPORT',
      errorMessage: 'SendGrid transport failed conservatively with ambiguous submission state; will not auto-retry.',
    };
  }

  if (res.statusCode >= 200 && res.statusCode < 300) {
    const rawMsgId = res.headers['x-message-id'] || res.headers['X-Message-Id'];
    const msgId = normalizeSendGridMessageId(rawMsgId);
    if (!msgId) {
      return {
        outcome: 'SUBMISSION_UNKNOWN',
        providerMessageId: null,
        providerStatus: 'MISSING_MESSAGE_ID',
        responseStatus: res.statusCode,
        errorCode: 'SENDGRID_MISSING_MESSAGE_ID',
        errorMessage: 'SendGrid returned HTTP 2xx without X-Message-Id header.',
      };
    }

    return {
      outcome: 'SENT',
      providerMessageId: msgId,
      providerStatus: 'accepted',
      responseStatus: res.statusCode,
      errorCode: null,
      errorMessage: '',
    };
  }

  if (res.statusCode === 429 || res.statusCode >= 500) {
    return {
      outcome: 'RETRYABLE_FAILURE',
      providerMessageId: null,
      providerStatus: `HTTP_${res.statusCode}`,
      responseStatus: res.statusCode,
      errorCode: `SENDGRID_HTTP_${res.statusCode}`,
      errorMessage: `SendGrid returned transient HTTP ${res.statusCode}.`,
    };
  }

  return {
    outcome: 'PERMANENT_FAILURE',
    providerMessageId: null,
    providerStatus: `HTTP_${res.statusCode}`,
    responseStatus: res.statusCode,
    errorCode: `SENDGRID_HTTP_${res.statusCode}`,
    errorMessage: `SendGrid rejected email request with HTTP ${res.statusCode}.`,
  };
}

function normalizeEcPublicKeyPem(rawKey: string): string {
  const trimmed = rawKey.trim();
  if (trimmed.includes('BEGIN PUBLIC KEY')) return trimmed;
  const wrapped = trimmed.match(/.{1,64}/g)?.join('\n') || trimmed;
  return `-----BEGIN PUBLIC KEY-----\n${wrapped}\n-----END PUBLIC KEY-----`;
}

/**
 * Verifies SendGrid Signed Event Webhook ECDSA P-256 signature against the exact raw request body
 * and validates timestamp freshness (`maxAgeSeconds`, default 300s) to block replay attacks.
 */
export function verifySendGridWebhookSignature(params: {
  rawBody: string | Buffer;
  signature: string | null | undefined;
  timestamp: string | null | undefined;
  publicKey: string | null | undefined;
  now?: Date;
  maxAgeSeconds?: number;
}): { valid: boolean; reason?: string } {
  const { rawBody, signature, timestamp, publicKey } = params;
  if (!publicKey || !publicKey.trim()) {
    return { valid: false, reason: 'SendGrid webhook verification key is not configured.' };
  }
  if (!signature || !timestamp) {
    return { valid: false, reason: 'Missing SendGrid webhook signature or timestamp headers.' };
  }

  const tsNum = Number(timestamp.trim());
  if (!Number.isFinite(tsNum) || !/^\d+$/.test(timestamp.trim())) {
    return { valid: false, reason: 'Invalid SendGrid webhook timestamp.' };
  }

  const nowSec = Math.floor((params.now ?? new Date()).getTime() / 1000);
  const maxAge = params.maxAgeSeconds ?? 300;
  if (Math.abs(nowSec - tsNum) > maxAge) {
    return { valid: false, reason: 'SendGrid webhook timestamp is stale or outside allowed skew.' };
  }

  try {
    const pem = normalizeEcPublicKeyPem(publicKey);
    const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(rawBody, 'utf8');
    const signedBytes = Buffer.concat([Buffer.from(timestamp.trim(), 'utf8'), bodyBuf]);
    const sigBytes = Buffer.from(signature.trim(), 'base64');
    if (sigBytes.length === 0) {
      return { valid: false, reason: 'Empty SendGrid signature.' };
    }
    const ok = crypto.verify('sha256', signedBytes, pem, sigBytes);
    return ok ? { valid: true } : { valid: false, reason: 'Invalid SendGrid ECDSA signature.' };
  } catch {
    return { valid: false, reason: 'SendGrid webhook signature verification error.' };
  }
}
