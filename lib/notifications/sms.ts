/**
 * Sasyam AI — Critical SMS Alert Helper
 * Hardened in Phase 2E-4 to fail closed without simulated-success fallbacks,
 * enforce Phase 2E-1 explicit consent + destination suppressions, and route via Twilio adapter.
 */
import { db } from '@/lib/db';
import {
  buildSafeSmsAlertBody,
  getTwilioConfigStatus,
  sendTwilioSms,
  type TwilioHttpTransport,
} from '@/lib/notifications/twilio-sms-service';
import {
  getTextBeeConfigStatus,
  sendTextBeeSms,
  type TextBeeHttpTransport,
} from '@/lib/notifications/textbee-sms-service';
import { isDestinationSuppressed } from '@/lib/notifications/suppressions';
import { buildEffectivePreference } from '@/lib/notifications/recipient-resolver';
import { mapNotificationPreferenceRow, normalizeIndianPhone, severityMeetsMinimum } from '@/lib/notifications/validation';

export interface CriticalAlertPayload {
  farmerId: string;
  fieldId: string;
  fieldName: string;
  alertType:
    | 'MOISTURE_CRITICAL'
    | 'EXCESSIVE_MOISTURE'
    | 'SENSOR_FAILURE'
    | 'SENSOR_OFFLINE'
    | 'IRRIGATION_DELAYED'
    | 'EXECUTION_INTERRUPTED'
    | 'VALVE_MALFUNCTION'
    | 'PUMP_DRY_RUN';
  severity: 'CRITICAL' | 'WARNING' | 'INFO';
  moisturePct?: number;
  detail?: string;
}

export interface SmsDispatchResult {
  sent: boolean;
  status: 'SENT' | 'UNCONFIGURED' | 'RATE_LIMITED' | 'DISABLED' | 'IGNORED_SEVERITY' | 'FAILED' | 'SUBMISSION_UNKNOWN';
  providerMessageId?: string | null;
  errorCode?: string | null;
  trialRestriction?: boolean;
  reason?: string;
}

const DEBOUNCE_WINDOW_MS = 2 * 60 * 60 * 1000;

export async function dispatchCriticalSmsAlert(
  payload: CriticalAlertPayload,
  options: {
    transport?: TwilioHttpTransport;
    textBeeTransport?: TextBeeHttpTransport;
    idempotencyKey?: string;
  } = {}
): Promise<SmsDispatchResult> {
  if (payload.severity !== 'CRITICAL') {
    return {
      sent: false,
      status: 'IGNORED_SEVERITY',
      reason: 'SMS alerts via this endpoint are reserved for CRITICAL severity events.',
    };
  }

  try {
    const farmer = await db.get<{ phone: string; name: string }>(
      'SELECT phone, name FROM farmers WHERE id = ?',
      [payload.farmerId]
    );
    if (!farmer) {
      return {
        sent: false,
        status: 'FAILED',
        reason: 'Target farmer account not found.',
      };
    }

    const acctRow = await db.get<any>(
      'SELECT * FROM notification_channel_preferences WHERE farmer_id = ? AND field_id IS NULL',
      [payload.farmerId]
    );
    const fieldRow = await db.get<any>(
      'SELECT * FROM notification_channel_preferences WHERE farmer_id = ? AND field_id = ?',
      [payload.farmerId, payload.fieldId]
    );
    const effective = buildEffectivePreference(
      acctRow ? mapNotificationPreferenceRow(acctRow) : null,
      fieldRow ? mapNotificationPreferenceRow(fieldRow) : null
    );

    if (effective.smsOptedOutAt || !effective.smsEnabled || !effective.smsConsentAt) {
      return {
        sent: false,
        status: 'DISABLED',
        reason: effective.smsOptedOutAt
          ? 'Account has opted out of SMS alerts.'
          : 'Explicit SMS opt-in and consent are required in notification preferences.',
      };
    }

    if (!severityMeetsMinimum(payload.severity, effective.minimumSeverity)) {
      return {
        sent: false,
        status: 'IGNORED_SEVERITY',
        reason: `Severity ${payload.severity} is below minimum configured severity.`,
      };
    }

    const normalizedPhone = normalizeIndianPhone(farmer.phone);
    if (!normalizedPhone) {
      return {
        sent: false,
        status: 'FAILED',
        reason: 'No valid E.164 mobile number configured for account.',
      };
    }

    const supp = await isDestinationSuppressed('SMS', normalizedPhone);
    if (supp.suppressed) {
      return {
        sent: false,
        status: 'DISABLED',
        reason: 'Destination phone number is currently suppressed.',
      };
    }

    // 2-hour debounce window per field + alert_type against prior confirmed Twilio submissions
    const recentLog = await db.get<{ id: number; sent_at: string; status: string }>(
      `SELECT id, sent_at, status FROM sms_alerts_log
       WHERE field_id = ? AND alert_type = ? AND status = 'SENT'
       ORDER BY sent_at DESC LIMIT 1`,
      [payload.fieldId, payload.alertType]
    );

    if (recentLog?.sent_at) {
      const rawDate =
        recentLog.sent_at.endsWith('Z') || recentLog.sent_at.includes('+')
          ? recentLog.sent_at
          : recentLog.sent_at.replace(' ', 'T') + 'Z';
      const lastSentTime = new Date(rawDate).getTime();
      const elapsed = Date.now() - lastSentTime;
      if (!Number.isNaN(elapsed) && elapsed < DEBOUNCE_WINDOW_MS) {
        const remainingMin = Math.round((DEBOUNCE_WINDOW_MS - elapsed) / 60000);
        await db.run(
          `INSERT INTO sms_alerts_log (farmer_id, field_id, phone, alert_type, message, status, sent_at)
           VALUES (?, ?, '[REDACTED]', ?, ?, 'RATE_LIMITED', ?)`,
          [
            payload.farmerId,
            payload.fieldId,
            payload.alertType,
            `Suppressed within debounce window (${remainingMin}m remaining)`,
            new Date().toISOString(),
          ]
        );
        return {
          sent: false,
          status: 'RATE_LIMITED',
          reason: `Rate-limited: Alert sent within debounce window (${remainingMin} min remaining).`,
        };
      }
    }

    const textBeeConfig = getTextBeeConfigStatus();
    const twilioConfig = getTwilioConfigStatus();
    const useTextBee =
      Boolean(options.textBeeTransport) ||
      (textBeeConfig.configured && !options.transport);

    if (!useTextBee && !twilioConfig.configured) {
      return {
        sent: false,
        status: 'UNCONFIGURED',
        reason: 'SMS provider (TextBee / Twilio) is not configured on this server.',
      };
    }

    const smsBody = buildSafeSmsAlertBody(
      {
        alertType: payload.alertType,
        severity: payload.severity,
        title: payload.alertType.replace(/_/g, ' '),
        message:
          payload.alertType === 'MOISTURE_CRITICAL'
            ? `Soil moisture critical at ${payload.moisturePct ?? 'low'}%.`
            : payload.detail || 'Immediate operator attention required.',
      },
      payload.fieldName
    );

    const smsRes = useTextBee
      ? await sendTextBeeSms({
          toPhone: normalizedPhone,
          body: smsBody,
          idempotencyKey: options.idempotencyKey,
          transport: options.textBeeTransport,
        })
      : await sendTwilioSms({
          toPhone: normalizedPhone,
          body: smsBody,
          transport: options.transport,
        });

    const nowIso = new Date().toISOString();
    const auditStatus =
      smsRes.outcome === 'SENT'
        ? 'SENT'
        : smsRes.outcome === 'SUBMISSION_UNKNOWN'
          ? 'SUBMISSION_UNKNOWN'
          : 'FAILED';

    const providerTag = useTextBee ? 'TEXTBEE' : 'TWILIO';
    await db.run(
      `INSERT INTO sms_alerts_log (farmer_id, field_id, phone, alert_type, message, status, sent_at)
       VALUES (?, ?, '[REDACTED]', ?, ?, ?, ?)`,
      [
        payload.farmerId,
        payload.fieldId,
        payload.alertType,
        smsRes.outcome === 'SENT'
          ? `[${providerTag}:${smsRes.providerMessageId || 'ACCEPTED'}]`
          : smsRes.errorMessage,
        auditStatus,
        nowIso,
      ]
    );

    if (smsRes.outcome === 'SENT') {
      return {
        sent: true,
        status: 'SENT',
        providerMessageId: smsRes.providerMessageId,
      };
    }

    if (smsRes.outcome === 'SUBMISSION_UNKNOWN') {
      return {
        sent: false,
        status: 'SUBMISSION_UNKNOWN',
        errorCode: smsRes.errorCode,
        trialRestriction: false,
        reason: smsRes.userMessage || smsRes.errorMessage,
      };
    }

    return {
      sent: false,
      status: 'FAILED',
      errorCode: smsRes.errorCode,
      trialRestriction: Boolean('trialRestriction' in smsRes && smsRes.trialRestriction),
      reason: smsRes.userMessage || smsRes.errorMessage,
    };
  } catch (error: any) {
    console.error('[SMS Dispatch Error]:', error?.message || 'Unknown error');
    return {
      sent: false,
      status: 'FAILED',
      reason: 'SMS dispatch failed.',
    };
  }
}
