'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { estimateSmsSegments } from '@/lib/notifications/language';

interface CustomDeliveryItem {
  id: string;
  status: string;
  providerStatus: string | null;
  smsBatchId: string | null;
  lastError: string | null;
  createdAt: string;
  sentAt: string | null;
  deliveredAt: string | null;
  failedAt: string | null;
  recipientMasked: string | null;
}

interface AdminContext {
  authorized: boolean;
  textbeeConfigured: boolean;
  recipientLocked: boolean;
  recipientConfigured: boolean;
  recipientMasked: string | null;
  smsConsentGranted: boolean;
  smsConsentReason: string | null;
  suppressed: boolean;
  recentDeliveries: CustomDeliveryItem[];
}

interface AdminCustomSmsComposerProps {
  onToast?: (message: string, type: 'success' | 'info' | 'error') => void;
}

export default function AdminCustomSmsComposer({ onToast }: AdminCustomSmsComposerProps) {
  const [context, setContext] = useState<AdminContext | null>(null);
  const [loading, setLoading] = useState(true);
  const [message, setMessage] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [sending, setSending] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<{
    status: string;
    smsBatchId: string | null;
    recipientMasked: string | null;
  } | null>(null);

  const loadContext = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch('/api/notifications/sms/custom', { cache: 'no-store' });
      if (res.status === 401 || res.status === 403) {
        setContext(null);
        return;
      }
      const data = await res.json();
      if (res.ok && data?.success) {
        setContext(data as AdminContext);
      }
    } catch {
      setContext(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadContext();
  }, [loadContext]);

  const trimmedMessage = useMemo(() => message.trim(), [message]);
  const segmentation = useMemo(() => estimateSmsSegments(trimmedMessage), [trimmedMessage]);

  if (loading || !context || !context.authorized) {
    return null;
  }

  const canSend =
    Boolean(trimmedMessage) &&
    confirmed &&
    context.textbeeConfigured &&
    context.recipientConfigured &&
    context.smsConsentGranted &&
    !context.suppressed &&
    segmentation.characterCount <= 640 &&
    !sending;

  const handleSend = async () => {
    if (!canSend) return;
    setSending(true);
    setErrorMessage(null);
    setLastResult(null);

    try {
      const idempotencyKey =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `custom-${Date.now()}`;

      const res = await fetch('/api/notifications/sms/custom', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({
          message: trimmedMessage,
          confirmed,
          idempotencyKey,
        }),
      });
      const data = await res.json();
      if (!res.ok || !data?.success) {
        const errText = data?.error || 'Failed to send custom SMS.';
        setErrorMessage(errText);
        onToast?.(errText, 'error');
        return;
      }

      setLastResult({
        status: data.status || 'SENT',
        smsBatchId: data.smsBatchId || null,
        recipientMasked: data.recipientMasked || context.recipientMasked,
      });
      setMessage('');
      setConfirmed(false);
      onToast?.('Custom SMS submitted to TextBee for authorized admin recipient.', 'success');
      await loadContext();
    } catch {
      const errText = 'Network error while submitting custom SMS.';
      setErrorMessage(errText);
      onToast?.(errText, 'error');
    } finally {
      setSending(false);
    }
  };

  return (
    <section className="rounded-[12px] border border-line bg-white p-5 shadow-xs space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">Administrator Custom SMS Composer</h3>
          <p className="text-xs text-muted">
            Send a one-off custom SMS via TextBee. Strictly locked to the configured administrator test phone.
          </p>
        </div>
        <span className="rounded-pill border border-line bg-bg px-3 py-1 text-[11px] font-medium text-ink">
          Admin Only · Single Recipient
        </span>
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="rounded-[10px] border border-line bg-bg p-3 text-xs">
          <p className="font-semibold text-ink">Authorized Recipient (Locked)</p>
          <p className="mt-1 font-mono text-ink">
            {context.recipientConfigured
              ? context.recipientMasked || 'Configured Admin Phone'
              : 'ADMIN_TEST_PHONE not configured'}
          </p>
          <p className="mt-1 text-[11px] text-muted">
            Bulk messaging and arbitrary farmer recipients are disabled.
          </p>
        </div>
        <div className="rounded-[10px] border border-line bg-bg p-3 text-xs space-y-1">
          <p className="font-semibold text-ink">Delivery &amp; Consent Guards</p>
          <p className="text-[11px] text-muted">
            TextBee Gateway: <strong className="text-ink">{context.textbeeConfigured ? 'Ready' : 'Not configured'}</strong>
          </p>
          <p className="text-[11px] text-muted">
            SMS Consent: <strong className="text-ink">{context.smsConsentGranted ? 'Granted' : context.smsConsentReason || 'Blocked'}</strong>
          </p>
          <p className="text-[11px] text-muted">
            Suppression Status: <strong className="text-ink">{context.suppressed ? 'Suppressed (Blocked)' : 'Clear'}</strong>
          </p>
        </div>
      </div>

      {errorMessage && (
        <div className="rounded-[8px] border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-800">
          {errorMessage}
        </div>
      )}

      {lastResult && (
        <div className="rounded-[8px] border border-sage/40 bg-sage/10 px-3 py-2 text-xs text-ink">
          <strong>Submitted:</strong> Status {lastResult.status} · Batch ID{' '}
          <span className="font-mono">{lastResult.smsBatchId || 'N/A'}</span> · Recipient{' '}
          <span className="font-mono">{lastResult.recipientMasked || 'Admin Phone'}</span>
        </div>
      )}

      <div className="space-y-2">
        <label className="block text-xs font-medium text-ink">
          Custom SMS Message
          <textarea
            rows={4}
            maxLength={640}
            value={message}
            onChange={(e) => {
              setMessage(e.target.value);
              setConfirmed(false);
            }}
            placeholder="Enter custom SMS message for the authorized admin test phone..."
            className="mt-1 w-full resize-y rounded-[8px] border border-line bg-white px-3 py-2 text-xs text-ink"
          />
        </label>

        <div className="flex flex-wrap gap-3 rounded-[8px] border border-line bg-bg px-3 py-2 text-[11px] text-ink">
          <span><strong>Characters:</strong> {segmentation.characterCount}</span>
          <span><strong>Encoding:</strong> {segmentation.encoding}</span>
          <span><strong>Segments:</strong> {segmentation.segmentCount}</span>
          <span><strong>Capacity:</strong> {segmentation.unitCount}/{segmentation.segmentCapacity} units</span>
          <span><strong>Remaining:</strong> {segmentation.remainingCapacity}</span>
        </div>
      </div>

      {trimmedMessage && (
        <div className="rounded-[10px] border border-line bg-bg p-3 text-xs space-y-1">
          <p className="font-semibold text-ink">Final Message Preview</p>
          <p className="text-[11px] text-muted">
            Destination: <span className="font-mono text-ink">{context.recipientMasked || 'Not configured'}</span>
          </p>
          <pre className="mt-1 whitespace-pre-wrap break-words rounded-[8px] border border-line bg-white p-2.5 font-sans text-xs text-ink">
            {trimmedMessage}
          </pre>
        </div>
      )}

      <label className="flex items-start gap-2 text-xs text-ink cursor-pointer">
        <input
          type="checkbox"
          checked={confirmed}
          onChange={(e) => setConfirmed(e.target.checked)}
          className="mt-0.5 rounded border-line"
        />
        <span>
          I have reviewed the message and destination ({context.recipientMasked || 'Admin Test Phone'}) and confirm sending this single custom SMS.
        </span>
      </label>

      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => void handleSend()}
          disabled={!canSend}
          className="rounded-pill bg-ink px-5 py-2 text-xs font-semibold text-on-dark hover:bg-ink/90 disabled:opacity-45 transition-all"
        >
          {sending ? 'Sending Custom SMS…' : 'Send Custom SMS'}
        </button>
      </div>

      {context.recentDeliveries.length > 0 && (
        <div className="border-t border-line pt-3 space-y-2">
          <p className="text-xs font-semibold text-ink">Recent Custom SMS Deliveries</p>
          <div className="space-y-1.5">
            {context.recentDeliveries.slice(0, 5).map((item) => (
              <div
                key={item.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-line bg-bg px-3 py-1.5 text-[11px]"
              >
                <span className="font-mono text-ink">{item.smsBatchId || item.id}</span>
                <span className="text-muted">{item.recipientMasked || 'Admin Phone'}</span>
                <span className="font-semibold text-ink">
                  {item.status}
                  {item.providerStatus ? ` (${item.providerStatus})` : ''}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}
