'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { OfflineActionQueue, QueuedAction } from '@/lib/offline/action-queue';

interface OfflineBannerProps {
  lastUpdated?: string | Date;
  onSyncComplete?: () => void;
}

export default function OfflineBanner({ lastUpdated, onSyncComplete }: OfflineBannerProps) {
  const [isOnline, setIsOnline] = useState<boolean>(true);
  const [queue, setQueue] = useState<QueuedAction[]>([]);
  const [isExpanded, setIsExpanded] = useState<boolean>(false);
  const [syncStatusMsg, setSyncStatusMsg] = useState<string | null>(null);

  // Read initial connection state & queue
  useEffect(() => {
    if (typeof window !== 'undefined') {
      setIsOnline(navigator.onLine);
      setQueue(OfflineActionQueue.getQueue());

      const handleOnline = async () => {
        setIsOnline(true);
        setSyncStatusMsg('Connection restored. Re-validating and synchronizing queued actions...');
        const res = await OfflineActionQueue.syncQueue();
        setQueue(OfflineActionQueue.getQueue());
        setSyncStatusMsg(
          `Sync complete: ${res.succeeded} executed, ${res.superseded} superseded, ${res.requiresConfirmation} need confirmation.`
        );
        onSyncComplete?.();
        setTimeout(() => setSyncStatusMsg(null), 6000);
      };

      const handleOffline = () => {
        setIsOnline(false);
        setQueue(OfflineActionQueue.getQueue());
      };

      window.addEventListener('online', handleOnline);
      window.addEventListener('offline', handleOffline);

      // Interval to refresh queue list in case items were enqueued by other components
      const interval = setInterval(() => {
        setQueue(OfflineActionQueue.getQueue());
      }, 3000);

      return () => {
        window.removeEventListener('online', handleOnline);
        window.removeEventListener('offline', handleOffline);
        clearInterval(interval);
      };
    }
  }, [onSyncComplete]);

  const pendingCount = queue.filter(
    (q) => q.status === 'PENDING' || q.status === 'REQUIRES_CONFIRMATION'
  ).length;

  const formattedTime = lastUpdated
    ? new Date(lastUpdated).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
    : 'recently';

  const handleManualSync = async () => {
    if (!navigator.onLine) return;
    setSyncStatusMsg('Synchronizing queued actions...');
    const res = await OfflineActionQueue.syncQueue();
    setQueue(OfflineActionQueue.getQueue());
    setSyncStatusMsg(
      `Sync complete: ${res.succeeded} executed, ${res.superseded} superseded, ${res.requiresConfirmation} need confirmation.`
    );
    onSyncComplete?.();
    setTimeout(() => setSyncStatusMsg(null), 6000);
  };

  const handleConfirmItem = async (id: string) => {
    await OfflineActionQueue.confirmAndExecute(id);
    setQueue(OfflineActionQueue.getQueue());
  };

  const handleDismissItem = (id: string) => {
    OfflineActionQueue.dismiss(id);
    setQueue(OfflineActionQueue.getQueue());
  };

  // If online, no pending queue items, and no sync message, render nothing
  if (isOnline && pendingCount === 0 && !syncStatusMsg) {
    return null;
  }

  return (
    <div className="w-full bg-[#FAF8F5] border-b border-stone-300 text-ink text-xs font-sans transition-all">
      <div className="max-w-7xl mx-auto px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        {/* Left Status Message */}
        <div className="flex items-center gap-2.5">
          {!isOnline ? (
            <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-pill border border-line bg-bg text-ink font-semibold font-mono text-[11px]">
              <span className="w-2 h-2 rounded-full bg-ink/70 animate-pulse" />
              OFFLINE MODE
            </span>
          ) : (
            <span className="flex items-center gap-1.5 px-2.5 py-0.5 rounded-pill border border-sage bg-transparent text-sage font-semibold font-mono text-[11px]">
              <span className="w-2 h-2 rounded-full bg-sage" />
              ONLINE
            </span>
          )}

          <div>
            {!isOnline ? (
              <span>
                Low connectivity — serving cached agronomic telemetry from <strong>{formattedTime}</strong>.
              </span>
            ) : (
              <span>{syncStatusMsg || 'Connected to telemetry network.'}</span>
            )}
          </div>
        </div>

        {/* Right Action / Queue Summary */}
        <div className="flex items-center gap-2">
          {pendingCount > 0 && (
            <button
              type="button"
              onClick={() => setIsExpanded(!isExpanded)}
              className="px-3 py-1 rounded-pill bg-ink text-on-dark font-medium text-[11px] hover:opacity-90 transition-opacity flex items-center gap-1.5 shadow-xs"
            >
              <span>{pendingCount} Pending Action{pendingCount > 1 ? 's' : ''}</span>
              <span className="text-[9px]">{isExpanded ? '▲' : '▼'}</span>
            </button>
          )}

          {isOnline && pendingCount > 0 && (
            <button
              type="button"
              onClick={handleManualSync}
              className="px-3 py-1 rounded-pill border border-line bg-surface hover:bg-stone-100 text-ink font-semibold text-[11px] transition-colors"
            >
              Sync Now
            </button>
          )}
        </div>
      </div>

      {/* Expanded Pending Actions Drawer */}
      {isExpanded && queue.length > 0 && (
        <div className="border-t border-line bg-white/95 p-4 space-y-2">
          <div className="flex items-center justify-between text-[11px] font-mono text-muted uppercase pb-1">
            <span>Offline Action Ledger &bull; Safety Re-validation Queue</span>
            <button
              type="button"
              onClick={() => setIsExpanded(false)}
              className="hover:text-ink text-xs"
            >
              ✕ Close
            </button>
          </div>

          <div className="space-y-2 max-h-60 overflow-y-auto pr-1">
            {queue.map((item) => (
              <div
                key={item.id}
                className="p-2.5 rounded-panel border border-stone-200 bg-stone-50/70 flex flex-wrap items-center justify-between gap-2 text-xs"
              >
                <div className="space-y-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-semibold text-ink">
                      {item.actionType === 'IRRIGATE_VALVE'
                        ? 'Irrigation Valve Actuation'
                        : item.actionType === 'SCHEDULE'
                        ? 'Schedule Creation'
                        : 'Alert Acknowledgment'}
                    </span>
                    <span className="font-mono text-muted text-[10px]">({item.fieldName})</span>
                    <span
                      className={`px-1.5 py-0.2 rounded-pill font-mono text-[9px] font-semibold ${
                        item.status === 'PENDING'
                          ? 'border border-line bg-bg text-ink'
                          : item.status === 'SUCCEEDED'
                          ? 'border border-sage bg-transparent text-sage'
                          : item.status === 'SUPERSEDED'
                          ? 'bg-stone-200 text-stone-700'
                          : item.status === 'REQUIRES_CONFIRMATION'
                          ? 'bg-rose-100 text-rose-800 border border-rose-300'
                          : 'bg-rose-100 text-rose-700'
                      }`}
                    >
                      {item.status}
                    </span>
                  </div>

                  {item.resultMessage && (
                    <div className="text-[11px] text-stone-600">{item.resultMessage}</div>
                  )}

                  {item.validationReason && (
                    <div className="text-[11px] text-rose-700 font-medium">
                      ⚠️ {item.validationReason}
                    </div>
                  )}
                </div>

                <div className="flex items-center gap-2">
                  {item.status === 'REQUIRES_CONFIRMATION' && (
                    <button
                      type="button"
                      onClick={() => handleConfirmItem(item.id)}
                      className="px-2.5 py-0.5 rounded-pill bg-emerald-700 hover:bg-emerald-800 text-white text-[10px] font-semibold shadow-xs transition-colors"
                    >
                      Confirm Now
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => handleDismissItem(item.id)}
                    className="px-2 py-0.5 rounded-pill border border-line text-[10px] text-muted hover:text-ink transition-colors"
                  >
                    Dismiss
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
