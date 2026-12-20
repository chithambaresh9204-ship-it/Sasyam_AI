'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { motion, AnimatePresence } from 'framer-motion';
import { buildIllustrativeAlerts } from '@/lib/presentation/illustrative-data';

export interface AlertEventItem {
  id: string;
  source: string;
  sensor_id: string;
  field_id: string;
  status: 'ACCEPTED' | 'FLAGGED' | 'REJECTED';
  reason_code: string;
  reason_detail: string;
  timestamp: string;
}

export interface PersistentAlertItem {
  id: string;
  fieldId: string;
  fieldName: string;
  ownerId: string;
  sensorId?: string | null;
  scheduleId?: string | null;
  executionId?: string | null;
  ingestionEventId?: number | null;
  alertType: string;
  severity: 'INFO' | 'WARNING' | 'CRITICAL';
  status: 'ACTIVE' | 'ACKNOWLEDGED' | 'RESOLVED' | 'MUTED';
  deduplicationKey: string;
  title: string;
  message: string;
  metricName?: string | null;
  metricValue?: number | null;
  thresholdValue?: number | null;
  occurrenceCount: number;
  firstOccurredAt: string;
  lastOccurredAt: string;
  acknowledgedAt?: string | null;
  acknowledgedBy?: string | null;
  resolvedAt?: string | null;
  resolvedBy?: string | null;
  mutedUntil?: string | null;
  userRole: 'OWNER' | 'MANAGER' | 'VIEWER';
  canOperate: boolean;
  metadata?: Record<string, unknown>;
  isSimulated?: boolean;
  dataOrigin?: 'SIMULATED' | 'LIVE';
}

interface AlertsSummaryCounts {
  total: number;
  active: number;
  acknowledged: number;
  muted: number;
  resolved: number;
  criticalActive: number;
}

interface WeeklyTrendPoint {
  day: string;
  date: string;
  count: number;
}

interface AlertsManagerProps {
  events?: AlertEventItem[];
  onNavigate: (navId: string, fieldId?: string) => void;
  fields: any[];
}

const ALERT_TYPE_LABELS: Record<string, string> = {
  LOW_SOIL_MOISTURE_CRITICAL: 'Critical Low Moisture',
  LOW_SOIL_MOISTURE_WARNING: 'Low Moisture Warning',
  EXCESSIVE_SOIL_MOISTURE: 'Excessive Soil Moisture',
  SENSOR_OFFLINE: 'Sensor Offline',
  IRRIGATION_SCHEDULE_DELAY: 'Schedule Delayed',
  IRRIGATION_EXECUTION_FAILURE: 'Execution Failure',
  LOW_MOISTURE: 'Low Soil Moisture',
  EXCESSIVE_MOISTURE: 'Excessive Soil Moisture',
  SCHEDULE_DELAYED: 'Schedule Delayed',
  EXECUTION_INTERRUPTED: 'Execution Interrupted',
};

const MUTE_OPTIONS = [
  { label: 'Mute 30m', minutes: 30 },
  { label: 'Mute 2h', minutes: 120 },
  { label: 'Mute 12h', minutes: 720 },
  { label: 'Mute 24h', minutes: 1440 },
];

function formatShortTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  return d.toLocaleString([], {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export default function AlertsManager({
  onNavigate,
  fields,
}: AlertsManagerProps) {
  const [statusFilter, setStatusFilter] = useState<'OPEN' | 'ACTIVE' | 'ACKNOWLEDGED' | 'MUTED' | 'RESOLVED' | 'ALL'>('OPEN');
  const [severityFilter, setSeverityFilter] = useState<'ALL' | 'CRITICAL' | 'WARNING' | 'INFO'>('ALL');
  const [fieldFilter, setFieldFilter] = useState<string>('ALL');

  const [alerts, setAlerts] = useState<PersistentAlertItem[]>([]);
  const [summary, setSummary] = useState<AlertsSummaryCounts>({
    total: 0,
    active: 0,
    acknowledged: 0,
    muted: 0,
    resolved: 0,
    criticalActive: 0,
  });
  const [weeklyTrend, setWeeklyTrend] = useState<WeeklyTrendPoint[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [busyAlertId, setBusyAlertId] = useState<string | null>(null);
  const [muteDurationByAlert, setMuteDurationByAlert] = useState<Record<string, number>>({});
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const nonDemoFields = useMemo(
    () => (Array.isArray(fields) ? fields.filter((f) => !f?.isDemo) : []),
    [fields]
  );

  const canEvaluateRules = useMemo(
    () =>
      nonDemoFields.some(
        (f) => f?.userRole === 'OWNER' || f?.userRole === 'MANAGER' || !f?.userRole
      ),
    [nonDemoFields]
  );

  const triggerToast = (msg: string) => {
    setToastMessage(msg);
    setTimeout(() => setToastMessage(null), 3500);
  };

  const fetchAlerts = useCallback(
    async (withSweep = false) => {
      try {
        if (withSweep) setRefreshing(true);
        else setLoading(true);
        setError(null);

        if (withSweep && canEvaluateRules) {
          await fetch('/api/alerts/evaluate', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(fieldFilter !== 'ALL' ? { fieldId: fieldFilter } : {}),
          });
        }

        const params = new URLSearchParams();
        if (statusFilter === 'OPEN') {
          params.set('status', 'ACTIVE,ACKNOWLEDGED,MUTED');
        } else if (statusFilter !== 'ALL') {
          params.set('status', statusFilter);
        }
        if (severityFilter !== 'ALL') {
          params.set('severity', severityFilter);
        }
        if (fieldFilter !== 'ALL') {
          params.set('fieldId', fieldFilter);
        }

        const res = await fetch(`/api/alerts?${params.toString()}`, {
          cache: 'no-store',
        });
        const data = await res.json();

        if (!res.ok || !data.success) {
          throw new Error(data.error || `Failed to load alerts (${res.status})`);
        }

        setAlerts(Array.isArray(data.alerts) ? data.alerts : []);
        if (data.summary) setSummary(data.summary);
        if (Array.isArray(data.weeklyTrend)) setWeeklyTrend(data.weeklyTrend);
      } catch (err: unknown) {
        setError(err instanceof Error ? err.message : 'Unable to fetch persistent alerts.');
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [canEvaluateRules, fieldFilter, severityFilter, statusFilter]
  );

  useEffect(() => {
    fetchAlerts(false);
  }, [fetchAlerts]);

  const handleLifecycleAction = async (
    alertId: string,
    action: 'acknowledge' | 'resolve' | 'mute',
    payload?: Record<string, unknown>
  ) => {
    try {
      setBusyAlertId(alertId);
      setError(null);

      const res = await fetch(`/api/alerts/${encodeURIComponent(alertId)}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload || {}),
      });
      const data = await res.json();

      if (!res.ok || !data.success) {
        throw new Error(data.error || `Failed to ${action} alert.`);
      }

      if (action === 'acknowledge') triggerToast('Alert acknowledged and retained for monitoring.');
      else if (action === 'resolve') triggerToast('Alert resolved cleanly.');
      else triggerToast('Alert muted until scheduled expiration.');

      await fetchAlerts(false);
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Alert update failed.');
    } finally {
      setBusyAlertId(null);
    }
  };

  const usingSimulatedAlerts = !loading && !error && summary.total === 0 && alerts.length === 0;

  const illustrativeAlertsResult = useMemo(() => {
    if (!usingSimulatedAlerts) return null;
    return buildIllustrativeAlerts(nonDemoFields, fieldFilter, severityFilter, statusFilter);
  }, [usingSimulatedAlerts, nonDemoFields, fieldFilter, severityFilter, statusFilter]);

  const displayedAlerts: PersistentAlertItem[] = useMemo(() => {
    if (!usingSimulatedAlerts || !illustrativeAlertsResult) return alerts;
    return illustrativeAlertsResult.alerts.map((item) => ({
      id: item.id,
      fieldId: item.fieldId,
      fieldName: item.fieldName,
      ownerId: 'simulated',
      alertType: item.alertType,
      severity: item.severity,
      status: item.status,
      deduplicationKey: item.dedupeKey,
      title: item.title,
      message: item.message,
      occurrenceCount: item.occurrenceCount,
      firstOccurredAt: item.triggeredAt,
      lastOccurredAt: item.lastSeenAt,
      acknowledgedAt: item.acknowledgedAt,
      resolvedAt: item.resolvedAt,
      mutedUntil: item.mutedUntil,
      userRole: 'VIEWER',
      canOperate: false,
      metadata: item.metadata,
      isSimulated: true,
      dataOrigin: 'SIMULATED',
    }));
  }, [usingSimulatedAlerts, illustrativeAlertsResult, alerts]);

  const displayedSummary: AlertsSummaryCounts =
    usingSimulatedAlerts && illustrativeAlertsResult
      ? illustrativeAlertsResult.summary
      : summary;

  const displayedWeeklyTrend: WeeklyTrendPoint[] = useMemo(() => {
    if (!usingSimulatedAlerts || !illustrativeAlertsResult) return weeklyTrend;
    return illustrativeAlertsResult.weeklyTrend.map((b) => ({
      date: b.date,
      day: new Date(`${b.date}T00:00:00Z`).toLocaleDateString('en-US', {
        weekday: 'short',
        timeZone: 'UTC',
      }),
      count: b.total,
    }));
  }, [usingSimulatedAlerts, illustrativeAlertsResult, weeklyTrend]);

  const maxTrendCount = Math.max(...displayedWeeklyTrend.map((b) => b.count), 1);

  return (
    <div className="space-y-6">
      {/* Toast Notification */}
      <AnimatePresence>
        {toastMessage && (
          <motion.div
            initial={{ opacity: 0, y: -8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8 }}
            className="fixed top-20 right-6 z-50 px-4 py-2.5 rounded-panel bg-ink text-on-dark text-xs font-mono shadow-lg border border-line"
          >
            {toastMessage}
          </motion.div>
        )}
      </AnimatePresence>

      {/* Summary & Controls Header */}
      <div className="p-5 border border-line rounded-panel bg-surface space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <span className="text-[10px] uppercase font-mono tracking-wider text-muted block mb-0.5">
              RULE-BASED ALERT ENGINE LEDGER
            </span>
            <h3 className="font-display text-base font-bold text-ink">
              Persistent Field &amp; Irrigation Alerts
            </h3>
            <p className="text-[11px] text-muted mt-0.5">
              Evaluated strictly from verified LIVE_INGEST telemetry, sensor health, scheduled windows, and execution outcomes.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={refreshing || loading}
              onClick={() => fetchAlerts(true)}
              className="px-3 py-1.5 rounded-pill text-xs font-mono font-semibold border border-line bg-bg hover:border-sage text-ink disabled:opacity-50 transition-all"
            >
              {refreshing ? 'Evaluating Rules...' : canEvaluateRules ? 'Evaluate & Refresh' : 'Refresh'}
            </button>
          </div>
        </div>

        {/* Summary KPI Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 pt-1">
          <div className="p-2.5 rounded-[10px] border border-line bg-bg">
            <span className="text-[10px] font-mono text-muted uppercase block">Active</span>
            <span className="text-lg font-display font-bold text-ink">{displayedSummary.active}</span>
          </div>
          <div className="p-2.5 rounded-[10px] border border-line bg-bg">
            <span className="text-[10px] font-mono text-muted uppercase block">Critical Active</span>
            <span className="text-lg font-display font-bold text-amber-700">{displayedSummary.criticalActive}</span>
          </div>
          <div className="p-2.5 rounded-[10px] border border-line bg-bg">
            <span className="text-[10px] font-mono text-muted uppercase block">Acknowledged</span>
            <span className="text-lg font-display font-bold text-ink">{displayedSummary.acknowledged}</span>
          </div>
          <div className="p-2.5 rounded-[10px] border border-line bg-bg">
            <span className="text-[10px] font-mono text-muted uppercase block">Muted</span>
            <span className="text-lg font-display font-bold text-muted">{displayedSummary.muted}</span>
          </div>
          <div className="p-2.5 rounded-[10px] border border-line bg-bg">
            <span className="text-[10px] font-mono text-muted uppercase block">Resolved</span>
            <span className="text-lg font-display font-bold text-sage">{displayedSummary.resolved}</span>
          </div>
        </div>

        {/* 7-Day Occurrence Trend */}
        {displayedWeeklyTrend.length > 0 && (
          <div className="space-y-2 pt-2 border-t border-line/60">
            <div className="flex items-center justify-between text-[11px] font-mono text-muted">
              <span>
                7-Day Alert Occurrence Trend{usingSimulatedAlerts ? ' (Simulated Baseline)' : ''}
              </span>
              <span>
                {displayedSummary.total} {usingSimulatedAlerts ? 'simulated' : 'total stored'} alert(s)
              </span>
            </div>
            <div className="grid grid-cols-7 gap-2 items-end h-14 pt-1">
              {displayedWeeklyTrend.map((bucket) => {
                const heightPct = bucket.count === 0 ? 6 : Math.max(16, Math.round((bucket.count / maxTrendCount) * 100));
                return (
                  <div key={bucket.date} className="flex flex-col items-center justify-end h-full gap-1">
                    <div className="w-full bg-bg border border-line/60 rounded-t-[4px] h-10 flex items-end overflow-hidden">
                      <div
                        className={`w-full transition-all ${bucket.count > 0 ? 'bg-ink' : 'bg-line/40'}`}
                        style={{ height: `${heightPct}%` }}
                        title={`${bucket.date}: ${bucket.count} alert(s)`}
                      />
                    </div>
                    <span className="text-[10px] font-mono text-muted">
                      {bucket.day} ({bucket.count})
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {/* Filters Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-2 border-b border-line">
        <div className="flex flex-wrap items-center gap-1 p-1 rounded-pill border border-line bg-surface text-xs">
          {(
            [
              { id: 'OPEN', label: `Open (${displayedSummary.active + displayedSummary.acknowledged + displayedSummary.muted})` },
              { id: 'ACTIVE', label: `Active (${displayedSummary.active})` },
              { id: 'ACKNOWLEDGED', label: `Acknowledged (${displayedSummary.acknowledged})` },
              { id: 'MUTED', label: `Muted (${displayedSummary.muted})` },
              { id: 'RESOLVED', label: `Resolved (${displayedSummary.resolved})` },
              { id: 'ALL', label: `All (${displayedSummary.total})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`px-3 py-1 rounded-pill text-[11px] font-semibold transition-all ${
                statusFilter === tab.id
                  ? 'bg-ink text-on-dark shadow-xs'
                  : 'text-muted hover:text-ink'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
          <select
            aria-label="Filter by severity"
            value={severityFilter}
            onChange={(e) => setSeverityFilter(e.target.value as any)}
            className="px-3 py-1.5 rounded-pill border border-line bg-surface text-ink text-[11px]"
          >
            <option value="ALL">All Severities</option>
            <option value="CRITICAL">CRITICAL Only</option>
            <option value="WARNING">WARNING Only</option>
            <option value="INFO">INFO Only</option>
          </select>

          <select
            aria-label="Filter by field"
            value={fieldFilter}
            onChange={(e) => setFieldFilter(e.target.value)}
            className="px-3 py-1.5 rounded-pill border border-line bg-surface text-ink text-[11px]"
          >
            <option value="ALL">All Accessible Fields</option>
            {nonDemoFields.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Error Banner */}
      {error && (
        <div className="p-3.5 border border-amber-600/50 bg-amber-50/40 rounded-panel text-xs font-mono text-ink flex items-center justify-between gap-2">
          <span>Error loading or updating alerts: {error}</span>
          <button
            type="button"
            onClick={() => fetchAlerts(false)}
            className="px-2.5 py-1 rounded-pill border border-line bg-surface hover:border-ink text-[11px]"
          >
            Retry
          </button>
        </div>
      )}

      {/* Simulated Alerts Notice */}
      {usingSimulatedAlerts && (
        <div className="p-3 border border-amber-300 bg-amber-50/70 rounded-panel text-xs text-amber-950 flex flex-wrap items-center justify-between gap-2">
          <span className="font-mono font-semibold">SIMULATED PRESENTATION ALERTS</span>
          <span className="text-[11px]">
            No real persistent alerts exist in the database for this view. These deterministic illustrative alerts do not dispatch SMS, Email, or Web Push notifications.
          </span>
        </div>
      )}

      {/* Alerts List */}
      <div className="space-y-3">
        {loading ? (
          <div className="py-12 text-center text-xs font-mono text-muted border border-line rounded-panel">
            Loading persistent alerts...
          </div>
        ) : displayedAlerts.length === 0 ? (
          <div className="py-12 text-center text-xs text-muted border border-line rounded-panel space-y-1">
            <span className="text-base block">&#10003;</span>
            <p className="font-medium text-ink">No persistent alerts match the selected filter.</p>
            <p className="text-[11px]">
              Verified telemetry, sensor health, scheduled windows, and execution records are clear for this view.
            </p>
          </div>
        ) : (
          displayedAlerts.map((alert) => {
            const isResolved = alert.status === 'RESOLVED';
            const isMuted = alert.status === 'MUTED';
            const isBusy = busyAlertId === alert.id;
            const ruleId = typeof alert.metadata?.ruleId === 'string' ? alert.metadata.ruleId : alert.alertType;
            const selectedMuteMin = muteDurationByAlert[alert.id] ?? 120;

            return (
              <div
                key={alert.id}
                className={`p-4 border rounded-[12px] space-y-3 transition-all ${
                  isResolved
                    ? 'border-line/60 bg-surface/40 opacity-75'
                    : alert.severity === 'CRITICAL'
                    ? 'border-ink/40 bg-surface shadow-xs'
                    : 'border-line bg-surface shadow-xs hover:border-sage'
                }`}
              >
                {/* Header Row */}
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded-pill text-[10px] font-bold uppercase font-mono ${
                        alert.severity === 'CRITICAL'
                          ? 'bg-ink text-on-dark'
                          : alert.severity === 'WARNING'
                          ? 'border border-amber-600 text-amber-700'
                          : 'border border-sage text-sage'
                      }`}
                    >
                      {alert.severity}
                    </span>

                    <span
                      className={`px-2 py-0.5 rounded-pill text-[10px] font-mono uppercase ${
                        alert.status === 'ACTIVE'
                          ? 'bg-bg border border-ink/30 text-ink font-semibold'
                          : alert.status === 'ACKNOWLEDGED'
                          ? 'bg-bg border border-sage text-sage'
                          : alert.status === 'MUTED'
                          ? 'bg-bg border border-line text-muted'
                          : 'bg-bg border border-line text-sage'
                      }`}
                    >
                      {alert.status}
                    </span>

                    {alert.isSimulated && (
                      <span className="px-2 py-0.5 rounded-pill text-[10px] font-mono uppercase bg-amber-100 text-amber-900 border border-amber-300">
                        SIMULATED
                      </span>
                    )}

                    <span className="font-bold text-ink font-mono">
                      {ALERT_TYPE_LABELS[alert.alertType] || alert.alertType}
                    </span>

                    <span className="text-muted font-mono text-[11px]">
                      Field: {alert.fieldName}
                      {alert.sensorId ? ` · Sensor: ${alert.sensorId}` : ''}
                    </span>

                    {alert.occurrenceCount > 1 && (
                      <span className="px-1.5 py-0.5 rounded-[4px] bg-bg border border-line text-[10px] font-mono text-ink">
                        x{alert.occurrenceCount}
                      </span>
                    )}
                  </div>

                  <span className="text-muted font-mono text-[11px]">
                    Last: {formatShortTime(alert.lastOccurredAt)}
                  </span>
                </div>

                {/* Title & Message */}
                <div className="pl-2.5 border-l-2 border-line space-y-1">
                  <div className="text-xs font-semibold text-ink">{alert.title}</div>
                  <p className="text-xs text-muted leading-relaxed">{alert.message}</p>

                  {/* Observed vs Threshold Metrics */}
                  <div className="flex flex-wrap items-center gap-3 pt-1 text-[11px] font-mono text-muted">
                    {alert.metricName && alert.metricValue !== null && alert.metricValue !== undefined && (
                      <span>
                        Observed ({alert.metricName}):{' '}
                        <strong className="text-ink">{alert.metricValue}</strong>
                      </span>
                    )}
                    {alert.thresholdValue !== null && alert.thresholdValue !== undefined && (
                      <span>
                        Threshold: <strong className="text-ink">{alert.thresholdValue}</strong>
                      </span>
                    )}
                    <span>Rule: {ruleId}</span>
                    <span>First: {formatShortTime(alert.firstOccurredAt)}</span>
                    {alert.mutedUntil && isMuted && (
                      <span>Muted until: {formatShortTime(alert.mutedUntil)}</span>
                    )}
                    {alert.acknowledgedAt && (
                      <span>Ack: {formatShortTime(alert.acknowledgedAt)}</span>
                    )}
                    {alert.resolvedAt && (
                      <span>Resolved: {formatShortTime(alert.resolvedAt)}</span>
                    )}
                  </div>
                </div>

                {/* Actions Toolbar */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-line/60 text-xs font-mono">
                  <div className="flex flex-wrap items-center gap-2">
                    {alert.alertType.includes('MOISTURE') ||
                    alert.alertType.includes('SCHEDULE') ||
                    alert.alertType.includes('EXECUTION') ? (
                      <button
                        type="button"
                        onClick={() => onNavigate('schedule', alert.fieldId)}
                        className="px-3 py-1 rounded-pill text-[11px] font-semibold bg-ink text-on-dark hover:opacity-90 transition-all"
                      >
                        Open Schedules &amp; Execution &rarr;
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onNavigate('overview', alert.fieldId)}
                        className="px-3 py-1 rounded-pill text-[11px] font-semibold bg-ink text-on-dark hover:opacity-90 transition-all"
                      >
                        Inspect Field Telemetry &rarr;
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => onNavigate('settings', alert.fieldId)}
                      className="px-2.5 py-1 rounded-pill text-[11px] border border-line bg-bg text-muted hover:text-ink transition-all"
                    >
                      Alert Rules
                    </button>
                  </div>

                  {alert.canOperate ? (
                    <div className="flex flex-wrap items-center gap-2">
                      {(alert.status === 'ACTIVE' || alert.status === 'MUTED') && (
                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleLifecycleAction(alert.id, 'acknowledge')}
                          className="px-2.5 py-1 rounded-pill text-[11px] border border-line bg-bg hover:border-sage text-ink disabled:opacity-50"
                        >
                          Acknowledge
                        </button>
                      )}

                      {!isResolved && (
                        <>
                          <div className="flex items-center gap-1">
                            <select
                              aria-label={`Mute duration for ${alert.id}`}
                              value={selectedMuteMin}
                              disabled={isBusy}
                              onChange={(e) =>
                                setMuteDurationByAlert((prev) => ({
                                  ...prev,
                                  [alert.id]: Number(e.target.value),
                                }))
                              }
                              className="px-2 py-1 rounded-pill border border-line bg-bg text-[11px] text-ink"
                            >
                              {MUTE_OPTIONS.map((opt) => (
                                <option key={opt.minutes} value={opt.minutes}>
                                  {opt.label}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() =>
                                handleLifecycleAction(alert.id, 'mute', {
                                  muteMinutes: selectedMuteMin,
                                })
                              }
                              className="px-2.5 py-1 rounded-pill text-[11px] border border-line bg-bg hover:border-ink text-muted hover:text-ink disabled:opacity-50"
                            >
                              Apply Mute
                            </button>
                          </div>

                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() =>
                              handleLifecycleAction(alert.id, 'resolve', {
                                resolutionNote: 'Resolved via Sasyam AI Alerts Console',
                              })
                            }
                            className="px-2.5 py-1 rounded-pill text-[11px] border border-sage text-sage bg-bg hover:bg-sage/10 disabled:opacity-50"
                          >
                            Resolve
                          </button>
                        </>
                      )}
                    </div>
                  ) : (
                    <span className="px-2.5 py-1 rounded-pill text-[10px] border border-line bg-bg text-muted">
                      View-only access ({alert.userRole})
                    </span>
                  )}
                </div>
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
