import crypto from 'crypto';
import type { AlertRecord } from '@/lib/db/types';
import { getNotificationHmacSecret } from '@/lib/notifications/suppressions';
import { normalizeIndianPhone } from '@/lib/notifications/validation';
import { MAX_SMS_MESSAGE_LENGTH, NotificationTemplateError } from './template-renderer';

export const TWILIO_REQUEST_TIMEOUT_MS = 5000;

export interface TwilioConfigStatus {
  configured: boolean;
  hasAccountSid: boolean;
  hasAuthToken: boolean;
  hasSender: boolean;
  senderMode: 'MESSAGING_SERVICE' | 'PHONE_NUMBER' | 'NONE';
  reason?: string;
}

export interface ValidatedTwilioConfig {
  configured: true;
  accountSid: string;
  authToken: string;
  fromPhone: string | null;
  messagingServiceSid: string | null;
}

export interface TwilioHttpResponse {
  statusCode: number;
  bodyText: string;
}

export type TwilioHttpTransport = (
  url: string,
  init: {
    method: 'POST';
    headers: Record<string, string>;
    body: string;
    timeoutMs: number;
  }
) => Promise<TwilioHttpResponse>;

export interface TwilioSendOutcome {
  outcome: 'SENT' | 'RETRYABLE_FAILURE' | 'PERMANENT_FAILURE' | 'SUBMISSION_UNKNOWN';
  providerMessageId: string | null;
  providerStatus: string | null;
  responseStatus: number | null;
  errorCode: string | null;
  errorMessage: string;
  userMessage?: string;
  trialRestriction?: boolean;
  unsubscribedDestination: boolean;
}

const TWILIO_TRIAL_RESTRICTION_CODES = new Set([572002, 21408, 21608]);

function sanitizeTwilioProviderMessage(rawMessage: unknown, toPhone?: string): string | null {
  if (typeof rawMessage !== 'string') return null;
  let clean = rawMessage.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return null;

  if (toPhone) {
    const escaped = toPhone.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    clean = clean.replace(new RegExp(escaped, 'g'), '[REDACTED_PHONE]');
  }
  clean = clean
    .replace(/\+[1-9]\d{6,14}/g, '[REDACTED_PHONE]')
    .replace(/\b(AC|SK|MG)[a-zA-Z0-9]{16,}\b/g, '[$1_REDACTED]');

  return clean.length > 180 ? `${clean.slice(0, 179).trimEnd()}…` : clean;
}

export function getCanonicalPublicAppUrl(): string | null {
  const raw = process.env.PUBLIC_APP_URL?.trim() || '';
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    const isLocalDev =
      process.env.NODE_ENV !== 'production' &&
      parsed.protocol === 'http:' &&
      (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1');
    if (parsed.protocol !== 'https:' && !isLocalDev) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

export function getCanonicalTwilioWebhookUrl(): string | null {
  const origin = getCanonicalPublicAppUrl();
  return origin ? `${origin}/api/notifications/webhooks/twilio` : null;
}

export function computeTwilioStatusCorrelationMac(
  deliveryId: string,
  normalizedToPhone: string
): string {
  const secret = getNotificationHmacSecret();
  return crypto
    .createHmac('sha256', secret)
    .update(`sasyam:twilio-cb:v1:${deliveryId}:${normalizedToPhone}`, 'utf8')
    .digest('base64url')
    .slice(0, 32);
}

export function verifyTwilioStatusCorrelationToken(params: {
  deliveryId: string | null | undefined;
  toPhone: string | null | undefined;
  providedMac: string | null | undefined;
}): boolean {
  const deliveryId = params.deliveryId?.trim() || '';
  const normalizedPhone = normalizeIndianPhone(params.toPhone);
  const providedMac = params.providedMac?.trim() || '';
  if (!deliveryId || !normalizedPhone || !providedMac) {
    return false;
  }

  let expectedMac: string;
  try {
    expectedMac = computeTwilioStatusCorrelationMac(deliveryId, normalizedPhone);
  } catch {
    return false;
  }

  const expectedBuf = Buffer.from(expectedMac, 'utf8');
  const providedBuf = Buffer.from(providedMac, 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    const dummy = crypto.createHash('sha256').update(providedBuf).digest();
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }
  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}

export function buildTwilioStatusCallbackUrl(
  deliveryId?: string,
  normalizedToPhone?: string
): string | null {
  const baseUrl = getCanonicalTwilioWebhookUrl();
  if (!baseUrl || !baseUrl.startsWith('https://')) {
    return null;
  }
  if (!deliveryId || !normalizedToPhone) {
    return baseUrl;
  }
  const url = new URL(baseUrl);
  url.searchParams.set('sasyam_cid', deliveryId);
  url.searchParams.set(
    'sasyam_sig',
    computeTwilioStatusCorrelationMac(deliveryId, normalizedToPhone)
  );
  return url.toString();
}

export function getTwilioConfigStatus(): TwilioConfigStatus {
  const accountSid = process.env.TWILIO_ACCOUNT_SID?.trim() || '';
  const authToken = process.env.TWILIO_AUTH_TOKEN?.trim() || '';
  const messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID?.trim() || '';
  const rawFromPhone =
    process.env.TWILIO_PHONE_NUMBER?.trim() || process.env.TWILIO_FROM_PHONE?.trim() || '';

  const hasAccountSid = /^AC[a-zA-Z0-9]{16,}$/.test(accountSid);
  const hasAuthToken = authToken.length >= 16;
  const hasMessagingService = /^MG[a-zA-Z0-9]{16,}$/.test(messagingServiceSid);
  const cleanFromPhone = normalizeIndianPhone(rawFromPhone);
  const hasSender = hasMessagingService || Boolean(cleanFromPhone);

  if (!accountSid && !authToken && !messagingServiceSid && !rawFromPhone) {
    return {
      configured: false,
      hasAccountSid: false,
      hasAuthToken: false,
      hasSender: false,
      senderMode: 'NONE',
      reason: 'Twilio environment variables are not configured.',
    };
  }

  if (!hasAccountSid) {
    return {
      configured: false,
      hasAccountSid: false,
      hasAuthToken,
      hasSender,
      senderMode: hasMessagingService ? 'MESSAGING_SERVICE' : cleanFromPhone ? 'PHONE_NUMBER' : 'NONE',
      reason: 'TWILIO_ACCOUNT_SID is missing or invalid.',
    };
  }

  if (!hasAuthToken) {
    return {
      configured: false,
      hasAccountSid: true,
      hasAuthToken: false,
      hasSender,
      senderMode: hasMessagingService ? 'MESSAGING_SERVICE' : cleanFromPhone ? 'PHONE_NUMBER' : 'NONE',
      reason: 'TWILIO_AUTH_TOKEN is missing or invalid.',
    };
  }

  if (!hasSender) {
    return {
      configured: false,
      hasAccountSid: true,
      hasAuthToken: true,
      hasSender: false,
      senderMode: 'NONE',
      reason: 'TWILIO_MESSAGING_SERVICE_SID or valid E.164 TWILIO_PHONE_NUMBER is required.',
    };
  }

  return {
    configured: true,
    hasAccountSid: true,
    hasAuthToken: true,
    hasSender: true,
    senderMode: hasMessagingService ? 'MESSAGING_SERVICE' : 'PHONE_NUMBER',
  };
}

export function getValidatedTwilioConfig(): ValidatedTwilioConfig | null {
  const status = getTwilioConfigStatus();
  if (!status.configured) return null;

  const accountSid = process.env.TWILIO_ACCOUNT_SID!.trim();
  const authToken = process.env.TWILIO_AUTH_TOKEN!.trim();
  const messagingServiceSid = process.env.TWILIO_MESSAGING_SERVICE_SID?.trim() || null;
  const rawFromPhone =
    process.env.TWILIO_PHONE_NUMBER?.trim() || process.env.TWILIO_FROM_PHONE?.trim() || '';
  const fromPhone = normalizeIndianPhone(rawFromPhone);

  return {
    configured: true,
    accountSid,
    authToken,
    fromPhone,
    messagingServiceSid,
  };
}

function truncateCleanText(raw: string, maxLen: number): string {
  const normalized = String(raw || '').replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (normalized.length <= maxLen) return normalized;
  return `${normalized.slice(0, maxLen - 1).trimEnd()}…`;
}

/**
 * Formats a concise SMS body with non-sensitive field/alert context and STOP instructions.
 */
export function buildSafeSmsAlertBody(
  alert: Pick<AlertRecord, 'alertType' | 'severity' | 'title' | 'message'>,
  fieldName?: string,
  customBody?: string
): string {
  const safeField = truncateCleanText(fieldName || 'Field', 36);
  const safeTitle = truncateCleanText(alert.title || alert.alertType, 70);
  if (customBody !== undefined) {
    const body = String(customBody).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, ' ').trim();
    if (!body) {
      throw new NotificationTemplateError('EMPTY_SMS_BODY', 'Rendered SMS body is empty.');
    }
    const rendered =
      `[Sasyam AI] ${alert.severity} - ${safeField}: ${safeTitle}. ${body} ` +
      'Open Sasyam AI to act. Reply STOP to opt out.';
    if (rendered.length > MAX_SMS_MESSAGE_LENGTH) {
      throw new NotificationTemplateError('SMS_MESSAGE_TOO_LONG', 'Rendered SMS message exceeds the maximum length.');
    }
    return rendered;
  }
  const safeMsg = truncateCleanText(alert.message || 'Check field irrigation status.', 130);
  return `[Sasyam AI] ${alert.severity} - ${safeField}: ${safeTitle}. ${safeMsg} Open Sasyam AI to act. Reply STOP to opt out.`;
}

const defaultTwilioTransport: TwilioHttpTransport = async (url, init) => {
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
    return {
      statusCode: res.status,
      bodyText,
    };
  } finally {
    clearTimeout(timer);
  }
};

function isPreConnectNetworkError(err: unknown): boolean {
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
 * Submits a single SMS via Twilio Messages API.
 * - HTTP 201/200 returns `SENT` (never `DELIVERED`, which requires a verified StatusCallback).
 * - Post-request timeouts, socket resets, and ambiguous transport errors return `SUBMISSION_UNKNOWN` to prevent double-sends.
 * - Never logs phone numbers, bodies, or credentials.
 */
export async function sendTwilioSms(params: {
  toPhone: string;
  body: string;
  deliveryId?: string;
  timeoutMs?: number;
  transport?: TwilioHttpTransport;
}): Promise<TwilioSendOutcome> {
  const cfg = getValidatedTwilioConfig();
  if (!cfg) {
    return {
      outcome: 'PERMANENT_FAILURE',
      providerMessageId: null,
      providerStatus: 'CHANNEL_UNCONFIGURED',
      responseStatus: null,
      errorCode: 'TWILIO_NOT_CONFIGURED',
      errorMessage: 'Twilio SMS credentials or sender configuration missing.',
      unsubscribedDestination: false,
    };
  }

  const normalizedTo = normalizeIndianPhone(params.toPhone);
  if (!normalizedTo) {
    return {
      outcome: 'PERMANENT_FAILURE',
      providerMessageId: null,
      providerStatus: 'INVALID_DESTINATION',
      responseStatus: null,
      errorCode: 'INVALID_PHONE_NUMBER',
      errorMessage: 'Recipient phone number failed E.164 normalization.',
      unsubscribedDestination: false,
    };
  }

  const formParams = new URLSearchParams();
  formParams.append('To', normalizedTo);
  if (cfg.messagingServiceSid) {
    formParams.append('MessagingServiceSid', cfg.messagingServiceSid);
  } else if (cfg.fromPhone) {
    formParams.append('From', cfg.fromPhone);
  }
  formParams.append('Body', params.body.slice(0, 1600));

  const statusCallbackUrl = buildTwilioStatusCallbackUrl(params.deliveryId, normalizedTo);
  if (statusCallbackUrl) {
    formParams.append('StatusCallback', statusCallbackUrl);
  }

  const timeoutMs = Math.max(50, Math.min(Number(params.timeoutMs ?? TWILIO_REQUEST_TIMEOUT_MS), 30_000));
  const endpoint = `https://api.twilio.com/2010-04-01/Accounts/${encodeURIComponent(cfg.accountSid)}/Messages.json`;
  const authHeader = `Basic ${Buffer.from(`${cfg.accountSid}:${cfg.authToken}`).toString('base64')}`;
  const transport = params.transport ?? defaultTwilioTransport;

  let res: TwilioHttpResponse;
  try {
    res = await transport(endpoint, {
      method: 'POST',
      headers: {
        Authorization: authHeader,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: formParams.toString(),
      timeoutMs,
    });
  } catch (err) {
    if (isPreConnectNetworkError(err)) {
      return {
        outcome: 'RETRYABLE_FAILURE',
        providerMessageId: null,
        providerStatus: 'NETWORK_CONNECT_ERROR',
        responseStatus: null,
        errorCode: 'TWILIO_CONNECT_ERROR',
        errorMessage: 'Transient connection error reaching Twilio API.',
        unsubscribedDestination: false,
      };
    }
    if (isAmbiguousPostSendError(err)) {
      return {
        outcome: 'SUBMISSION_UNKNOWN',
        providerMessageId: null,
        providerStatus: 'SUBMISSION_UNKNOWN',
        responseStatus: null,
        errorCode: 'TWILIO_TIMEOUT_OR_RESET',
        errorMessage: 'Twilio request timed out or reset after transmission; awaiting reconciliation before retry.',
        unsubscribedDestination: false,
      };
    }
    return {
      outcome: 'SUBMISSION_UNKNOWN',
      providerMessageId: null,
      providerStatus: 'SUBMISSION_UNKNOWN',
      responseStatus: null,
      errorCode: 'TWILIO_AMBIGUOUS_TRANSPORT',
      errorMessage: 'Twilio transport failed conservatively with ambiguous submission state; will not auto-retry.',
      unsubscribedDestination: false,
    };
  }

  let parsedJson: Record<string, any> = {};
  try {
    parsedJson = res.bodyText ? (JSON.parse(res.bodyText) as Record<string, any>) : {};
  } catch {
    parsedJson = {};
  }

  if (res.statusCode >= 200 && res.statusCode < 300) {
    const sid = typeof parsedJson.sid === 'string' && parsedJson.sid.trim() ? parsedJson.sid.trim() : null;
    if (!sid) {
      return {
        outcome: 'SUBMISSION_UNKNOWN',
        providerMessageId: null,
        providerStatus: 'MISSING_MESSAGE_SID',
        responseStatus: res.statusCode,
        errorCode: 'TWILIO_MISSING_SID',
        errorMessage: 'Twilio returned HTTP 2xx without a Message SID.',
        unsubscribedDestination: false,
      };
    }
    const providerStatus =
      typeof parsedJson.status === 'string' && parsedJson.status.trim()
        ? parsedJson.status.trim().toLowerCase()
        : 'queued';

    return {
      outcome: 'SENT',
      providerMessageId: sid,
      providerStatus,
      responseStatus: res.statusCode,
      errorCode: null,
      errorMessage: '',
      unsubscribedDestination: false,
    };
  }

  const twilioErrCodeNum = Number(parsedJson.code);
  const errorCode = Number.isFinite(twilioErrCodeNum)
    ? `TWILIO_${twilioErrCodeNum}`
    : `HTTP_${res.statusCode}`;
  const safeProviderMsg = sanitizeTwilioProviderMessage(parsedJson.message, normalizedTo);

  if (res.statusCode === 429 || res.statusCode >= 500) {
    return {
      outcome: 'RETRYABLE_FAILURE',
      providerMessageId: null,
      providerStatus: errorCode,
      responseStatus: res.statusCode,
      errorCode,
      errorMessage: safeProviderMsg
        ? `Twilio transient HTTP ${res.statusCode} (${errorCode}): ${safeProviderMsg}`
        : `Twilio returned transient HTTP ${res.statusCode}.`,
      unsubscribedDestination: false,
    };
  }

  // Error 21610: Attempt to send to unsubscribed recipient (carrier/Twilio STOP blacklist)
  const unsubscribed = twilioErrCodeNum === 21610;
  // Errors 572002 / 21408 / 21608: Twilio Trial sender-recipient / unverified / geo-permission restriction (never retry)
  const trialRestriction = TWILIO_TRIAL_RESTRICTION_CODES.has(twilioErrCodeNum);

  const errorMessage = unsubscribed
    ? 'Recipient phone number has unsubscribed via carrier STOP (Twilio 21610).'
    : safeProviderMsg
      ? `Twilio HTTP ${res.statusCode} (${errorCode}): ${safeProviderMsg}`
      : `Twilio rejected SMS request with HTTP ${res.statusCode} (${errorCode}).`;

  const userMessage = trialRestriction
    ? `Twilio Trial account restriction (${errorCode}, HTTP ${res.statusCode}): The current trial account cannot send SMS to this destination or use this sender-recipient combination. Email and Web Push remain independent and unaffected.${
        safeProviderMsg ? ` Provider detail: ${safeProviderMsg}` : ''
      }`
    : errorMessage;

  return {
    outcome: 'PERMANENT_FAILURE',
    providerMessageId: null,
    providerStatus: errorCode,
    responseStatus: res.statusCode,
    errorCode,
    errorMessage,
    userMessage,
    trialRestriction,
    unsubscribedDestination: unsubscribed,
  };
}

/**
 * Verifies Twilio `X-Twilio-Signature` (HMAC-SHA1 Base64 over canonical URL + lexicographically sorted params).
 * Uses constant-time comparison and fails closed when authToken or canonicalUrl is absent.
 */
export function verifyTwilioWebhookSignature(params: {
  canonicalUrl: string | null | undefined;
  formParams: Record<string, string>;
  providedSignature: string | null | undefined;
  authToken: string | null | undefined;
}): boolean {
  const { canonicalUrl, formParams, providedSignature, authToken } = params;
  if (!canonicalUrl || !providedSignature || !authToken) return false;

  const sortedKeys = Object.keys(formParams).sort();
  let signedPayload = canonicalUrl;
  for (const key of sortedKeys) {
    signedPayload += `${key}${formParams[key] ?? ''}`;
  }

  const expectedSig = crypto
    .createHmac('sha1', authToken)
    .update(signedPayload, 'utf8')
    .digest('base64');

  const expectedBuf = Buffer.from(expectedSig, 'utf8');
  const providedBuf = Buffer.from(providedSignature.trim(), 'utf8');
  if (expectedBuf.length !== providedBuf.length) {
    const dummy = crypto.createHash('sha256').update(providedBuf).digest();
    crypto.timingSafeEqual(dummy, dummy);
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, providedBuf);
}
