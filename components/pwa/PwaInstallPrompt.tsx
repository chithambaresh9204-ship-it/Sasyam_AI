'use client';

import React, { useState, useEffect } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export default function PwaInstallPrompt() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(null);
  const [isVisible, setIsVisible] = useState<boolean>(false);

  useEffect(() => {
    // Register Service Worker in browser
    if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
      window.addEventListener('load', () => {
        navigator.serviceWorker
          .register('/sw.js')
          .then((reg) => {
            console.log('[SW] Registered with scope:', reg.scope);
          })
          .catch((err) => {
            console.warn('[SW] Registration failed:', err);
          });
      });
    }

    // Capture PWA install prompt event
    const handleBeforeInstall = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);

      // Contextual condition: Only show after farmer has navigated or performed actions
      // (checking session visit counter in localStorage)
      try {
        const visitCount = Number(localStorage.getItem('sasyam_session_actions') || '0');
        const dismissed = localStorage.getItem('sasyam_pwa_dismissed') === 'true';

        // Prompt naturally after at least 1 action/visit, and if not dismissed recently
        if (visitCount >= 1 && !dismissed) {
          setIsVisible(true);
        }
      } catch {
        // ignore
      }
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstall);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstall);
    };
  }, []);

  const handleInstallClick = async () => {
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      console.log('[PWA] Farmer accepted installation');
    }
    setDeferredPrompt(null);
    setIsVisible(false);
  };

  const handleDismiss = () => {
    setIsVisible(false);
    try {
      localStorage.setItem('sasyam_pwa_dismissed', 'true');
    } catch {}
  };

  if (!isVisible || !deferredPrompt) {
    return null;
  }

  return (
    <div className="fixed bottom-5 right-5 z-40 max-w-sm bg-bg border border-line rounded-panel p-4 shadow-xl text-ink font-sans transition-all animate-slideUp">
      <div className="flex items-start gap-3">
        <div className="w-10 h-10 rounded-pill bg-ink text-on-dark flex items-center justify-center font-display font-bold text-sm flex-shrink-0">
          S
        </div>
        <div className="flex-1 space-y-1">
          <div className="flex items-center justify-between">
            <h4 className="font-display font-semibold text-xs text-ink">
              Install Sasyam AI on Home Screen
            </h4>
            <button
              type="button"
              onClick={handleDismiss}
              className="text-stone-400 hover:text-ink text-xs p-0.5"
            >
              ✕
            </button>
          </div>
          <p className="text-[11px] text-muted leading-relaxed">
            Get instant offline telemetry access, real-time valve control, and critical moisture alerts right on your phone.
          </p>
          <div className="pt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={handleInstallClick}
              className="px-3.5 py-1.5 rounded-pill bg-ink hover:opacity-90 text-on-dark text-xs font-semibold shadow-xs transition-opacity"
            >
              Install App
            </button>
            <button
              type="button"
              onClick={handleDismiss}
              className="px-3 py-1.5 rounded-pill border border-line text-xs font-medium text-muted hover:text-ink transition-colors"
            >
              Not Now
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
