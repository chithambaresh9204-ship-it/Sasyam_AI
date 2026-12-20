/**
 * Sasyam AI — Offline Action Queue & Reconnect Synchronizer
 * Handles low-connectivity field operations:
 * - Queues write actions (irrigation valve triggers, schedules, alert acknowledgments)
 * - Persists queue in localStorage
 * - Replays queue in order on reconnect
 * - Re-validates safety conditions against live telemetry before actuating
 * - Surfaces results (SUCCEEDED, FAILED, SUPERSEDED, REQUIRES_CONFIRMATION)
 */

export interface QueuedAction {
  id: string;
  actionType: 'IRRIGATE_VALVE' | 'SCHEDULE' | 'RESOLVE_ALERT';
  fieldId: string;
  fieldName: string;
  endpoint: string;
  method: 'POST' | 'PUT' | 'DELETE';
  payload: any;
  queuedAt: number; // Date.now()
  queuedMoisturePct?: number;
  status: 'PENDING' | 'SYNCING' | 'SUCCEEDED' | 'FAILED' | 'SUPERSEDED' | 'REQUIRES_CONFIRMATION';
  resultMessage?: string;
  validationReason?: string;
}

const STORAGE_KEY = 'sasyam_offline_action_queue_v1';

export class OfflineActionQueue {
  private static getStoredQueue(): QueuedAction[] {
    if (typeof window === 'undefined') return [];
    try {
      const data = localStorage.getItem(STORAGE_KEY);
      return data ? JSON.parse(data) : [];
    } catch {
      return [];
    }
  }

  private static saveQueue(queue: QueuedAction[]): void {
    if (typeof window === 'undefined') return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(queue));
    } catch (e) {
      console.warn('[OfflineQueue] Save failed:', e);
    }
  }

  /**
   * Enqueues an action when offline or connection is failing
   */
  public static enqueue(action: Omit<QueuedAction, 'id' | 'queuedAt' | 'status'>): QueuedAction {
    const queue = this.getStoredQueue();
    const newAction: QueuedAction = {
      ...action,
      id: `queue-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      queuedAt: Date.now(),
      status: 'PENDING',
    };
    queue.push(newAction);
    this.saveQueue(queue);
    return newAction;
  }

  /**
   * Returns all currently queued actions
   */
  public static getQueue(): QueuedAction[] {
    return this.getStoredQueue();
  }

  /**
   * Returns count of pending actions waiting for sync
   */
  public static getPendingCount(): number {
    return this.getStoredQueue().filter((a) => a.status === 'PENDING' || a.status === 'REQUIRES_CONFIRMATION').length;
  }

  /**
   * Clears completed/superseded items or a specific item
   */
  public static dismiss(actionId?: string): void {
    const queue = this.getStoredQueue();
    if (actionId) {
      this.saveQueue(queue.filter((a) => a.id !== actionId));
    } else {
      this.saveQueue(queue.filter((a) => a.status === 'PENDING' || a.status === 'REQUIRES_CONFIRMATION'));
    }
  }

  /**
   * Replays queued actions in order upon reconnect with safety re-validation
   */
  public static async syncQueue(
    onProgress?: (action: QueuedAction, status: QueuedAction['status']) => void
  ): Promise<{ succeeded: number; failed: number; superseded: number; requiresConfirmation: number }> {
    const queue = this.getStoredQueue();
    const results = { succeeded: 0, failed: 0, superseded: 0, requiresConfirmation: 0 };

    for (let i = 0; i < queue.length; i++) {
      const item = queue[i];
      if (item.status !== 'PENDING') continue;

      item.status = 'SYNCING';
      this.saveQueue(queue);
      onProgress?.(item, 'SYNCING');

      // 1. Safety Re-validation for Irrigation Actions
      if (item.actionType === 'IRRIGATE_VALVE') {
        try {
          // Check if field still exists & check current live telemetry
          const fieldRes = await fetch(`/api/fields/${item.fieldId}`);
          const fieldData = await fieldRes.json();

          if (!fieldRes.ok || !fieldData.success) {
            item.status = 'FAILED';
            item.resultMessage = 'Field was decommissioned or not found while offline';
            results.failed++;
            continue;
          }

          const currentMoisture = fieldData.data?.currentReading?.soil_moisture_pct;
          const wiltingPoint = fieldData.data?.field?.wilting_point_pct || 22.0;
          const fieldCapacity = fieldData.data?.field?.field_capacity_pct || 38.0;

          // If action was queued > 30 minutes ago and moisture is now near or above field capacity
          const ageMinutes = (Date.now() - item.queuedAt) / 60000;
          if (typeof currentMoisture === 'number') {
            if (currentMoisture >= fieldCapacity - 2.0) {
              item.status = 'SUPERSEDED';
              item.resultMessage = `Current soil moisture is ${currentMoisture}% (Near Field Capacity). Redundant watering avoided.`;
              results.superseded++;
              continue;
            }

            if (ageMinutes > 30 && Math.abs(currentMoisture - (item.queuedMoisturePct || 0)) > 6.0) {
              // Significant moisture shift occurred while offline: require operator re-confirmation
              item.status = 'REQUIRES_CONFIRMATION';
              item.validationReason = `Moisture shifted from ${item.queuedMoisturePct || 'unknown'}% to ${currentMoisture}% during the ${Math.round(ageMinutes)}min offline window.`;
              results.requiresConfirmation++;
              continue;
            }
          }
        } catch (e: any) {
          // Network issue during re-validation check
          item.status = 'PENDING';
          break;
        }
      }

      // 2. Execute Action on Server
      try {
        const res = await fetch(item.endpoint, {
          method: item.method,
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(item.payload),
        });
        const resData = await res.json();

        if (res.ok && resData.success) {
          item.status = 'SUCCEEDED';
          item.resultMessage = resData.message || 'Executed successfully upon reconnect';
          results.succeeded++;
        } else {
          item.status = 'FAILED';
          item.resultMessage = resData.error || 'Server rejected action';
          results.failed++;
        }
      } catch (err: any) {
        // Still no connectivity
        item.status = 'PENDING';
        break;
      }

      onProgress?.(item, item.status);
    }

    this.saveQueue(queue);
    return results;
  }

  /**
   * Manually confirms an action that flagged REQUIRES_CONFIRMATION
   */
  public static async confirmAndExecute(actionId: string): Promise<boolean> {
    const queue = this.getStoredQueue();
    const item = queue.find((a) => a.id === actionId);
    if (!item) return false;

    item.status = 'SYNCING';
    this.saveQueue(queue);

    try {
      const res = await fetch(item.endpoint, {
        method: item.method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(item.payload),
      });
      const resData = await res.json();
      if (res.ok && resData.success) {
        item.status = 'SUCCEEDED';
        item.resultMessage = 'Confirmed and executed';
        this.saveQueue(queue);
        return true;
      } else {
        item.status = 'FAILED';
        item.resultMessage = resData.error || 'Execution failed';
        this.saveQueue(queue);
        return false;
      }
    } catch {
      item.status = 'REQUIRES_CONFIRMATION';
      this.saveQueue(queue);
      return false;
    }
  }
}
