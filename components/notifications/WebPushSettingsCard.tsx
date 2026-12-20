'use client';

import React, { useCallback, useEffect, useState } from 'react';

interface SanitizedPushSubscription {
  id: string;
  endpoint: string;
  endpointHost: string;
  expirationTime: string | null;
  active: boolean;
  lastSuccessAt: string | null;
  lastFailureAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface WebPushSettingsCardProps {
  onToast?: (message: string, type: 'success' | 'info' | 'error') => void;
}

type BrowserPermissionState = 'unsupported' | 'default' | 'granted' | 'denied';

function urlBase64ToUint8Array(base64String: string): ArrayBuffer {
  const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const output = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; i += 1) {
    output[i] = rawData.charCodeAt(i);
  }
  return output.buffer;
}

export default function WebPushSettingsCard({ onToast }: WebPushSettingsCardProps) {
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<'enable' | 'disable' | 'test' | string | null>(null);

  // 1. Browser Permission
  const [browserPermission, setBrowserPermission] = useState<BrowserPermissionState>('unsupported');
  // 2. This Device Subscription
  const [deviceEndpoint, setDeviceEndpoint] = useState<string | null>(null);
  const [subscriptions, setSubscriptions] = useState<SanitizedPushSubscription[]>([]);
  // 3. Account Preference & Consent
  const [pushEnabled, setPushEnabled] = useState<boolean>(false);
  const [pushConsentAt, setPushConsentAt] = useState<string | null>(null);
  // 4. Server Push Service (VAPID)
  const [vapidConfigured, setVapidConfigured] = useState<boolean>(false);
  const [vapidPublicKey, setVapidPublicKey] = useState<string | null>(null);
  const [vapidReason, setVapidReason] = useState<string | null>(null);

  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const notify = useCallback(
    (msg: string, type: 'success' | 'info' | 'error') => {
      if (onToast) onToast(msg, type);
    },
    [onToast]
  );

  const refreshAllState = useCallback(async () => {
    setLoading(true);
    try {
      const hasPushSupport =
        typeof window !== 'undefined' &&
        'Notification' in window &&
        'serviceWorker' in navigator &&
        'PushManager' in window;

      if (!hasPushSupport) {
        setBrowserPermission('unsupported');
        setDeviceEndpoint(null);
      } else {
        setBrowserPermission(window.Notification.permission as BrowserPermissionState);
        try {
          const reg = await navigator.serviceWorker.getRegistration('/');
          const browserSub = reg ? await reg.pushManager.getSubscription() : null;
          setDeviceEndpoint(browserSub?.endpoint || null);
        } catch {
          setDeviceEndpoint(null);
        }
      }

      const [vapidRes, subsRes, prefsRes] = await Promise.all([
        fetch('/api/notifications/push/vapid-public-key'),
        fetch('/api/notifications/push/subscriptions'),
        fetch('/api/settings/notifications'),
      ]);

      if (vapidRes.ok) {
        const vapidJson = await vapidRes.json();
        setVapidConfigured(Boolean(vapidJson.configured));
        setVapidPublicKey(vapidJson.publicKey || null);
        setVapidReason(vapidJson.reason || null);
      }

      if (subsRes.ok) {
        const subsJson = await subsRes.json();
        setSubscriptions(Array.isArray(subsJson.subscriptions) ? subsJson.subscriptions : []);
      }

      if (prefsRes.ok) {
        const prefsJson = await prefsRes.json();
        const acct = prefsJson?.data?.accountPreferences;
        setPushEnabled(Boolean(acct?.pushEnabled));
        setPushConsentAt(acct?.pushConsentAt || null);
      }
    } catch {
      setStatusMessage('Unable to refresh browser push configuration.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Passive inspection only — never calls Notification.requestPermission() on mount.
    void refreshAllState();
  }, [refreshAllState]);

  const handleEnableBrowserPush = async () => {
    if (
      typeof window === 'undefined' ||
      !('Notification' in window) ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window)
    ) {
      notify('This browser does not support standard Web Push notifications.', 'error');
      return;
    }

    if (!vapidConfigured || !vapidPublicKey) {
      notify(vapidReason || 'Server VAPID keys are not configured yet.', 'error');
      return;
    }

    setBusyAction('enable');
    setStatusMessage(null);
    try {
      // Explicit user-triggered permission request
      let permission = window.Notification.permission;
      if (permission === 'default') {
        permission = await window.Notification.requestPermission();
      }
      setBrowserPermission(permission as BrowserPermissionState);

      if (permission !== 'granted') {
        setStatusMessage(
          permission === 'denied'
            ? 'Browser notification permission is blocked. Allow notifications in browser site settings to subscribe.'
            : 'Notification permission was dismissed.'
        );
        notify('Browser notification permission was not granted.', 'error');
        return;
      }

      let reg = await navigator.serviceWorker.getRegistration('/');
      if (!reg) {
        reg = await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      }
      await navigator.serviceWorker.ready;

      let subscription = await reg.pushManager.getSubscription();
      if (!subscription) {
        subscription = await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: urlBase64ToUint8Array(vapidPublicKey),
        });
      }

      const subJson = subscription.toJSON();
      const saveSubRes = await fetch('/api/notifications/push/subscriptions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          endpoint: subscription.endpoint,
          expirationTime: subscription.expirationTime,
          keys: subJson.keys,
        }),
      });
      const saveSubJson = await saveSubRes.json();
      if (!saveSubRes.ok || !saveSubJson.success) {
        throw new Error(saveSubJson.error || 'Failed to register browser subscription');
      }

      const prefRes = await fetch('/api/settings/notifications', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          pushEnabled: true,
          pushConsent: true,
        }),
      });
      const prefJson = await prefRes.json();
      if (!prefRes.ok || !prefJson.success) {
        throw new Error(prefJson.error || 'Failed to save Web Push consent preference');
      }

      setStatusMessage('This browser is subscribed and Web Push alerts are enabled.');
      notify('Browser Web Push alerts enabled for this device.', 'success');
      await refreshAllState();
    } catch (err: any) {
      const msg = err?.message || 'Unable to enable browser push notifications.';
      setStatusMessage(msg);
      notify(msg, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleDisablePushPreference = async () => {
    setBusyAction('disable');
    setStatusMessage(null);
    try {
      const res = await fetch('/api/settings/notifications', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pushEnabled: false }),
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to disable Web Push alerts');
      }
      setStatusMessage('Account Web Push alert delivery disabled.');
      notify('Account Web Push alerts disabled.', 'info');
      await refreshAllState();
    } catch (err: any) {
      notify(err?.message || 'Unable to disable Web Push preference.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleRemoveSubscription = async (sub: SanitizedPushSubscription) => {
    setBusyAction(sub.id);
    setStatusMessage(null);
    try {
      const isCurrentDevice = deviceEndpoint && sub.endpoint === deviceEndpoint;
      if (isCurrentDevice && 'serviceWorker' in navigator) {
        try {
          const reg = await navigator.serviceWorker.getRegistration('/');
          const browserSub = reg ? await reg.pushManager.getSubscription() : null;
          if (browserSub && browserSub.endpoint === sub.endpoint) {
            await browserSub.unsubscribe();
          }
        } catch {
          // Continue removing server record even if browser unsubscribe fails
        }
      }

      const res = await fetch(
        `/api/notifications/push/subscriptions?id=${encodeURIComponent(sub.id)}`,
        { method: 'DELETE' }
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to remove push subscription');
      }

      notify('Push subscription removed.', 'info');
      await refreshAllState();
    } catch (err: any) {
      notify(err?.message || 'Unable to remove subscription.', 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendTestPush = async () => {
    setBusyAction('test');
    setStatusMessage(null);
    try {
      const res = await fetch('/api/notifications/push/test', { method: 'POST' });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Test push request failed');
      }
      const msg = `Test push handed off to browser push service (${json.sentCount}/${json.attemptedCount} device(s)).`;
      setStatusMessage(msg);
      notify(msg, 'success');
      await refreshAllState();
    } catch (err: any) {
      const msg = err?.message || 'Test push failed.';
      setStatusMessage(msg);
      notify(msg, 'error');
    } finally {
      setBusyAction(null);
    }
  };

  const activeSubscriptions = subscriptions.filter((s) => s.active);
  const currentDeviceSubscribed = Boolean(
    deviceEndpoint && activeSubscriptions.some((s) => s.endpoint === deviceEndpoint)
  );

  return (
    <div className="border border-line rounded-panel p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-line">
        <div>
          <h3 className="font-display text-lg font-semibold text-ink flex items-center gap-2">
            <span>🔔</span>
            <span>Browser Web Push Notifications</span>
          </h3>
          <p className="text-xs text-muted mt-0.5">
            Receive real-time irrigation alerts in Desktop Chrome, Microsoft Edge, or Android Chrome without a native app.
          </p>
        </div>
        <span className="inline-flex items-center rounded-pill border border-line bg-bg px-2.5 py-0.5 text-[10px] font-mono font-bold uppercase tracking-wider text-muted">
          {pushEnabled && pushConsentAt ? 'Push Enabled' : 'Push Inactive'}
        </span>
      </div>

      {/* 4 Explicit Independent State Indicators */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="border border-line rounded-lg p-3 bg-bg">
          <p className="text-[10px] font-mono uppercase tracking-wider text-muted">
            1. Browser Permission
          </p>
          <p className="font-semibold text-ink mt-1">
            {browserPermission === 'granted'
              ? 'Granted'
              : browserPermission === 'denied'
                ? 'Blocked (Denied)'
                : browserPermission === 'default'
                  ? 'Not Asked Yet'
                  : 'Unsupported'}
          </p>
        </div>

        <div className="border border-line rounded-lg p-3 bg-bg">
          <p className="text-[10px] font-mono uppercase tracking-wider text-muted">
            2. This Device
          </p>
          <p className="font-semibold text-ink mt-1">
            {currentDeviceSubscribed
              ? `Subscribed (${activeSubscriptions.length} total)`
              : activeSubscriptions.length > 0
                ? `Not This Browser (${activeSubscriptions.length} other)`
                : 'Not Subscribed'}
          </p>
        </div>

        <div className="border border-line rounded-lg p-3 bg-bg">
          <p className="text-[10px] font-mono uppercase tracking-wider text-muted">
            3. Account Preference
          </p>
          <p className="font-semibold text-ink mt-1">
            {pushEnabled && pushConsentAt
              ? 'Enabled + Consented'
              : pushEnabled
                ? 'Enabled (Needs Consent)'
                : pushConsentAt
                  ? 'Disabled (Consented)'
                  : 'Disabled'}
          </p>
        </div>

        <div className="border border-line rounded-lg p-3 bg-bg">
          <p className="text-[10px] font-mono uppercase tracking-wider text-muted">
            4. Server Push Service
          </p>
          <p className="font-semibold text-ink mt-1">
            {loading ? 'Checking…' : vapidConfigured ? 'VAPID Configured' : 'Not Configured'}
          </p>
        </div>
      </div>

      {!loading && !vapidConfigured && (
        <div className="border border-line rounded-lg p-3 bg-bg text-xs text-muted">
          Server Web Push keys are not configured yet (`VAPID_PUBLIC_KEY` and server signing configuration missing). Set persistent VAPID keys in your server environment to enable live browser push delivery.
        </div>
      )}

      {browserPermission === 'denied' && (
        <div className="border border-line rounded-lg p-3 bg-bg text-xs text-muted">
          Notifications are currently blocked for this site in your browser settings. Re-enable notifications for this origin in Chrome/Edge site permissions to subscribe.
        </div>
      )}

      {statusMessage && (
        <div className="border border-line rounded-lg p-3 bg-bg text-xs text-ink">
          {statusMessage}
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2.5">
        <button
          type="button"
          onClick={handleEnableBrowserPush}
          disabled={
            loading ||
            busyAction !== null ||
            !vapidConfigured ||
            browserPermission === 'unsupported' ||
            browserPermission === 'denied'
          }
          className="px-4 py-2 rounded-pill text-xs font-semibold bg-ink text-on-dark hover:opacity-90 disabled:opacity-45 transition-all"
        >
          {busyAction === 'enable'
            ? 'Subscribing…'
            : currentDeviceSubscribed && pushEnabled && pushConsentAt
              ? 'Refresh Browser Subscription'
              : 'Enable Browser Push Alerts'}
        </button>

        {pushEnabled && (
          <button
            type="button"
            onClick={handleDisablePushPreference}
            disabled={loading || busyAction !== null}
            className="px-4 py-2 rounded-pill text-xs font-semibold border border-line text-ink hover:bg-bg disabled:opacity-45 transition-all"
          >
            {busyAction === 'disable' ? 'Updating…' : 'Disable Push Alerts'}
          </button>
        )}

        <button
          type="button"
          onClick={handleSendTestPush}
          disabled={loading || busyAction !== null || !vapidConfigured || activeSubscriptions.length === 0}
          className="px-4 py-2 rounded-pill text-xs font-semibold border border-line text-ink hover:bg-bg disabled:opacity-45 transition-all"
        >
          {busyAction === 'test' ? 'Sending Test…' : 'Send Test Push'}
        </button>
      </div>

      {/* Registered Device Subscriptions */}
      {subscriptions.length > 0 && (
        <div className="pt-2 border-t border-line space-y-2">
          <p className="text-[11px] font-mono uppercase tracking-wider text-muted">
            Registered Push Devices ({subscriptions.length})
          </p>
          <div className="space-y-2">
            {subscriptions.map((sub) => {
              const isCurrentDevice = Boolean(deviceEndpoint && sub.endpoint === deviceEndpoint);
              return (
                <div
                  key={sub.id}
                  className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border border-line rounded-lg px-3 py-2 text-xs bg-bg"
                >
                  <div className="min-w-0">
                    <p className="font-medium text-ink truncate">
                      {sub.endpointHost || 'Push Service'}{' '}
                      <span className="font-mono text-[11px] text-muted">
                        ({sub.id})
                      </span>
                      {isCurrentDevice && (
                        <span className="ml-2 inline-flex items-center rounded-pill border border-line px-2 py-0.5 text-[10px] font-mono font-semibold text-ink">
                          This Browser
                        </span>
                      )}
                      {!sub.active && (
                        <span className="ml-2 inline-flex items-center rounded-pill border border-line px-2 py-0.5 text-[10px] font-mono text-muted">
                          Inactive
                        </span>
                      )}
                    </p>
                    <p className="text-[11px] text-muted mt-0.5">
                      Updated {new Date(sub.updatedAt).toLocaleString()}
                      {sub.lastSuccessAt
                        ? ` · Last sent ${new Date(sub.lastSuccessAt).toLocaleString()}`
                        : ''}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleRemoveSubscription(sub)}
                    disabled={busyAction !== null}
                    className="self-start sm:self-center px-3 py-1 rounded-pill border border-line text-[11px] font-semibold text-ink hover:bg-white disabled:opacity-45"
                  >
                    {busyAction === sub.id ? 'Removing…' : 'Remove Subscription'}
                  </button>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
