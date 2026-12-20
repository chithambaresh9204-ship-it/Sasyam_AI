import { normalizeIndianPhone } from '@/lib/notifications/validation';
import { maskContactAddress } from '@/lib/notifications/suppressions';
import { MAX_SMS_MESSAGE_LENGTH, NotificationTemplateError } from './template-renderer';

export const TEXTBEE_REQUEST_TIMEOUT_MS = 8000;
const DEFAULT_TEXTBEE_API_URL = 'https://api.textbee.dev/api/v1';

export interface TextBeeConfigStatus {
  configured: boolean;
  hasApiKey: boolean;
  hasDeviceId: boolean;
  hasApiUrl: boolean;
  apiUrl: string;
  reason?: string;
}

export interface ValidatedTextBeeConfig {
  configured: true;
  apiKey: string;
  deviceId: string;
  apiUrl: string;
}

export interface TextBeeHttpResponse {
  statusCode: number;
  bodyText: string;
}

export type TextBeeHttpTransport = (
  url: string,
  init: {
    method: 'POST' | 'GET';
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
  }
) => Promise<TextBeeHttpResponse>;

export interface TextBeeSendOutcome {
  outcome: 'SENT' | 'RETRYABLE_FAILURE' | 'PERMANENT_FAILURE' | 'SUBMISSION_UNKNOWN';
  provider: 'textbee';
  smsBatchId: string | null;
  providerMessageId: string | null;
  providerStatus: string | null;
  responseStatus: number | null;
  errorCode: string | null;
  errorMessage: string;
  userMessage?: string;
  unsubscribedDestination: boolean;
}

export function sanitizeTextBeeMessage(rawMessage: unknown, toPhone?: string, apiKey?: string): string | null {
  if (typeof rawMessage !== 'string') return null;
  let clean = rawMessage.replace(/[\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim();
  if (!clean) return null;

  if (apiKey) {
    const escapedKey = apiKey.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    clean = clean.replace(new RegExp(escapedKey, 'g'), '[REDACTED_KEY]');
  }
  if (toPhone) {
    const escapedPhone = toPhone.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    clean = clean.replace(new RegExp(escapedPhone, 'g'), '[REDACTED_PHONE]');
  }
  clean = clean.replace(/\+[1-9]\d{6,14}/g, '[REDACTED_PHONE]');
  return clean.length > 180 ? `${clean.slice(0, 179).trimEnd()}…` : clean;
}

export function getTextBeeConfigStatus(): TextBeeConfigStatus {
  const apiKey = process.env.TEXTBEE_API_KEY?.trim() || '';
  const deviceId = process.env.TEXTBEE_DEVICE_ID?.trim() || '';
  const rawUrl = process.env.TEXTBEE_API_URL?.trim() || DEFAULT_TEXTBEE_API_URL;
  const apiUrl = rawUrl.replace(/\/+$/, '');

  const hasApiKey = apiKey.length >= 8;
  const hasDeviceId = deviceId.length >= 4;
  const hasApiUrl = /^https?:\/\/.+/.test(apiUrl);

  if (!apiKey && !deviceId) {
    return {
      configured: false,
      hasApiKey: false,
      hasDeviceId: false,
      hasApiUrl,
      apiUrl,
      reason: 'TEXTBEE_API_KEY and TEXTBEE_DEVICE_ID are not configured.',
    };
  }
  if (!hasApiKey) {
    return {
      configured: false,
      hasApiKey: false,
      hasDeviceId,
      hasApiUrl,
      apiUrl,
      reason: 'TEXTBEE_API_KEY is missing or invalid.',
    };
  }
  if (!hasDeviceId) {
    return {
      configured: false,
      hasApiKey: true,
      hasDeviceId: false,
      hasApiUrl,
      apiUrl,
      reason: 'TEXTBEE_DEVICE_ID is missing or invalid.',
    };
  }
  if (!hasApiUrl) {
    return {
      configured: false,
      hasApiKey: true,
      hasDeviceId: true,
      hasApiUrl: false,
      apiUrl,
      reason: 'TEXTBEE_API_URL must be a valid HTTP/HTTPS URL.',
    };
  }

  return {
    configured: true,
    hasApiKey: true,
    hasDeviceId: true,
    hasApiUrl: true,
    apiUrl,
  };
}

export function getValidatedTextBeeConfig(): ValidatedTextBeeConfig | null {
  const status = getTextBeeConfigStatus();
  if (!status.configured) return null;
  return {
    configured: true,
    apiKey: process.env.TEXTBEE_API_KEY!.trim(),
    deviceId: process.env.TEXTBEE_DEVICE_ID!.trim(),
    apiUrl: status.apiUrl,
  };
}

export function buildTextBeeSendSmsUrl(apiUrl: string): string {
  const clean = apiUrl.replace(/\/+$/, '');
  if (clean.endsWith('/gateway/send-sms')) {
    return clean;
  }
  return `${clean}/gateway/send-sms`;
}

async function defaultTextBeeHttpTransport(
  url: string,
  init: {
    method: 'POST' | 'GET';
    headers: Record<string, string>;
    body?: string;
    timeoutMs: number;
  }
): Promise<TextBeeHttpResponse> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), init.timeoutMs);
  try {
    const response = await fetch(url, {
      method: init.method,
      headers: init.headers,
      body: init.body,
      signal: controller.signal,
    });
    const bodyText = await response.text();
    return { statusCode: response.status, bodyText };
  } finally {
    clearTimeout(timeout);
  }
}

export async function sendTextBeeSms(params: {
  toPhone: string;
  body: string;
  deliveryId?: string;
  idempotencyKey?: string;
  deviceId?: string;
  timeoutMs?: number;
  transport?: TextBeeHttpTransport;
}): Promise<TextBeeSendOutcome> {
  const config = getValidatedTextBeeConfig();
  if (!config) {
    const status = getTextBeeConfigStatus();
    return {
      outcome: 'PERMANENT_FAILURE',
      provider: 'textbee',
      smsBatchId: null,
      providerMessageId: null,
      providerStatus: 'UNCONFIGURED',
      responseStatus: null,
      errorCode: 'SMS_UNCONFIGURED',
      errorMessage: status.reason || 'TextBee SMS is not configured.',
      unsubscribedDestination: false,
    };
  }

  const normalizedPhone = normalizeIndianPhone(params.toPhone);
  if (!normalizedPhone) {
    return {
      outcome: 'PERMANENT_FAILURE',
      provider: 'textbee',
      smsBatchId: null,
      providerMessageId: null,
      providerStatus: 'INVALID_RECIPIENT',
      responseStatus: null,
      errorCode: 'INVALID_RECIPIENT',
      errorMessage: 'Recipient mobile number must be a valid E.164 phone number.',
      unsubscribedDestination: false,
    };
  }

  const message = String(params.body || '').trim();
  if (!message) {
    return {
      outcome: 'PERMANENT_FAILURE',
      provider: 'textbee',
      smsBatchId: null,
      providerMessageId: null,
      providerStatus: 'EMPTY_BODY',
      responseStatus: null,
      errorCode: 'EMPTY_BODY',
      errorMessage: 'SMS message body is empty.',
      unsubscribedDestination: false,
    };
  }
  if (message.length > MAX_SMS_MESSAGE_LENGTH) {
    throw new NotificationTemplateError(
      'MAX_LENGTH_EXCEEDED',
      `SMS message exceeds maximum length of ${MAX_SMS_MESSAGE_LENGTH} characters.`
    );
  }

  const targetDeviceId = (params.deviceId || config.deviceId).trim();
  const endpointUrl = buildTextBeeSendSmsUrl(config.apiUrl);
  const idempotencyKey =
    (params.idempotencyKey || params.deliveryId || '').trim() || undefined;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'x-api-key': config.apiKey,
  };
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }

  const payload = JSON.stringify({
    deviceId: targetDeviceId,
    recipients: [normalizedPhone],
    message,
  });

  const transport = params.transport ?? defaultTextBeeHttpTransport;
  const timeoutMs = params.timeoutMs ?? TEXTBEE_REQUEST_TIMEOUT_MS;

  let response: TextBeeHttpResponse;
  try {
    response = await transport(endpointUrl, {
      method: 'POST',
      headers,
      body: payload,
      timeoutMs,
    });
  } catch (err: any) {
    const isAbort =
      err?.name === 'AbortError' || String(err?.message || '').toLowerCase().includes('abort');
    return {
      outcome: 'SUBMISSION_UNKNOWN',
      provider: 'textbee',
      smsBatchId: null,
      providerMessageId: null,
      providerStatus: isAbort ? 'REQUEST_TIMEOUT' : 'NETWORK_ERROR',
      responseStatus: null,
      errorCode: isAbort ? 'TIMEOUT' : 'NETWORK_ERROR',
      errorMessage: isAbort
        ? 'TextBee request timed out; submission status is unknown.'
        : 'TextBee network request failed before receiving an HTTP response.',
      unsubscribedDestination: false,
    };
  }

  let parsed: any = null;
  try {
    parsed = response.bodyText ? JSON.parse(response.bodyText) : null;
  } catch {
    parsed = null;
  }

  if (response.statusCode >= 200 && response.statusCode < 300) {
    const smsBatchId =
      parsed?.data?.smsBatchId ||
      parsed?.smsBatchId ||
      parsed?.data?.id ||
      parsed?.id ||
      null;

    if (!smsBatchId || typeof smsBatchId !== 'string') {
      return {
        outcome: 'SUBMISSION_UNKNOWN',
        provider: 'textbee',
        smsBatchId: null,
        providerMessageId: null,
        providerStatus: 'MISSING_BATCH_ID',
        responseStatus: response.statusCode,
        errorCode: 'INVALID_PROVIDER_RESPONSE',
        errorMessage: 'TextBee returned 2xx without an smsBatchId.',
        unsubscribedDestination: false,
      };
    }

    const providerStatus =
      String(parsed?.data?.status || parsed?.status || 'queued').toLowerCase();

    return {
      outcome: 'SENT',
      provider: 'textbee',
      smsBatchId,
      providerMessageId: smsBatchId,
      providerStatus,
      responseStatus: response.statusCode,
      errorCode: null,
      errorMessage: '',
      unsubscribedDestination: false,
    };
  }

  const rawErrorMsg =
    parsed?.error || parsed?.message || parsed?.data?.message || response.bodyText || '';
  const safeError =
    sanitizeTextBeeMessage(rawErrorMsg, normalizedPhone, config.apiKey) ||
    `TextBee HTTP ${response.statusCode}`;

  const isRetryable =
    response.statusCode === 429 ||
    response.statusCode === 408 ||
    response.statusCode >= 500;

  return {
    outcome: isRetryable ? 'RETRYABLE_FAILURE' : 'PERMANENT_FAILURE',
    provider: 'textbee',
    smsBatchId: null,
    providerMessageId: null,
    providerStatus: `HTTP_${response.statusCode}`,
    responseStatus: response.statusCode,
    errorCode: String(parsed?.code || `HTTP_${response.statusCode}`),
    errorMessage: safeError,
    unsubscribedDestination: false,
  };
}

export type MappedTextBeeDeliveryStatus =
  | 'QUEUED'
  | 'PROCESSING'
  | 'SENT'
  | 'DELIVERED'
  | 'FAILED'
  | 'SUBMISSION_UNKNOWN';

export type TextBeeBatchState =
  | 'pending'
  | 'processing'
  | 'completed'
  | 'partial_success'
  | 'failed'
  | 'unknown';

export type TextBeeMessageState =
  | 'pending'
  | 'dispatched'
  | 'sent'
  | 'delivered'
  | 'failed'
  | 'unknown';

export interface TextBeeBatchMessageStatus {
  smsId: string | null;
  status: TextBeeMessageState;
  mappedStatus: MappedTextBeeDeliveryStatus;
  recipientMasked: string | null;
  dispatchedAt: string | null;
  sentAt: string | null;
  deliveredAt: string | null;
  failedAt: string | null;
  errorCode: string | null;
  errorMessage: string | null;
}

export interface TextBeeBatchSummary {
  batchId: string | null;
  deviceId: string | null;
  status: TextBeeBatchState;
  recipientCount: number;
  pendingCount: number;
  dispatchedCount: number;
  sentCount: number;
  deliveredCount: number;
  failureCount: number;
  unknownCount: number;
  completedAt: string | null;
}

export interface TextBeeBatchStatusResult {
  ok: boolean;
  status: string | null;
  mappedStatus: MappedTextBeeDeliveryStatus | null;
  batchStatus: TextBeeBatchState | null;
  batch: TextBeeBatchSummary | null;
  messages: TextBeeBatchMessageStatus[];
  responseStatus: number | null;
  rateLimited?: boolean;
  error?: string;
}

function normalizeTextBeeBatchState(raw: unknown): TextBeeBatchState {
  const norm = String(raw || '').trim().toLowerCase();
  if (
    norm === 'pending' ||
    norm === 'processing' ||
    norm === 'completed' ||
    norm === 'partial_success' ||
    norm === 'failed' ||
    norm === 'unknown'
  ) {
    return norm;
  }
  return 'unknown';
}

function normalizeTextBeeMessageState(raw: unknown): TextBeeMessageState {
  const norm = String(raw || '').trim().toLowerCase();
  if (
    norm === 'pending' ||
    norm === 'dispatched' ||
    norm === 'sent' ||
    norm === 'delivered' ||
    norm === 'failed' ||
    norm === 'unknown'
  ) {
    return norm;
  }
  if (norm === 'queued') return 'pending';
  if (norm === 'processing') return 'dispatched';
  if (norm === 'completed' || norm === 'success') return 'delivered';
  if (norm === 'undelivered' || norm === 'rejected' || norm === 'error' || norm === 'cancelled') {
    return 'failed';
  }
  return 'unknown';
}

export function mapTextBeeStatusToDeliveryStatus(
  providerStatus: string | null | undefined
): MappedTextBeeDeliveryStatus {
  const norm = String(providerStatus || '').trim().toLowerCase();
  if (norm === 'delivered') {
    return 'DELIVERED';
  }
  if (norm === 'sent') {
    return 'SENT';
  }
  if (norm === 'dispatched' || norm === 'processing') {
    return 'PROCESSING';
  }
  if (norm === 'pending' || norm === 'queued') {
    return 'QUEUED';
  }
  if (
    norm === 'failed' ||
    norm === 'undelivered' ||
    norm === 'rejected' ||
    norm === 'error' ||
    norm === 'cancelled'
  ) {
    return 'FAILED';
  }
  return 'SUBMISSION_UNKNOWN';
}

export async function getTextBeeBatchStatus(params: {
  smsBatchId: string;
  deviceId?: string;
  timeoutMs?: number;
  transport?: TextBeeHttpTransport;
}): Promise<TextBeeBatchStatusResult> {
  const config = getValidatedTextBeeConfig();
  if (!config) {
    return {
      ok: false,
      status: null,
      mappedStatus: null,
      batchStatus: null,
      batch: null,
      messages: [],
      responseStatus: null,
      error: 'TextBee not configured',
    };
  }
  const batchId = params.smsBatchId?.trim();
  if (!batchId) {
    return {
      ok: false,
      status: null,
      mappedStatus: null,
      batchStatus: null,
      batch: null,
      messages: [],
      responseStatus: null,
      error: 'smsBatchId is required',
    };
  }

  const targetDeviceId = (params.deviceId || config.deviceId).trim();
  const baseUrl = config.apiUrl.replace(/\/gateway\/send-sms$/, '').replace(/\/+$/, '');
  const statusUrl = `${baseUrl}/gateway/devices/${encodeURIComponent(targetDeviceId)}/sms-batch/${encodeURIComponent(batchId)}`;
  const transport = params.transport ?? defaultTextBeeHttpTransport;

  try {
    const res = await transport(statusUrl, {
      method: 'GET',
      headers: {
        'x-api-key': config.apiKey,
      },
      timeoutMs: params.timeoutMs ?? TEXTBEE_REQUEST_TIMEOUT_MS,
    });

    let parsed: any = null;
    if (res.bodyText) {
      try {
        parsed = JSON.parse(res.bodyText);
      } catch {
        return {
          ok: false,
          status: null,
          mappedStatus: null,
          batchStatus: null,
          batch: null,
          messages: [],
          responseStatus: res.statusCode,
          error: 'Invalid JSON response from TextBee batch status endpoint.',
        };
      }
    }

    if (res.statusCode >= 200 && res.statusCode < 300) {
      const dataObj = parsed?.data ?? parsed;
      const rawBatch = dataObj?.batch && typeof dataObj.batch === 'object' ? dataObj.batch : null;
      const rawMessages = Array.isArray(dataObj?.messages) ? dataObj.messages : [];

      if (!rawBatch && rawMessages.length === 0 && !dataObj?.status) {
        return {
          ok: false,
          status: null,
          mappedStatus: null,
          batchStatus: null,
          batch: null,
          messages: [],
          responseStatus: res.statusCode,
          error: 'Invalid TextBee batch status response structure.',
        };
      }

      const messages: TextBeeBatchMessageStatus[] = rawMessages.map((msg: any) => {
        const msgStatus = normalizeTextBeeMessageState(msg?.status);
        const rawRecipient = typeof msg?.recipient === 'string' ? msg.recipient.trim() : '';
        return {
          smsId: msg?._id ? String(msg._id) : msg?.smsId ? String(msg.smsId) : null,
          status: msgStatus,
          mappedStatus: mapTextBeeStatusToDeliveryStatus(msgStatus),
          recipientMasked: rawRecipient ? maskContactAddress('SMS', rawRecipient) : null,
          dispatchedAt: msg?.dispatchedAt ? String(msg.dispatchedAt) : null,
          sentAt: msg?.sentAt ? String(msg.sentAt) : null,
          deliveredAt: msg?.deliveredAt ? String(msg.deliveredAt) : null,
          failedAt: msg?.failedAt ? String(msg.failedAt) : null,
          errorCode: msg?.errorCode ? String(msg.errorCode) : null,
          errorMessage: msg?.errorMessage
            ? sanitizeTextBeeMessage(String(msg.errorMessage), rawRecipient, config.apiKey)
            : null,
        };
      });

      const batchStatus = normalizeTextBeeBatchState(rawBatch?.status ?? dataObj?.status);
      const batch: TextBeeBatchSummary | null = rawBatch
        ? {
            batchId: rawBatch._id ? String(rawBatch._id) : batchId,
            deviceId: rawBatch.device ? String(rawBatch.device) : targetDeviceId,
            status: batchStatus,
            recipientCount: Number(rawBatch.recipientCount ?? messages.length ?? 0),
            pendingCount: Number(rawBatch.pendingCount ?? 0),
            dispatchedCount: Number(rawBatch.dispatchedCount ?? 0),
            sentCount: Number(rawBatch.sentCount ?? 0),
            deliveredCount: Number(rawBatch.deliveredCount ?? 0),
            failureCount: Number(rawBatch.failureCount ?? 0),
            unknownCount: Number(rawBatch.unknownCount ?? 0),
            completedAt: rawBatch.completedAt ? String(rawBatch.completedAt) : null,
          }
        : null;

      let effectiveStatus: string;
      if (messages.length === 1) {
        effectiveStatus = messages[0].status;
      } else if (batch) {
        if (batch.recipientCount > 0 && batch.deliveredCount >= batch.recipientCount) {
          effectiveStatus = 'delivered';
        } else if (batch.recipientCount > 0 && batch.failureCount >= batch.recipientCount) {
          effectiveStatus = 'failed';
        } else if (batch.sentCount > 0) {
          effectiveStatus = 'sent';
        } else if (batch.dispatchedCount > 0) {
          effectiveStatus = 'dispatched';
        } else if (batch.pendingCount > 0) {
          effectiveStatus = 'pending';
        } else if (batchStatus === 'failed') {
          effectiveStatus = 'failed';
        } else if (batchStatus === 'completed' && batch.deliveredCount > 0) {
          effectiveStatus = 'delivered';
        } else if (batchStatus === 'processing') {
          effectiveStatus = 'dispatched';
        } else if (batchStatus === 'pending') {
          effectiveStatus = 'pending';
        } else {
          effectiveStatus = 'unknown';
        }
      } else {
        effectiveStatus = normalizeTextBeeMessageState(dataObj?.status);
      }

      return {
        ok: true,
        status: effectiveStatus,
        mappedStatus: mapTextBeeStatusToDeliveryStatus(effectiveStatus),
        batchStatus,
        batch,
        messages,
        responseStatus: res.statusCode,
      };
    }

    return {
      ok: false,
      status: null,
      mappedStatus: null,
      batchStatus: null,
      batch: null,
      messages: [],
      responseStatus: res.statusCode,
      rateLimited: res.statusCode === 429,
      error:
        sanitizeTextBeeMessage(parsed?.message || res.bodyText, undefined, config.apiKey) ||
        `HTTP ${res.statusCode}`,
    };
  } catch (err: any) {
    return {
      ok: false,
      status: null,
      mappedStatus: null,
      batchStatus: null,
      batch: null,
      messages: [],
      responseStatus: null,
      error: err?.name === 'AbortError' ? 'Timeout' : 'Network error',
    };
  }
}
