'use client';

import React, { useCallback, useEffect, useState } from 'react';

interface FieldOption {
  id: string;
  name: string;
}

interface ChannelPreferencesCardProps {
  fields: FieldOption[];
  onToast?: (message: string, type: 'success' | 'info' | 'error') => void;
}

type AlertSeverityOption = 'INFO' | 'WARNING' | 'CRITICAL';

const COMMON_TIMEZONES = [
  'Asia/Kolkata',
  'UTC',
  'Asia/Dubai',
  'Asia/Singapore',
  'Europe/London',
  'America/New_York',
  'America/Los_Angeles',
];

export default function ChannelPreferencesCard({ fields, onToast }: ChannelPreferencesCardProps) {
  const [selectedScope, setSelectedScope] = useState<string>('ACCOUNT');
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [testingChannel, setTestingChannel] = useState<'sms' | 'email' | null>(null);

  const [providerStatus, setProviderStatus] = useState({ push: false, sms: false, email: false });
  const [suppressionStatus, setSuppressionStatus] = useState({ smsSuppressed: false, emailSuppressed: false });
  const [contactSummary, setContactSummary] = useState<{
    hasPhone: boolean;
    maskedPhone: string | null;
    hasEmail: boolean;
    maskedEmail: string | null;
  }>({ hasPhone: false, maskedPhone: null, hasEmail: false, maskedEmail: null });
  const [authContext, setAuthContext] = useState<{
    explicitSession: boolean;
    isDemoFallback: boolean;
  }>({ explicitSession: true, isDemoFallback: false });

  const [accountOptOutSmsAt, setAccountOptOutSmsAt] = useState<string | null>(null);
  const [accountOptOutEmailAt, setAccountOptOutEmailAt] = useState<string | null>(null);
  const [hasExistingSmsConsent, setHasExistingSmsConsent] = useState<boolean>(false);
  const [hasExistingEmailConsent, setHasExistingEmailConsent] = useState<boolean>(false);

  // Form values for current scope
  const [smsMode, setSmsMode] = useState<'INHERIT' | 'ENABLED' | 'DISABLED'>('DISABLED');
  const [smsConsentChecked, setSmsConsentChecked] = useState<boolean>(false);
  const [emailMode, setEmailMode] = useState<'INHERIT' | 'ENABLED' | 'DISABLED'>('DISABLED');
  const [emailConsentChecked, setEmailConsentChecked] = useState<boolean>(false);
  const [minimumSeverity, setMinimumSeverity] = useState<AlertSeverityOption | 'INHERIT'>('WARNING');
  const [quietHoursMode, setQuietHoursMode] = useState<'INHERIT' | 'ENABLED' | 'DISABLED'>('DISABLED');
  const [quietHoursStart, setQuietHoursStart] = useState<string>('22:00');
  const [quietHoursEnd, setQuietHoursEnd] = useState<string>('06:00');
  const [timezone, setTimezone] = useState<string>('Asia/Kolkata');
  const [statusFeedback, setStatusFeedback] = useState<string | null>(null);
  const [smsTrialNotice, setSmsTrialNotice] = useState<string | null>(null);

  const notify = useCallback(
    (msg: string, type: 'success' | 'info' | 'error') => {
      if (onToast) onToast(msg, type);
    },
    [onToast]
  );

  const loadPreferences = useCallback(async (scope: string) => {
    setLoading(true);
    setStatusFeedback(null);
    try {
      const url =
        scope === 'ACCOUNT'
          ? '/api/settings/notifications'
          : `/api/settings/notifications?fieldId=${encodeURIComponent(scope)}`;
      const res = await fetch(url);
      const json = await res.json();
      if (!res.ok || !json.success || !json.data) {
        throw new Error(json.error || 'Failed to load notification preferences');
      }

      const d = json.data;
      setProviderStatus(d.providerStatus || { push: false, sms: false, email: false });
      setSuppressionStatus(d.suppressionStatus || { smsSuppressed: false, emailSuppressed: false });
      setContactSummary(
        d.contactSummary || {
          hasPhone: false,
          maskedPhone: null,
          hasEmail: false,
          maskedEmail: null,
        }
      );
      setAuthContext(
        d.authContext || {
          explicitSession: true,
          isDemoFallback: false,
        }
      );

      const latestSmsLog = Array.isArray(d.recentLogs) ? d.recentLogs[0] : null;
      if (
        latestSmsLog?.status === 'FAILED' &&
        typeof latestSmsLog?.message === 'string' &&
        /TWILIO_(572002|21408|21608)/.test(latestSmsLog.message)
      ) {
        setSmsTrialNotice(
          'The current Twilio Trial account cannot send SMS to this destination or use this sender-recipient combination. Email and Web Push remain independent and unaffected.'
        );
      } else if (latestSmsLog?.status === 'SENT') {
        setSmsTrialNotice(null);
      }

      const acct = d.accountPreferences;
      const fld = d.fieldPreferences;

      setAccountOptOutSmsAt(acct?.smsOptedOutAt || null);
      setAccountOptOutEmailAt(acct?.emailOptedOutAt || null);
      setHasExistingSmsConsent(Boolean(acct?.smsConsentAt && !acct?.smsOptedOutAt));
      setHasExistingEmailConsent(Boolean(acct?.emailConsentAt && !acct?.emailOptedOutAt));

      if (scope === 'ACCOUNT') {
        setSmsMode(acct?.smsEnabled ? 'ENABLED' : 'DISABLED');
        setSmsConsentChecked(Boolean(acct?.smsConsentAt && !acct?.smsOptedOutAt));
        setEmailMode(acct?.emailEnabled ? 'ENABLED' : 'DISABLED');
        setEmailConsentChecked(Boolean(acct?.emailConsentAt && !acct?.emailOptedOutAt));
        setMinimumSeverity((acct?.minimumSeverity as AlertSeverityOption) || 'WARNING');
        setQuietHoursMode(acct?.quietHoursEnabled ? 'ENABLED' : 'DISABLED');
        setQuietHoursStart(acct?.quietHoursStart || '22:00');
        setQuietHoursEnd(acct?.quietHoursEnd || '06:00');
        setTimezone(acct?.timezone || 'Asia/Kolkata');
      } else {
        setSmsMode(
          fld?.smsEnabled === null || fld?.smsEnabled === undefined
            ? 'INHERIT'
            : fld.smsEnabled
              ? 'ENABLED'
              : 'DISABLED'
        );
        setSmsConsentChecked(Boolean(fld?.smsConsentAt || (acct?.smsConsentAt && !acct?.smsOptedOutAt)));
        setEmailMode(
          fld?.emailEnabled === null || fld?.emailEnabled === undefined
            ? 'INHERIT'
            : fld.emailEnabled
              ? 'ENABLED'
              : 'DISABLED'
        );
        setEmailConsentChecked(
          Boolean(fld?.emailConsentAt || (acct?.emailConsentAt && !acct?.emailOptedOutAt))
        );
        setMinimumSeverity((fld?.minimumSeverity as AlertSeverityOption) || 'INHERIT');
        setQuietHoursMode(
          fld?.quietHoursEnabled === null || fld?.quietHoursEnabled === undefined
            ? 'INHERIT'
            : fld.quietHoursEnabled
              ? 'ENABLED'
              : 'DISABLED'
        );
        setQuietHoursStart(fld?.quietHoursStart || acct?.quietHoursStart || '22:00');
        setQuietHoursEnd(fld?.quietHoursEnd || acct?.quietHoursEnd || '06:00');
        setTimezone(fld?.timezone || acct?.timezone || 'Asia/Kolkata');
      }
    } catch (err: any) {
      setStatusFeedback(err?.message || 'Unable to load SMS and Email preferences.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPreferences(selectedScope);
  }, [selectedScope, loadPreferences]);

  const handleSavePreferences = async () => {
    setSaving(true);
    setStatusFeedback(null);
    try {
      const isField = selectedScope !== 'ACCOUNT';
      const payload: Record<string, unknown> = {};
      if (isField) payload.fieldId = selectedScope;

      if (smsMode === 'INHERIT' && isField) {
        payload.smsEnabled = null;
      } else if (smsMode === 'ENABLED') {
        payload.smsEnabled = true;
        if (smsConsentChecked || (!hasExistingSmsConsent && smsConsentChecked)) {
          payload.smsConsent = true;
        }
      } else {
        payload.smsEnabled = false;
      }

      if (emailMode === 'INHERIT' && isField) {
        payload.emailEnabled = null;
      } else if (emailMode === 'ENABLED') {
        payload.emailEnabled = true;
        if (emailConsentChecked || (!hasExistingEmailConsent && emailConsentChecked)) {
          payload.emailConsent = true;
        }
      } else {
        payload.emailEnabled = false;
      }

      if (isField && minimumSeverity === 'INHERIT') {
        payload.minimumSeverity = null;
      } else if (minimumSeverity !== 'INHERIT') {
        payload.minimumSeverity = minimumSeverity;
      }

      if (isField && quietHoursMode === 'INHERIT') {
        payload.quietHoursEnabled = null;
      } else if (quietHoursMode === 'ENABLED') {
        payload.quietHoursEnabled = true;
        payload.quietHoursStart = quietHoursStart;
        payload.quietHoursEnd = quietHoursEnd;
      } else {
        payload.quietHoursEnabled = false;
      }

      payload.timezone = timezone;

      const res = await fetch('/api/settings/notifications', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to save notification preferences');
      }

      setStatusFeedback('SMS & Email notification preferences saved cleanly.');
      notify('SMS & Email alert preferences saved.', 'success');
      await loadPreferences(selectedScope);
    } catch (err: any) {
      const msg = err?.message || 'Unable to save preferences.';
      setStatusFeedback(msg);
      notify(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleAccountOptOut = async (channel: 'SMS' | 'EMAIL') => {
    setSaving(true);
    setStatusFeedback(null);
    try {
      const payload = channel === 'SMS' ? { optOutSms: true } : { optOutEmail: true };
      const res = await fetch('/api/settings/notifications', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || `Failed to opt out of ${channel}`);
      }
      setStatusFeedback(`Account-wide ${channel} opt-out recorded.`);
      notify(`Account-wide ${channel} alerts opted out.`, 'info');
      await loadPreferences(selectedScope);
    } catch (err: any) {
      notify(err?.message || 'Failed to record opt-out.', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleSendTest = async (channel: 'sms' | 'email') => {
    setTestingChannel(channel);
    setStatusFeedback(null);
    try {
      const payload: Record<string, unknown> =
        channel === 'sms' ? { sendTestSms: true } : { sendTestEmail: true };
      if (selectedScope !== 'ACCOUNT') {
        payload.testFieldId = selectedScope;
      }
      const res = await fetch('/api/settings/notifications', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        if (channel === 'sms' && (json.trialRestriction || json.errorCode === 'TWILIO_572002')) {
          setSmsTrialNotice(
            json.message ||
              'The current Twilio Trial account cannot send SMS to this destination or use this sender-recipient combination.'
          );
        }
        throw new Error(json.error || json.message || `Test ${channel.toUpperCase()} failed`);
      }
      if (channel === 'sms') {
        setSmsTrialNotice(null);
      }
      const feedbackMessage =
        channel === 'email' && json.maskedRecipient && typeof json.message === 'string' && !json.message.includes(json.maskedRecipient)
          ? `${json.message} (${json.maskedRecipient})`
          : json.message;
      setStatusFeedback(feedbackMessage);
      notify(feedbackMessage, 'success');
    } catch (err: any) {
      const msg = err?.message || `Test ${channel.toUpperCase()} failed.`;
      setStatusFeedback(msg);
      notify(msg, 'error');
    } finally {
      setTestingChannel(null);
    }
  };

  return (
    <div className="border border-line rounded-panel p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-line">
        <div>
          <h3 className="font-display text-lg font-semibold text-ink flex items-center gap-2">
            <span>✉️</span>
            <span>SMS &amp; Email Alert Preferences</span>
          </h3>
          <p className="text-xs text-muted mt-0.5">
            Configure explicit SMS (Twilio) and Email (SendGrid) alert consent, severity threshold, and local quiet hours.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded-pill border border-line bg-bg px-2.5 py-0.5 text-[10px] font-mono font-bold uppercase tracking-wider text-muted">
            SMS: {providerStatus.sms ? 'Provider Configured' : 'Unconfigured (Disabled)'}
          </span>
          <span className="inline-flex items-center rounded-pill border border-line bg-bg px-2.5 py-0.5 text-[10px] font-mono font-bold uppercase tracking-wider text-muted">
            Email: {providerStatus.email ? 'Provider Configured' : 'Unconfigured (Disabled)'}
          </span>
        </div>
      </div>

      {/* Scope Selector */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs bg-bg border border-line rounded-lg p-3">
        <div>
          <p className="font-semibold text-ink">Preference Scope</p>
          <p className="text-[11px] text-muted">
            Field overrides inherit unset values from your Account defaults, except authoritative account opt-outs.
          </p>
        </div>
        <select
          value={selectedScope}
          onChange={(e) => setSelectedScope(e.target.value)}
          className="border border-line rounded-lg px-3 py-1.5 bg-white text-ink font-medium"
        >
          <option value="ACCOUNT">Account Defaults (All Fields)</option>
          {fields.map((f) => (
            <option key={f.id} value={f.id}>
              Field Override: {f.name}
            </option>
          ))}
        </select>
      </div>

      {/* Account Contacts & Suppression Warnings */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
        {/* SMS Panel */}
        <div className="border border-line rounded-lg p-4 space-y-3 bg-bg">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-ink">📱 Twilio SMS Notifications</span>
            <span className="font-mono text-[11px] text-muted">
              {contactSummary.maskedPhone || 'No valid phone'}
            </span>
          </div>

          {!providerStatus.sms && (
            <p className="text-[11px] text-muted border border-line rounded p-2 bg-white">
              SMS delivery is disabled until Twilio credentials and sender are configured on the server.
            </p>
          )}

          {accountOptOutSmsAt && (
            <p className="text-[11px] text-amber-800 border border-amber-300 rounded p-2 bg-amber-50">
              Account-wide SMS opt-out is active across all fields. Re-consent at Account scope to re-enable.
            </p>
          )}

          {suppressionStatus.smsSuppressed && (
            <p className="text-[11px] text-amber-800 border border-amber-300 rounded p-2 bg-amber-50">
              Your mobile number is currently suppressed (STOP / carrier opt-out).
            </p>
          )}

          {smsTrialNotice && (
            <p className="text-[11px] text-amber-800 border border-amber-300 rounded p-2 bg-amber-50">
              {smsTrialNotice}
            </p>
          )}

          <div className="space-y-2">
            <label className="block text-[11px] font-mono uppercase text-muted">SMS Status</label>
            <select
              value={smsMode}
              onChange={(e) => setSmsMode(e.target.value as 'INHERIT' | 'ENABLED' | 'DISABLED')}
              disabled={loading || saving}
              className="w-full border border-line rounded-lg px-3 py-1.5 bg-white text-ink"
            >
              {selectedScope !== 'ACCOUNT' && <option value="INHERIT">Inherit Account Default</option>}
              <option value="DISABLED">Disabled</option>
              <option value="ENABLED">Enabled</option>
            </select>

            {smsMode === 'ENABLED' && (
              <label className="flex items-start gap-2 text-[11px] text-ink cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={smsConsentChecked}
                  onChange={(e) => setSmsConsentChecked(e.target.checked)}
                  className="mt-0.5 accent-sage"
                />
                <span>
                  I explicitly consent to receive Sasyam AI irrigation SMS alerts on my registered number (reply STOP anytime).
                </span>
              </label>
            )}
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={() => handleAccountOptOut('SMS')}
              disabled={loading || saving}
              className="px-3 py-1.5 rounded-pill border border-line text-[11px] font-semibold text-ink hover:bg-white disabled:opacity-45"
            >
              Opt Out Account SMS
            </button>
            <button
              type="button"
              onClick={() => handleSendTest('sms')}
              disabled={
                loading ||
                saving ||
                testingChannel !== null ||
                !providerStatus.sms ||
                !contactSummary.hasPhone ||
                Boolean(accountOptOutSmsAt) ||
                suppressionStatus.smsSuppressed
              }
              className="px-3 py-1.5 rounded-pill border border-line text-[11px] font-semibold text-ink hover:bg-white disabled:opacity-45"
            >
              {testingChannel === 'sms' ? 'Sending Test SMS…' : 'Send Test SMS'}
            </button>
          </div>
        </div>

        {/* Email Panel */}
        <div className="border border-line rounded-lg p-4 space-y-3 bg-bg">
          <div className="flex items-center justify-between">
            <span className="font-semibold text-ink">📧 SendGrid Email Notifications</span>
            <span className="font-mono text-[11px] text-muted">
              {contactSummary.maskedEmail || 'No valid email'}
            </span>
          </div>

          {!providerStatus.email && (
            <p className="text-[11px] text-muted border border-line rounded p-2 bg-white">
              Email delivery is disabled until SendGrid API key and verified sender are configured on the server.
            </p>
          )}

          {authContext.isDemoFallback && (
            <p className="text-[11px] text-amber-800 border border-amber-300 rounded p-2 bg-amber-50">
              Demo fallback active ({contactSummary.maskedEmail || 'no email'}).{' '}
              <a href="/login" className="underline font-semibold">
                Sign in with your farmer account
              </a>{' '}
              before using Send Test Email.
            </p>
          )}

          {authContext.explicitSession && contactSummary.hasEmail && contactSummary.maskedEmail && (
            <p className="text-[11px] text-muted">
              Verified test recipient:{' '}
              <span className="font-mono font-semibold text-ink">{contactSummary.maskedEmail}</span>
            </p>
          )}

          {accountOptOutEmailAt && (
            <p className="text-[11px] text-amber-800 border border-amber-300 rounded p-2 bg-amber-50">
              Account-wide Email opt-out is active across all fields. Re-consent at Account scope to re-enable.
            </p>
          )}

          {suppressionStatus.emailSuppressed && (
            <p className="text-[11px] text-amber-800 border border-amber-300 rounded p-2 bg-amber-50">
              Your email address is suppressed due to a prior bounce, spam complaint, or unsubscribe.
            </p>
          )}

          <div className="space-y-2">
            <label className="block text-[11px] font-mono uppercase text-muted">Email Status</label>
            <select
              value={emailMode}
              onChange={(e) => setEmailMode(e.target.value as 'INHERIT' | 'ENABLED' | 'DISABLED')}
              disabled={loading || saving}
              className="w-full border border-line rounded-lg px-3 py-1.5 bg-white text-ink"
            >
              {selectedScope !== 'ACCOUNT' && <option value="INHERIT">Inherit Account Default</option>}
              <option value="DISABLED">Disabled</option>
              <option value="ENABLED">Enabled</option>
            </select>

            {emailMode === 'ENABLED' && (
              <label className="flex items-start gap-2 text-[11px] text-ink cursor-pointer pt-1">
                <input
                  type="checkbox"
                  checked={emailConsentChecked}
                  onChange={(e) => setEmailConsentChecked(e.target.checked)}
                  className="mt-0.5 accent-sage"
                />
                <span>
                  I explicitly consent to receive Sasyam AI field alert emails at my registered email address.
                </span>
              </label>
            )}
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              type="button"
              onClick={() => handleAccountOptOut('EMAIL')}
              disabled={loading || saving}
              className="px-3 py-1.5 rounded-pill border border-line text-[11px] font-semibold text-ink hover:bg-white disabled:opacity-45"
            >
              Opt Out Account Email
            </button>
            <button
              type="button"
              onClick={() => handleSendTest('email')}
              disabled={
                loading ||
                saving ||
                testingChannel !== null ||
                !providerStatus.email ||
                !contactSummary.hasEmail ||
                Boolean(accountOptOutEmailAt) ||
                suppressionStatus.emailSuppressed
              }
              className="px-3 py-1.5 rounded-pill border border-line text-[11px] font-semibold text-ink hover:bg-white disabled:opacity-45"
            >
              {testingChannel === 'email' ? 'Sending Test Email…' : 'Send Test Email'}
            </button>
          </div>
        </div>
      </div>

      {/* Severity, Quiet Hours, and Timezone Controls */}
      <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 text-xs border border-line rounded-lg p-4 bg-bg">
        <div>
          <label className="block text-[11px] font-mono uppercase text-muted mb-1">
            Min Alert Severity
          </label>
          <select
            value={minimumSeverity}
            onChange={(e) => setMinimumSeverity(e.target.value as AlertSeverityOption | 'INHERIT')}
            disabled={loading || saving}
            className="w-full border border-line rounded-lg px-2.5 py-1.5 bg-white text-ink"
          >
            {selectedScope !== 'ACCOUNT' && <option value="INHERIT">Inherit Account Default</option>}
            <option value="CRITICAL">CRITICAL Only</option>
            <option value="WARNING">WARNING &amp; CRITICAL</option>
            <option value="INFO">All (INFO, WARNING, CRITICAL)</option>
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-mono uppercase text-muted mb-1">
            Quiet Hours
          </label>
          <select
            value={quietHoursMode}
            onChange={(e) => setQuietHoursMode(e.target.value as 'INHERIT' | 'ENABLED' | 'DISABLED')}
            disabled={loading || saving}
            className="w-full border border-line rounded-lg px-2.5 py-1.5 bg-white text-ink"
          >
            {selectedScope !== 'ACCOUNT' && <option value="INHERIT">Inherit Account Default</option>}
            <option value="DISABLED">Disabled (24/7)</option>
            <option value="ENABLED">Enabled</option>
          </select>
        </div>

        <div>
          <label className="block text-[11px] font-mono uppercase text-muted mb-1">
            Quiet Window (24h)
          </label>
          <div className="flex items-center gap-1.5">
            <input
              type="time"
              value={quietHoursStart}
              onChange={(e) => setQuietHoursStart(e.target.value)}
              disabled={quietHoursMode !== 'ENABLED' || loading || saving}
              className="w-full border border-line rounded-lg px-2 py-1 bg-white text-ink disabled:opacity-50"
            />
            <span className="text-muted">to</span>
            <input
              type="time"
              value={quietHoursEnd}
              onChange={(e) => setQuietHoursEnd(e.target.value)}
              disabled={quietHoursMode !== 'ENABLED' || loading || saving}
              className="w-full border border-line rounded-lg px-2 py-1 bg-white text-ink disabled:opacity-50"
            />
          </div>
        </div>

        <div>
          <label className="block text-[11px] font-mono uppercase text-muted mb-1">
            IANA Timezone
          </label>
          <select
            value={COMMON_TIMEZONES.includes(timezone) ? timezone : 'Asia/Kolkata'}
            onChange={(e) => setTimezone(e.target.value)}
            disabled={loading || saving}
            className="w-full border border-line rounded-lg px-2.5 py-1.5 bg-white text-ink"
          >
            {COMMON_TIMEZONES.map((tz) => (
              <option key={tz} value={tz}>
                {tz}
              </option>
            ))}
          </select>
        </div>
      </div>

      {statusFeedback && (
        <div className="border border-line rounded-lg p-3 bg-bg text-xs text-ink">
          {statusFeedback}
        </div>
      )}

      <div className="flex justify-end">
        <button
          type="button"
          onClick={handleSavePreferences}
          disabled={loading || saving}
          className="px-5 py-2 rounded-pill text-xs font-semibold bg-ink text-on-dark hover:opacity-90 disabled:opacity-45 transition-all shadow-xs"
        >
          {saving ? 'Saving Preferences…' : 'Save SMS, Email & Quiet-Hours Preferences'}
        </button>
      </div>
    </div>
  );
}
