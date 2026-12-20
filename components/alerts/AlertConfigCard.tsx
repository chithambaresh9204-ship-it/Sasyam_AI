'use client';

import React, { useCallback, useEffect, useState } from 'react';

interface FieldOption {
  id: string;
  name: string;
}

interface AlertConfigCardProps {
  fields: FieldOption[];
  onToast?: (message: string, type: 'success' | 'info' | 'error') => void;
}

type ValueSource = 'FIELD_OVERRIDE' | 'ACCOUNT_DEFAULT' | 'OPERATIONAL_DEFAULT' | 'UNCONFIGURED';

interface AlertConfigFormState {
  enabled: boolean;
  criticalMoistureThresholdPct: string;
  warningMoistureThresholdPct: string;
  excessiveMoistureThresholdPct: string;
  lowMoistureConsecutiveReadings: string;
  excessiveMoistureConsecutiveReadings: string;
  sensorOfflineMinutes: string;
  scheduleLeadMinutes: string;
  scheduleGraceMinutes: string;
  cooldownMinutes: string;
  executionInterruptedEnabled: boolean;
}

function toFormState(cfg: any): AlertConfigFormState {
  return {
    enabled: cfg?.enabled !== false,
    criticalMoistureThresholdPct:
      cfg?.criticalMoistureThresholdPct !== null && cfg?.criticalMoistureThresholdPct !== undefined
        ? String(cfg.criticalMoistureThresholdPct)
        : '',
    warningMoistureThresholdPct:
      cfg?.warningMoistureThresholdPct !== null && cfg?.warningMoistureThresholdPct !== undefined
        ? String(cfg.warningMoistureThresholdPct)
        : '',
    excessiveMoistureThresholdPct:
      cfg?.excessiveMoistureThresholdPct !== null && cfg?.excessiveMoistureThresholdPct !== undefined
        ? String(cfg.excessiveMoistureThresholdPct)
        : '',
    lowMoistureConsecutiveReadings: String(cfg?.lowMoistureConsecutiveReadings ?? 1),
    excessiveMoistureConsecutiveReadings: String(cfg?.excessiveMoistureConsecutiveReadings ?? 1),
    sensorOfflineMinutes: String(cfg?.sensorOfflineMinutes ?? 30),
    scheduleLeadMinutes: String(cfg?.scheduleLeadMinutes ?? 60),
    scheduleGraceMinutes: String(cfg?.scheduleGraceMinutes ?? 30),
    cooldownMinutes: String(cfg?.cooldownMinutes ?? 120),
    executionInterruptedEnabled: cfg?.executionInterruptedEnabled !== false,
  };
}

function SourceBadge({ source }: { source: ValueSource }) {
  if (source === 'FIELD_OVERRIDE') {
    return (
      <span className="px-2 py-0.5 rounded-pill text-[10px] font-semibold bg-emerald-100 text-emerald-800 border border-emerald-200">
        Overridden
      </span>
    );
  }
  if (source === 'ACCOUNT_DEFAULT') {
    return (
      <span className="px-2 py-0.5 rounded-pill text-[10px] font-semibold bg-stone-100 text-stone-700 border border-stone-200">
        Inherited from Account
      </span>
    );
  }
  if (source === 'UNCONFIGURED') {
    return (
      <span className="px-2 py-0.5 rounded-pill text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
        Not configured
      </span>
    );
  }
  return (
    <span className="px-2 py-0.5 rounded-pill text-[10px] font-semibold bg-stone-50 text-muted border border-line">
      Operational Default
    </span>
  );
}

export default function AlertConfigCard({ fields, onToast }: AlertConfigCardProps) {
  const [scope, setScope] = useState<'ACCOUNT' | 'FIELD'>('ACCOUNT');
  const [selectedFieldId, setSelectedFieldId] = useState<string>(fields[0]?.id || '');
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [role, setRole] = useState<'OWNER' | 'MANAGER' | 'VIEWER' | null>(null);
  const [referencePoints, setReferencePoints] = useState<{
    wiltingPointPct: number;
    fieldCapacityPct: number;
  } | null>(null);
  const [sources, setSources] = useState<Record<string, ValueSource>>({});
  const [form, setForm] = useState<AlertConfigFormState>(() => toFormState(null));
  const [savedForm, setSavedForm] = useState<AlertConfigFormState>(() => toFormState(null));
  const [dirtyKeys, setDirtyKeys] = useState<Set<string>>(new Set());
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!selectedFieldId && fields.length > 0) {
      setSelectedFieldId(fields[0].id);
    }
  }, [fields, selectedFieldId]);

  const notify = useCallback(
    (msg: string, type: 'success' | 'info' | 'error') => {
      if (onToast) onToast(msg, type);
    },
    [onToast]
  );

  const loadConfig = useCallback(async () => {
    setLoading(true);
    setErrorMsg(null);
    setStatusMsg(null);
    setDirtyKeys(new Set());
    try {
      if (scope === 'ACCOUNT') {
        const res = await fetch('/api/settings/alert-defaults');
        const json = await res.json();
        if (!res.ok || !json.success) {
          throw new Error(json.error || 'Failed to load account alert defaults');
        }
        const initial = toFormState(json.defaults);
        setForm(initial);
        setSavedForm(initial);
        setRole('OWNER');
        setReferencePoints(null);
        setSources({});
      } else {
        if (!selectedFieldId) {
          setLoading(false);
          return;
        }
        const res = await fetch(`/api/fields/${encodeURIComponent(selectedFieldId)}/alert-config`);
        const json = await res.json();
        if (!res.ok || !json.success) {
          throw new Error(json.error || 'Failed to load field alert configuration');
        }
        const initial = toFormState(json.effectiveConfig || json.config);
        setForm(initial);
        setSavedForm(initial);
        setRole(json.role || null);
        setReferencePoints(json.referencePoints || null);
        setSources(json.effectiveConfig?.sources || {});
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Unable to load alert condition configuration.');
    } finally {
      setLoading(false);
    }
  }, [scope, selectedFieldId]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const isReadOnly = scope === 'FIELD' && role === 'VIEWER';

  const updateFieldValue = <K extends keyof AlertConfigFormState>(
    key: K,
    value: AlertConfigFormState[K]
  ) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setDirtyKeys((prev) => {
      const next = new Set(prev);
      next.add(key);
      return next;
    });
    setErrorMsg(null);
    setStatusMsg(null);
  };

  const parseNumOrNull = (raw: string): number | null => {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    const num = Number(trimmed);
    return Number.isFinite(num) ? num : NaN;
  };

  const validateClientForm = (): string | null => {
    const crit = parseNumOrNull(form.criticalMoistureThresholdPct);
    const warn = parseNumOrNull(form.warningMoistureThresholdPct);
    const exc = parseNumOrNull(form.excessiveMoistureThresholdPct);
    if (Number.isNaN(crit) || Number.isNaN(warn) || Number.isNaN(exc)) {
      return 'Moisture thresholds must be valid numbers between 0 and 100, or blank.';
    }
    for (const [label, v] of [
      ['Critical moisture', crit],
      ['Warning moisture', warn],
      ['Excessive moisture', exc],
    ] as const) {
      if (v !== null && (v < 0 || v > 100)) {
        return `${label} threshold must be between 0% and 100%.`;
      }
    }
    if (crit !== null && warn !== null && crit >= warn) {
      return 'Critical moisture threshold must be strictly lower than Warning moisture threshold.';
    }
    if (warn !== null && exc !== null && warn >= exc) {
      return 'Warning moisture threshold must be strictly lower than Excessive moisture threshold.';
    }
    if (crit !== null && exc !== null && crit >= exc) {
      return 'Critical moisture threshold must be strictly lower than Excessive moisture threshold.';
    }
    const lowC = Number(form.lowMoistureConsecutiveReadings);
    const excC = Number(form.excessiveMoistureConsecutiveReadings);
    if (!Number.isInteger(lowC) || lowC < 1 || lowC > 10) {
      return 'Low moisture consecutive readings must be a whole number between 1 and 10.';
    }
    if (!Number.isInteger(excC) || excC < 1 || excC > 10) {
      return 'Excessive moisture consecutive readings must be a whole number between 1 and 10.';
    }
    const offline = Number(form.sensorOfflineMinutes);
    if (!Number.isInteger(offline) || offline < 1 || offline > 10080) {
      return 'Sensor offline duration must be a whole number between 1 and 10,080 minutes.';
    }
    const lead = Number(form.scheduleLeadMinutes);
    const grace = Number(form.scheduleGraceMinutes);
    if (!Number.isInteger(lead) || lead < 0 || lead > 1440) {
      return 'Schedule lead time must be between 0 and 1,440 minutes.';
    }
    if (!Number.isInteger(grace) || grace < 0 || grace > 1440) {
      return 'Schedule delay grace period must be between 0 and 1,440 minutes.';
    }
    const cooldown = Number(form.cooldownMinutes);
    if (!Number.isInteger(cooldown) || cooldown < 0 || cooldown > 10080) {
      return 'Alert cooldown must be between 0 and 10,080 minutes.';
    }
    return null;
  };

  const handleSave = async () => {
    if (isReadOnly) return;
    const clientErr = validateClientForm();
    if (clientErr) {
      setErrorMsg(clientErr);
      return;
    }

    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const fullPayload: Record<string, unknown> = {
        enabled: form.enabled,
        criticalMoistureThresholdPct: parseNumOrNull(form.criticalMoistureThresholdPct),
        warningMoistureThresholdPct: parseNumOrNull(form.warningMoistureThresholdPct),
        excessiveMoistureThresholdPct: parseNumOrNull(form.excessiveMoistureThresholdPct),
        lowMoistureConsecutiveReadings: Number(form.lowMoistureConsecutiveReadings),
        excessiveMoistureConsecutiveReadings: Number(form.excessiveMoistureConsecutiveReadings),
        sensorOfflineMinutes: Number(form.sensorOfflineMinutes),
        scheduleLeadMinutes: Number(form.scheduleLeadMinutes),
        scheduleGraceMinutes: Number(form.scheduleGraceMinutes),
        cooldownMinutes: Number(form.cooldownMinutes),
        executionInterruptedEnabled: form.executionInterruptedEnabled,
      };

      if (scope === 'ACCOUNT') {
        const res = await fetch('/api/settings/alert-defaults', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(fullPayload),
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          throw new Error(json.error || 'Failed to save account alert defaults');
        }
        const nextState = toFormState(json.defaults);
        setForm(nextState);
        setSavedForm(nextState);
        setDirtyKeys(new Set());
        setStatusMsg('Account-level alert defaults saved.');
        notify('Account alert defaults saved', 'success');
      } else {
        // Send only fields modified in this edit session so untouched inherited values stay inherited
        const patchPayload: Record<string, unknown> = {};
        dirtyKeys.forEach((k) => {
          patchPayload[k] = fullPayload[k];
        });
        const res = await fetch(
          `/api/fields/${encodeURIComponent(selectedFieldId)}/alert-config`,
          {
            method: 'PUT',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(patchPayload),
          }
        );
        const json = await res.json();
        if (!res.ok || !json.success) {
          throw new Error(json.error || 'Failed to save field alert overrides');
        }
        const nextState = toFormState(json.effectiveConfig || json.config);
        setForm(nextState);
        setSavedForm(nextState);
        setSources(json.effectiveConfig?.sources || {});
        setDirtyKeys(new Set());
        setStatusMsg('Field alert condition overrides saved.');
        notify('Field alert overrides saved', 'success');
      }
    } catch (err: any) {
      const msg = err?.message || 'Could not save alert configuration.';
      setErrorMsg(msg);
      notify(msg, 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleResetFieldSetting = async (key?: string) => {
    if (isReadOnly || scope !== 'FIELD' || !selectedFieldId) return;
    setSaving(true);
    setErrorMsg(null);
    setStatusMsg(null);
    try {
      const body = key ? { resetFields: [key] } : { resetAll: true };
      const res = await fetch(
        `/api/fields/${encodeURIComponent(selectedFieldId)}/alert-config`,
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }
      );
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || 'Failed to reset field setting');
      }
      const nextState = toFormState(json.effectiveConfig || json.config);
      setForm(nextState);
      setSavedForm(nextState);
      setSources(json.effectiveConfig?.sources || {});
      setDirtyKeys(new Set());
      setStatusMsg(key ? 'Setting restored to account default.' : 'All field overrides reset to account defaults.');
      notify('Restored to account default', 'info');
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to reset field setting.');
    } finally {
      setSaving(false);
    }
  };

  const renderFieldHeader = (label: string, key: keyof AlertConfigFormState) => {
    const src = sources[key];
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
        <span className="text-xs font-medium text-ink">{label}</span>
        {scope === 'FIELD' && src && (
          <div className="flex items-center gap-1.5">
            <SourceBadge source={src} />
            {src === 'FIELD_OVERRIDE' && !isReadOnly && (
              <button
                type="button"
                disabled={saving}
                onClick={() => void handleResetFieldSetting(key)}
                className="text-[10px] font-medium text-muted hover:text-ink underline"
              >
                Reset
              </button>
            )}
          </div>
        )}
      </div>
    );
  };

  return (
    <div className="border border-line rounded-panel p-6 space-y-5 bg-white">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-line">
        <div>
          <h3 className="font-display text-lg font-semibold text-ink">
            Alert Condition Configuration
          </h3>
          <p className="text-xs text-muted mt-0.5">
            Configure account-wide alert defaults and field-level overrides for moisture, sensor, schedule, and execution rules.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => setScope('ACCOUNT')}
            className={`px-3 py-1.5 rounded-pill text-xs font-semibold border transition-colors ${
              scope === 'ACCOUNT'
                ? 'bg-ink text-on-dark border-ink'
                : 'bg-bg text-ink border-line hover:border-sage'
            }`}
          >
            Account Defaults
          </button>
          <button
            type="button"
            onClick={() => setScope('FIELD')}
            disabled={fields.length === 0}
            className={`px-3 py-1.5 rounded-pill text-xs font-semibold border transition-colors disabled:opacity-50 ${
              scope === 'FIELD'
                ? 'bg-ink text-on-dark border-ink'
                : 'bg-bg text-ink border-line hover:border-sage'
            }`}
          >
            Field Overrides
          </button>
        </div>
      </div>

      {scope === 'FIELD' && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 p-3.5 rounded-[10px] bg-bg border border-line">
          <div className="flex items-center gap-3 flex-wrap">
            <label htmlFor="alert-config-field-select" className="text-xs font-semibold text-ink">
              Target Field
            </label>
            <select
              id="alert-config-field-select"
              value={selectedFieldId}
              onChange={(e) => setSelectedFieldId(e.target.value)}
              className="border border-line rounded-[8px] px-3 py-1.5 text-xs bg-white text-ink"
            >
              {fields.map((f) => (
                <option key={f.id} value={f.id}>
                  {f.name}
                </option>
              ))}
            </select>
            {referencePoints && (
              <span className="text-[11px] text-muted">
                Soil reference: PWP {referencePoints.wiltingPointPct}% &bull; FC {referencePoints.fieldCapacityPct}%
              </span>
            )}
          </div>
          {!isReadOnly && (
            <button
              type="button"
              disabled={saving || loading}
              onClick={() => void handleResetFieldSetting()}
              className="px-3 py-1.5 rounded-pill text-xs font-medium border border-line bg-white hover:bg-stone-50 text-ink disabled:opacity-50"
            >
              Reset All to Account Default
            </button>
          )}
        </div>
      )}

      {isReadOnly && (
        <div className="p-3 rounded-[10px] bg-amber-50 border border-amber-200 text-xs text-amber-900">
          Read-only access: VIEWER accounts can inspect effective alert conditions but cannot modify rules.
        </div>
      )}

      {errorMsg && (
        <div role="alert" className="p-3 rounded-[10px] bg-rose-50 border border-rose-200 text-xs text-rose-800">
          {errorMsg}
        </div>
      )}

      {statusMsg && (
        <div className="p-3 rounded-[10px] bg-emerald-50 border border-emerald-200 text-xs text-emerald-800">
          {statusMsg}
        </div>
      )}

      {loading ? (
        <p className="text-xs text-muted py-4">Loading alert condition configuration...</p>
      ) : (
        <div className="space-y-5">
          {/* Enablement & Cooldown */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-3.5 rounded-[10px] border border-line bg-bg/50">
              {renderFieldHeader('Alert Evaluation Enabled', 'enabled')}
              <label className="flex items-center gap-2 text-xs text-ink mt-1">
                <input
                  type="checkbox"
                  disabled={isReadOnly}
                  checked={form.enabled}
                  onChange={(e) => updateFieldValue('enabled', e.target.checked)}
                />
                <span>Evaluate alert rules for {scope === 'ACCOUNT' ? 'account fields' : 'this field'}</span>
              </label>
            </div>

            <div className="p-3.5 rounded-[10px] border border-line bg-bg/50">
              {renderFieldHeader('Alert Cooldown (minutes)', 'cooldownMinutes')}
              <input
                type="number"
                min={0}
                max={10080}
                disabled={isReadOnly}
                value={form.cooldownMinutes}
                onChange={(e) => updateFieldValue('cooldownMinutes', e.target.value)}
                className="w-full border border-line rounded-[8px] px-3 py-1.5 text-xs bg-white text-ink disabled:opacity-60"
              />
            </div>
          </div>

          {/* Low & Excessive Soil Moisture */}
          <div className="p-4 rounded-[10px] border border-line space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-ink">
                Soil Moisture Rules (% VWC, leave blank to keep unconfigured)
              </h4>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                {renderFieldHeader('Low Moisture Critical (%)', 'criticalMoistureThresholdPct')}
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.1"
                  disabled={isReadOnly}
                  placeholder="Unconfigured"
                  value={form.criticalMoistureThresholdPct}
                  onChange={(e) => updateFieldValue('criticalMoistureThresholdPct', e.target.value)}
                  className="w-full border border-line rounded-[8px] px-3 py-1.5 text-xs bg-white text-ink disabled:opacity-60"
                />
              </div>
              <div>
                {renderFieldHeader('Low Moisture Warning (%)', 'warningMoistureThresholdPct')}
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.1"
                  disabled={isReadOnly}
                  placeholder="Unconfigured"
                  value={form.warningMoistureThresholdPct}
                  onChange={(e) => updateFieldValue('warningMoistureThresholdPct', e.target.value)}
                  className="w-full border border-line rounded-[8px] px-3 py-1.5 text-xs bg-white text-ink disabled:opacity-60"
                />
              </div>
              <div>
                {renderFieldHeader('Excessive Moisture (%)', 'excessiveMoistureThresholdPct')}
                <input
                  type="number"
                  min={0}
                  max={100}
                  step="0.1"
                  disabled={isReadOnly}
                  placeholder="Unconfigured"
                  value={form.excessiveMoistureThresholdPct}
                  onChange={(e) => updateFieldValue('excessiveMoistureThresholdPct', e.target.value)}
                  className="w-full border border-line rounded-[8px] px-3 py-1.5 text-xs bg-white text-ink disabled:opacity-60"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-1">
              <div>
                {renderFieldHeader('Low Moisture Consecutive Valid Readings (1-10)', 'lowMoistureConsecutiveReadings')}
                <input
                  type="number"
                  min={1}
                  max={10}
                  disabled={isReadOnly}
                  value={form.lowMoistureConsecutiveReadings}
                  onChange={(e) => updateFieldValue('lowMoistureConsecutiveReadings', e.target.value)}
                  className="w-full border border-line rounded-[8px] px-3 py-1.5 text-xs bg-white text-ink disabled:opacity-60"
                />
              </div>
              <div>
                {renderFieldHeader('Excessive Moisture Consecutive Valid Readings (1-10)', 'excessiveMoistureConsecutiveReadings')}
                <input
                  type="number"
                  min={1}
                  max={10}
                  disabled={isReadOnly}
                  value={form.excessiveMoistureConsecutiveReadings}
                  onChange={(e) => updateFieldValue('excessiveMoistureConsecutiveReadings', e.target.value)}
                  className="w-full border border-line rounded-[8px] px-3 py-1.5 text-xs bg-white text-ink disabled:opacity-60"
                />
              </div>
            </div>
          </div>

          {/* Sensor Offline, Schedule Delay & Execution Interruption */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="p-4 rounded-[10px] border border-line space-y-3">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-ink">
                Sensor &amp; Schedule Timing
              </h4>
              <div>
                {renderFieldHeader('Sensor Offline Duration (minutes)', 'sensorOfflineMinutes')}
                <input
                  type="number"
                  min={1}
                  max={10080}
                  disabled={isReadOnly}
                  value={form.sensorOfflineMinutes}
                  onChange={(e) => updateFieldValue('sensorOfflineMinutes', e.target.value)}
                  className="w-full border border-line rounded-[8px] px-3 py-1.5 text-xs bg-white text-ink disabled:opacity-60"
                />
              </div>
              <div>
                {renderFieldHeader('Schedule Delay Grace Period (minutes)', 'scheduleGraceMinutes')}
                <input
                  type="number"
                  min={0}
                  max={1440}
                  disabled={isReadOnly}
                  value={form.scheduleGraceMinutes}
                  onChange={(e) => updateFieldValue('scheduleGraceMinutes', e.target.value)}
                  className="w-full border border-line rounded-[8px] px-3 py-1.5 text-xs bg-white text-ink disabled:opacity-60"
                />
              </div>
              <div>
                {renderFieldHeader('Schedule Lead Time (minutes)', 'scheduleLeadMinutes')}
                <input
                  type="number"
                  min={0}
                  max={1440}
                  disabled={isReadOnly}
                  value={form.scheduleLeadMinutes}
                  onChange={(e) => updateFieldValue('scheduleLeadMinutes', e.target.value)}
                  className="w-full border border-line rounded-[8px] px-3 py-1.5 text-xs bg-white text-ink disabled:opacity-60"
                />
              </div>
            </div>

            <div className="p-4 rounded-[10px] border border-line space-y-3">
              <h4 className="text-xs font-semibold uppercase tracking-wide text-ink">
                Irrigation Execution Interruption
              </h4>
              {renderFieldHeader('Execution Interruption & Partial-Run Alerts', 'executionInterruptedEnabled')}
              <label className="flex items-start gap-2 text-xs text-ink">
                <input
                  type="checkbox"
                  disabled={isReadOnly}
                  checked={form.executionInterruptedEnabled}
                  onChange={(e) => updateFieldValue('executionInterruptedEnabled', e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Raise WARNING alerts when an approved irrigation execution is interrupted or finishes as PARTIALLY_COMPLETED (preserves execution lifecycle validation).
                </span>
              </label>
            </div>
          </div>

          {!isReadOnly && (
            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-line">
              <button
                type="button"
                disabled={saving || dirtyKeys.size === 0}
                onClick={() => {
                  setForm(savedForm);
                  setDirtyKeys(new Set());
                  setErrorMsg(null);
                  setStatusMsg(null);
                }}
                className="px-4 py-2 rounded-pill text-xs font-medium border border-line bg-bg text-ink hover:bg-stone-100 disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={saving || (scope === 'FIELD' && dirtyKeys.size === 0)}
                onClick={() => void handleSave()}
                className="px-5 py-2 rounded-pill text-xs font-semibold bg-ink text-on-dark hover:bg-ink/90 disabled:opacity-50"
              >
                {saving
                  ? 'Saving...'
                  : scope === 'ACCOUNT'
                  ? 'Save Account Defaults'
                  : 'Save Field Overrides'}
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
