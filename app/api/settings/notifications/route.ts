import crypto from 'crypto';
import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { initDatabase } from '@/lib/db/init';
import { getAuthenticatedFarmer, getStrictlyAuthenticatedFarmer } from '@/lib/auth/farmer';
import { checkFieldAccess } from '@/lib/auth/rbac';
import { dispatchCriticalSmsAlert } from '@/lib/notifications/sms';
import {
  mapNotificationPreferenceRow,
  normalizeEmail,
  normalizeIndianPhone,
  validateNotificationPreferenceInput,
} from '@/lib/notifications/validation';
import { buildEffectivePreference } from '@/lib/notifications/recipient-resolver';
import { isDestinationSuppressed, maskContactAddress } from '@/lib/notifications/suppressions';
import { getTwilioConfigStatus } from '@/lib/notifications/twilio-sms-service';
import { getTextBeeConfigStatus } from '@/lib/notifications/textbee-sms-service';
import {
  buildSafeAlertEmail,
  getSendGridConfigStatus,
  sendSendGridEmail,
} from '@/lib/notifications/sendgrid-email-service';
import { getVapidStatus } from '@/lib/notifications/web-push-service';

export const dynamic = 'force-dynamic';

let dbInitialized = false;
async function ensureDb() {
  if (!dbInitialized) {
    await initDatabase();
    dbInitialized = true;
  }
}

function buildPreferenceScopeKey(farmerId: string, fieldId: string | null): string {
  return fieldId ? `farmer:${farmerId}:field:${fieldId}` : `farmer:${farmerId}:account`;
}

// GET /api/settings/notifications - Fetch farmer notification preferences & SMS audit history
export async function GET(req: NextRequest) {
  try {
    await ensureDb();
    const strictFarmer = await getStrictlyAuthenticatedFarmer(req);
    const farmer = strictFarmer ?? (await getAuthenticatedFarmer(req));
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    const { searchParams } = new URL(req.url);
    const fieldIdParam = searchParams.get('fieldId')?.trim() || null;

    if (fieldIdParam) {
      const access = await checkFieldAccess(farmer.id, fieldIdParam, 'VIEW');
      if (!access.allowed) {
        const status = access.error === 'Field not found' ? 404 : 403;
        return NextResponse.json({ success: false, error: access.error || 'Forbidden' }, { status });
      }
    }

    const settings = await db.get<any>(
      'SELECT * FROM farmer_settings WHERE farmer_id = ?',
      [farmer.id]
    );

    const recentLogs = await db.all(
      'SELECT * FROM sms_alerts_log WHERE farmer_id = ? ORDER BY sent_at DESC LIMIT 10',
      [farmer.id]
    );

    const accountPrefRow = await db.get<any>(
      'SELECT * FROM notification_channel_preferences WHERE farmer_id = ? AND field_id IS NULL',
      [farmer.id]
    );

    const fieldOverrideRows = await db.all<any>(
      'SELECT * FROM notification_channel_preferences WHERE farmer_id = ? AND field_id IS NOT NULL ORDER BY updated_at DESC',
      [farmer.id]
    );

    const requestedFieldPrefRow = fieldIdParam
      ? fieldOverrideRows.find((r) => r.field_id === fieldIdParam) ?? null
      : null;
    const accountPreferences = accountPrefRow ? mapNotificationPreferenceRow(accountPrefRow) : null;
    const fieldPreferences = requestedFieldPrefRow
      ? mapNotificationPreferenceRow(requestedFieldPrefRow)
      : null;
    const effectivePreferences = fieldIdParam
      ? buildEffectivePreference(accountPreferences, fieldPreferences)
      : buildEffectivePreference(accountPreferences, null);

    const normalizedPhone = normalizeIndianPhone(farmer.phone);
    const normalizedEmail = normalizeEmail(farmer.email);
    const [smsSupp, emailSupp] = await Promise.all([
      normalizedPhone ? isDestinationSuppressed('SMS', normalizedPhone) : Promise.resolve({ suppressed: false }),
      normalizedEmail ? isDestinationSuppressed('EMAIL', normalizedEmail) : Promise.resolve({ suppressed: false }),
    ]);

    const vapidStatus = getVapidStatus();
    const textBeeStatus = getTextBeeConfigStatus();
    const twilioStatus = getTwilioConfigStatus();
    const sendGridStatus = getSendGridConfigStatus();

    return NextResponse.json({
      success: true,
      data: {
        smsEnabled: effectivePreferences.smsEnabled,
        emailEnabled: effectivePreferences.emailEnabled,
        demoMode: settings ? settings.demo_mode === 1 : false,
        ttsMode: settings?.tts_mode || 'VOICE_ONLY',
        recentLogs: recentLogs || [],
        accountPreferences,
        fieldPreferences,
        effectivePreferences,
        fieldOverrides: fieldOverrideRows.map(mapNotificationPreferenceRow),
        providerStatus: {
          push: vapidStatus.configured,
          sms: textBeeStatus.configured || twilioStatus.configured,
          smsProvider: textBeeStatus.configured
            ? 'textbee'
            : twilioStatus.configured
              ? 'twilio'
              : 'none',
          email: sendGridStatus.configured,
        },
        suppressionStatus: {
          smsSuppressed: smsSupp.suppressed,
          emailSuppressed: emailSupp.suppressed,
        },
        contactSummary: {
          hasPhone: Boolean(normalizedPhone),
          maskedPhone: normalizedPhone ? maskContactAddress('SMS', normalizedPhone) : null,
          hasEmail: Boolean(normalizedEmail),
          maskedEmail: normalizedEmail ? maskContactAddress('EMAIL', normalizedEmail) : null,
        },
        authContext: {
          explicitSession: Boolean(strictFarmer),
          isDemoFallback: !strictFarmer,
        },
      },
    });
  } catch (error: any) {
    console.error('[/api/settings/notifications GET Error]:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

// POST /api/settings/notifications - Demo/TTS settings OR authenticated test SMS/Email triggers
export async function POST(req: NextRequest) {
  try {
    await ensureDb();

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON request body.' }, { status: 400 });
    }

    const {
      smsEnabled,
      smsPhone,
      smsCriticalOnly,
      demoMode,
      ttsMode,
      sendTestSms,
      sendTestEmail,
      testFieldId,
    } = body;

    // Send Test Email strictly requires an explicit authenticated farmer session (no demo fallback).
    const strictFarmer = Boolean(sendTestEmail)
      ? await getStrictlyAuthenticatedFarmer(req)
      : null;

    if (Boolean(sendTestEmail) && !strictFarmer) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Unauthorized: Sign in with your farmer account session before sending a test email (demo fallback is disabled for Send Test Email).',
        },
        { status: 401 }
      );
    }

    const farmer = strictFarmer ?? (await getAuthenticatedFarmer(req));
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    if (
      Boolean(sendTestEmail) &&
      ((body.farmerId !== undefined &&
        body.farmerId !== null &&
        String(body.farmerId) !== farmer.id) ||
        body.toEmail !== undefined ||
        body.email !== undefined ||
        body.recipientEmail !== undefined)
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Forbidden: Recipient override is not allowed; test emails only send to your authenticated account email.',
        },
        { status: 403 }
      );
    }

    if (
      smsEnabled !== undefined ||
      smsPhone !== undefined ||
      smsCriticalOnly !== undefined
    ) {
      return NextResponse.json(
        {
          success: false,
          error:
            'Legacy POST SMS overrides are disabled. Use PUT /api/settings/notifications with explicit consent.',
        },
        { status: 400 }
      );
    }

    if (sendTestSms || sendTestEmail) {
      let resolvedFieldId = 'ALL';
      let resolvedFieldName = 'Account Test';
      if (typeof testFieldId === 'string' && testFieldId.trim()) {
        const perm = await checkFieldAccess(farmer.id, testFieldId.trim(), 'OPERATE');
        if (!perm.allowed) {
          return NextResponse.json(
            { success: false, error: perm.error || 'Forbidden' },
            { status: perm.error === 'Field not found' ? 404 : 403 }
          );
        }
        const field = await db.get<{ id: string; name: string }>(
          'SELECT id, name FROM fields WHERE id = ?',
          [testFieldId.trim()]
        );
        if (!field) {
          return NextResponse.json({ success: false, error: 'Field not found' }, { status: 404 });
        }
        resolvedFieldId = field.id;
        resolvedFieldName = field.name;
      }

      if (sendTestSms) {
        const result = await dispatchCriticalSmsAlert({
          farmerId: farmer.id,
          fieldId: resolvedFieldId,
          fieldName: resolvedFieldName,
          alertType: 'MOISTURE_CRITICAL',
          severity: 'CRITICAL',
          moisturePct: 18.2,
        });

        const httpStatus =
          result.status === 'SENT'
            ? 200
            : result.status === 'UNCONFIGURED'
              ? 503
              : result.status === 'DISABLED' || result.status === 'IGNORED_SEVERITY'
                ? 400
                : result.trialRestriction
                  ? 422
                  : 502;

        return NextResponse.json(
          {
            success: result.sent,
            message: result.sent
              ? 'Test SMS accepted by Twilio (awaiting carrier delivery callback).'
              : result.reason || 'Test SMS failed.',
            status: result.status,
            errorCode: result.errorCode || null,
            trialRestriction: Boolean(result.trialRestriction),
            providerMessageId: result.providerMessageId || null,
          },
          { status: httpStatus }
        );
      }

      // Authenticated test Email flow (requires explicit consent, verified sender, non-suppressed email)
      const acctRow = await db.get<any>(
        'SELECT * FROM notification_channel_preferences WHERE farmer_id = ? AND field_id IS NULL',
        [farmer.id]
      );
      const fieldRow =
        resolvedFieldId !== 'ALL'
          ? await db.get<any>(
              'SELECT * FROM notification_channel_preferences WHERE farmer_id = ? AND field_id = ?',
              [farmer.id, resolvedFieldId]
            )
          : null;
      const effective = buildEffectivePreference(
        acctRow ? mapNotificationPreferenceRow(acctRow) : null,
        fieldRow ? mapNotificationPreferenceRow(fieldRow) : null
      );

      if (effective.emailOptedOutAt || !effective.emailEnabled || !effective.emailConsentAt) {
        return NextResponse.json(
          {
            success: false,
            error: effective.emailOptedOutAt
              ? 'Account has opted out of Email alerts.'
              : 'Explicit Email opt-in and consent are required before sending a test email.',
          },
          { status: 400 }
        );
      }

      const normalizedEmail = normalizeEmail(farmer.email);
      if (!normalizedEmail) {
        return NextResponse.json(
          { success: false, error: 'No valid email address configured on your account.' },
          { status: 400 }
        );
      }

      const emailSupp = await isDestinationSuppressed('EMAIL', normalizedEmail);
      if (emailSupp.suppressed) {
        return NextResponse.json(
          { success: false, error: 'Account email address is currently suppressed.' },
          { status: 400 }
        );
      }

      const sgStatus = getSendGridConfigStatus();
      if (!sgStatus.configured) {
        return NextResponse.json(
          { success: false, error: sgStatus.reason || 'SendGrid Email is not configured on this server.' },
          { status: 503 }
        );
      }

      const content = buildSafeAlertEmail({
        alert: {
          id: `TEST-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
          fieldId: resolvedFieldId,
          alertType: 'TEST_NOTIFICATION',
          severity: 'INFO',
          title: 'Sasyam AI Test Email Alert',
          message: 'SendGrid email alert delivery is active for your Sasyam AI account.',
        },
        fieldName: resolvedFieldName,
        principalType: 'FARMER',
        principalId: farmer.id,
      });

      const emailRes = await sendSendGridEmail({
        toEmail: normalizedEmail,
        subject: content.subject,
        textBody: content.textBody,
        htmlBody: content.htmlBody,
      });

      if (emailRes.outcome !== 'SENT') {
        return NextResponse.json(
          {
            success: false,
            error:
              emailRes.outcome === 'SUBMISSION_UNKNOWN'
                ? 'Email submission status is uncertain (timed out). Check webhook status.'
                : 'Email provider rejected or failed to accept the test notification.',
            status: emailRes.outcome,
          },
          { status: 502 }
        );
      }

      const maskedRecipient = maskContactAddress('EMAIL', normalizedEmail);
      return NextResponse.json({
        success: true,
        message: `Test Email accepted by SendGrid for ${maskedRecipient} (awaiting provider delivery event).`,
        status: 'SENT',
        maskedRecipient,
        providerMessageId: emailRes.providerMessageId,
      });
    }

    // 2. Upsert non-channel preferences (demoMode, ttsMode) safely
    const existing = await db.get<any>('SELECT * FROM farmer_settings WHERE farmer_id = ?', [
      farmer.id,
    ]);

    const existingSmsEnabled = existing ? Number(existing.sms_enabled || 0) : 0;
    const existingPhone = existing?.sms_phone || farmer.phone;
    const existingCritical = existing ? Number(existing.sms_critical_only || 1) : 1;
    const demoVal =
      demoMode !== undefined ? (demoMode ? 1 : 0) : existing ? Number(existing.demo_mode || 0) : 0;
    const ttsVal =
      ttsMode !== undefined
        ? String(ttsMode)
        : existing?.tts_mode || 'VOICE_ONLY';
    const nowIso = new Date().toISOString();

    if (existing) {
      await db.run(
        `UPDATE farmer_settings
         SET demo_mode = ?, tts_mode = ?, updated_at = ?
         WHERE farmer_id = ?`,
        [demoVal, ttsVal, nowIso, farmer.id]
      );
    } else {
      await db.run(
        `INSERT INTO farmer_settings (farmer_id, sms_enabled, sms_phone, sms_critical_only, demo_mode, tts_mode, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [farmer.id, existingSmsEnabled, existingPhone, existingCritical, demoVal, ttsVal, nowIso]
      );
    }

    return NextResponse.json({
      success: true,
      message: 'Settings updated successfully',
      data: {
        demoMode: demoVal === 1,
        ttsMode: ttsVal,
      },
    });
  } catch (error: any) {
    console.error('[/api/settings/notifications POST Error]:', error);
    return NextResponse.json({ success: false, error: 'Failed to update settings' }, { status: 500 });
  }
}

async function upsertChannelPreferences(req: NextRequest) {
  try {
    await ensureDb();
    const farmer = await getAuthenticatedFarmer(req);
    if (!farmer) {
      return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return NextResponse.json({ success: false, error: 'Invalid JSON request body.' }, { status: 400 });
    }

    if (
      body.farmerId !== undefined &&
      body.farmerId !== null &&
      String(body.farmerId) !== farmer.id
    ) {
      return NextResponse.json(
        { success: false, error: 'Forbidden: Users can only modify their own notification preferences.' },
        { status: 403 }
      );
    }

    const fieldId =
      typeof body.fieldId === 'string' && body.fieldId.trim()
        ? body.fieldId.trim()
        : null;

    if (fieldId) {
      const access = await checkFieldAccess(farmer.id, fieldId, 'VIEW');
      if (!access.allowed) {
        const status = access.error === 'Field not found' ? 404 : 403;
        return NextResponse.json({ success: false, error: access.error || 'Forbidden' }, { status });
      }
    }

    const scopeKey = buildPreferenceScopeKey(farmer.id, fieldId);
    const existingRow = await db.get<any>(
      'SELECT * FROM notification_channel_preferences WHERE scope_key = ?',
      [scopeKey]
    );
    const existingPref = existingRow ? mapNotificationPreferenceRow(existingRow) : null;

    const accountPrefRow = fieldId
      ? await db.get<any>(
          'SELECT * FROM notification_channel_preferences WHERE farmer_id = ? AND field_id IS NULL',
          [farmer.id]
        )
      : null;
    const accountPreference = accountPrefRow ? mapNotificationPreferenceRow(accountPrefRow) : null;

    const nowIso = new Date().toISOString();
    const validation = validateNotificationPreferenceInput(body, existingPref, {
      isFieldOverride: Boolean(fieldId),
      accountPreference,
      nowIso,
    });
    if (!validation.valid || !validation.normalized) {
      return NextResponse.json(
        { success: false, error: validation.errors.join(' ') },
        { status: validation.conflict ? 409 : 400 }
      );
    }

    const n = validation.normalized;
    const toNullableBool = (val: boolean | null) => (val === null ? null : db.toBool(val));

    if (existingRow) {
      await db.run(
        `UPDATE notification_channel_preferences
            SET push_enabled = ?,
                sms_enabled = ?,
                email_enabled = ?,
                minimum_severity = ?,
                daily_summary_enabled = ?,
                quiet_hours_enabled = ?,
                quiet_hours_start = ?,
                quiet_hours_end = ?,
                timezone = ?,
                sms_consent_at = ?,
                email_consent_at = ?,
                push_consent_at = ?,
                sms_opted_out_at = ?,
                email_opted_out_at = ?,
                push_opted_out_at = ?,
                updated_at = ?
          WHERE scope_key = ?`,
        [
          toNullableBool(n.pushEnabled),
          toNullableBool(n.smsEnabled),
          toNullableBool(n.emailEnabled),
          n.minimumSeverity,
          toNullableBool(n.dailySummaryEnabled),
          toNullableBool(n.quietHoursEnabled),
          n.quietHoursStart,
          n.quietHoursEnd,
          n.timezone,
          n.smsConsentAt,
          n.emailConsentAt,
          n.pushConsentAt,
          n.smsOptedOutAt,
          n.emailOptedOutAt,
          n.pushOptedOutAt,
          nowIso,
          scopeKey,
        ]
      );
    } else {
      const prefId = `npref-${Date.now()}-${crypto.randomBytes(4).toString('hex')}`;
      await db.run(
        `INSERT INTO notification_channel_preferences (
          id, farmer_id, field_id, principal_type, principal_id, scope_key,
          push_enabled, sms_enabled, email_enabled, minimum_severity, daily_summary_enabled,
          quiet_hours_enabled, quiet_hours_start, quiet_hours_end, timezone,
          sms_consent_at, email_consent_at, push_consent_at, sms_opted_out_at, email_opted_out_at, push_opted_out_at,
          created_at, updated_at
        ) VALUES (?, ?, ?, 'FARMER', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          prefId,
          farmer.id,
          fieldId,
          farmer.id,
          scopeKey,
          toNullableBool(n.pushEnabled),
          toNullableBool(n.smsEnabled),
          toNullableBool(n.emailEnabled),
          n.minimumSeverity,
          toNullableBool(n.dailySummaryEnabled),
          toNullableBool(n.quietHoursEnabled),
          n.quietHoursStart,
          n.quietHoursEnd,
          n.timezone,
          n.smsConsentAt,
          n.emailConsentAt,
          n.pushConsentAt,
          n.smsOptedOutAt,
          n.emailOptedOutAt,
          n.pushOptedOutAt,
          nowIso,
          nowIso,
        ]
      );
    }

    const updatedRow = await db.get<any>(
      'SELECT * FROM notification_channel_preferences WHERE scope_key = ?',
      [scopeKey]
    );

    return NextResponse.json({
      success: true,
      scope: fieldId ? 'FIELD' : 'ACCOUNT',
      preferences: updatedRow ? mapNotificationPreferenceRow(updatedRow) : null,
    });
  } catch (error: any) {
    console.error('[/api/settings/notifications PUT Error]:', error);
    return NextResponse.json({ success: false, error: error.message }, { status: 500 });
  }
}

export async function PUT(req: NextRequest) {
  return upsertChannelPreferences(req);
}

export async function PATCH(req: NextRequest) {
  return upsertChannelPreferences(req);
}
