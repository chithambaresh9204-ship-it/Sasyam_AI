'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, BellRing, X } from 'lucide-react';

interface PushNotification {
  id: string;
  title: string;
  message: string;
  severity: string;
}

interface PushNotificationCenterProps {
  farmerId: string | null;
  onOpenSettings: () => void;
}

const OPT_IN_DISMISSED_KEY = 'sasyam_push_opt_in_dismissed';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function PushNotificationPopup({
  notification,
  onDismiss,
}: {
  notification: PushNotification;
  onDismiss: (id: string) => void;
}) {
  useEffect(() => {
    const timer = window.setTimeout(() => onDismiss(notification.id), 8000);
    return () => window.clearTimeout(timer);
  }, [notification.id, onDismiss]);

  const isCritical = notification.severity === 'CRITICAL';

  return (
    <div
      role="status"
      aria-live="polite"
      className={`pointer-events-auto w-full overflow-hidden rounded-xl border border-line bg-white shadow-xl ${
        isCritical ? 'border-l-4 border-l-red-600' : 'border-l-4 border-l-amber-500'
      }`}
    >
      <div className="flex items-start gap-3 p-4">
        <span className={`mt-0.5 ${isCritical ? 'text-red-600' : 'text-amber-600'}`}>
          {isCritical ? <AlertTriangle className="h-5 w-5" /> : <BellRing className="h-5 w-5" />}
        </span>
        <div className="min-w-0 flex-1">
          <p className="text-[10px] font-mono font-bold uppercase tracking-wider text-muted">
            {isCritical ? 'Critical field alert' : 'Field alert'}
          </p>
          <h3 className="mt-1 text-sm font-semibold text-ink">{notification.title}</h3>
          <p className="mt-1 text-xs leading-relaxed text-muted">{notification.message}</p>
        </div>
        <button
          type="button"
          aria-label={`Dismiss ${notification.title}`}
          onClick={() => onDismiss(notification.id)}
          className="rounded-full p-1 text-muted hover:bg-bg hover:text-ink"
        >
          <X className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
}

export default function PushNotificationCenter({
  farmerId,
  onOpenSettings,
}: PushNotificationCenterProps) {
  const [notifications, setNotifications] = useState<PushNotification[]>([]);
  const [showOptIn, setShowOptIn] = useState(false);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;

    const handleMessage = (event: MessageEvent<unknown>) => {
      if (!isRecord(event.data) || event.data.type !== 'SASYAM_PUSH_NOTIFICATION') return;
      const payload = event.data.notification;
      if (!isRecord(payload)) return;

      const title = typeof payload.title === 'string' ? payload.title.trim().slice(0, 100) : '';
      const message = typeof payload.message === 'string' ? payload.message.trim().slice(0, 180) : '';
      if (!title || !message) return;

      const id =
        typeof payload.alertId === 'string' && payload.alertId
          ? `${payload.alertId}-${Date.now()}`
          : `push-${Date.now()}-${Math.random()}`;
      const notification = {
        id,
        title,
        message,
        severity: typeof payload.severity === 'string' ? payload.severity : 'WARNING',
      };

      setNotifications((current) => [notification, ...current].slice(0, 4));
    };

    navigator.serviceWorker.addEventListener('message', handleMessage);
    return () => navigator.serviceWorker.removeEventListener('message', handleMessage);
  }, []);

  useEffect(() => {
    if (
      !farmerId ||
      !('Notification' in window) ||
      !('serviceWorker' in navigator) ||
      !('PushManager' in window) ||
      Notification.permission !== 'default'
    ) {
      return;
    }

    const dismissedKey = `${OPT_IN_DISMISSED_KEY}:${farmerId}`;
    try {
      if (sessionStorage.getItem(dismissedKey) === 'true') return;
    } catch (error) {
      console.warn('[Web Push] Could not read opt-in prompt state:', error);
    }

    let cancelled = false;
    const loadPromptState = async () => {
      try {
        const response = await fetch('/api/settings/notifications', { cache: 'no-store' });
        const result = await response.json();
        if (!response.ok || !result.success || cancelled) return;

        const preferences = result.data?.accountPreferences;
        const pushEnabled = Boolean(preferences?.pushEnabled);
        const hasConsent = Boolean(preferences?.pushConsentAt);
        const optedOut = Boolean(preferences?.pushOptedOutAt);
        const pushAvailable = Boolean(result.data?.providerStatus?.push);

        if (pushAvailable && !pushEnabled && !hasConsent && !optedOut) {
          setShowOptIn(true);
        }
      } catch (error) {
        console.warn('[Web Push] Could not load opt-in prompt state:', error);
      }
    };

    void loadPromptState();
    return () => {
      cancelled = true;
    };
  }, [farmerId]);

  const dismissOptIn = () => {
    if (farmerId) {
      try {
        sessionStorage.setItem(`${OPT_IN_DISMISSED_KEY}:${farmerId}`, 'true');
      } catch (error) {
        console.warn('[Web Push] Could not save opt-in prompt state:', error);
      }
    }
    setShowOptIn(false);
  };

  const dismissNotification = useCallback((id: string) => {
    setNotifications((current) => current.filter((notification) => notification.id !== id));
  }, []);

  return (
    <>
      {showOptIn && (
        <aside
          role="dialog"
          aria-label="Enable browser field alerts"
          className="fixed bottom-5 left-5 z-[70] w-[min(360px,calc(100vw-2.5rem))] rounded-2xl border border-line bg-white p-5 text-ink shadow-2xl"
        >
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="font-display text-sm font-semibold">Stay informed about your fields</p>
              <p className="mt-1 text-xs leading-relaxed text-muted">
                Enable browser alerts for important irrigation and sensor updates, even when Sasyam AI is not open.
              </p>
            </div>
            <button
              type="button"
              aria-label="Dismiss browser alerts prompt"
              onClick={dismissOptIn}
              className="rounded-full p-1 text-muted hover:bg-bg hover:text-ink"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="mt-4 flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                dismissOptIn();
                onOpenSettings();
              }}
              className="rounded-pill bg-ink px-4 py-2 text-xs font-semibold text-on-dark hover:opacity-90"
            >
              Set up alerts
            </button>
            <button
              type="button"
              onClick={dismissOptIn}
              className="rounded-pill border border-line px-4 py-2 text-xs font-semibold text-muted hover:text-ink"
            >
              Not now
            </button>
          </div>
        </aside>
      )}

      {notifications.length > 0 && (
        <div
          aria-label="New field alerts"
          className="fixed bottom-5 right-5 z-[70] flex w-[min(395px,calc(100vw-2.5rem))] flex-col gap-2.5"
        >
          {notifications.map((notification) => (
            <PushNotificationPopup
              key={notification.id}
              notification={notification}
              onDismiss={dismissNotification}
            />
          ))}
        </div>
      )}
    </>
  );
}
