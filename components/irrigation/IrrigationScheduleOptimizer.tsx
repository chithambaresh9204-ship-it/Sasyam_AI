'use client';

import { useEffect, useMemo, useState } from 'react';
import { getIrrigationMethodReference } from '@/lib/agronomy/irrigation-methods';

type ScheduleExplanation = {
  mode?: string;
  irrigation_method?: string | null;
  irrigation_method_label?: string | null;
  irrigation_method_confirmed?: boolean;
  published_efficiency_reference_pct?: number | null;
  published_efficiency_note?: string | null;
  cycle_group_id?: string | null;
  cycle_index?: number;
  total_cycles?: number;
  max_cycle_duration_min?: number | null;
  split_reason?: string | null;
  absorption_interval?: {
    minutes?: number | null;
    status?: string;
    basis?: string;
    is_estimate?: boolean | null;
    reason?: string;
    limitations?: string[];
  } | null;
  selected_slot_score?: number | null;
  score_breakdown?: Record<string, { score: number; max: number; detail: string }> | null;
  effective_temp_c?: number | null;
  effective_wind_kmh?: number | null;
  hourly_weather_available?: boolean;
  alternative_slots?: Array<{
    start_time: string;
    end_time: string;
    date: string;
    shift: string;
    score: number;
  }>;
  weather_considerations?: {
    hourly_weather_available?: boolean;
    daily_temp_min_c?: number | null;
    daily_temp_max_c?: number | null;
    daily_rainfall_mm?: number | null;
    daily_rain_probability_pct?: number | null;
    et0_mm_day?: number | null;
  } | null;
  operating_restriction_note?: string | null;
  missing_data?: string[];
  limitations?: string[];
  soak_status?: string;
  soak_reason?: string;
};

type ScheduleRow = {
  id: string;
  optimizer_slot_id?: string | null;
  field_id: string;
  field_name: string;
  status: string;
  source?: string;
  scheduled_time: string | null;
  duration_minutes: number | null;
  water_depth_mm: number;
  water_volume_liters: number;
  configuration_required?: boolean;
  flow_rate_snapshot_lpm?: number | null;
  water_available_liters?: number | null;
  reason?: string | null;
  prediction_id?: string | null;
  prediction_action?: string | null;
  current_soil_moisture_pct?: number | null;
  predicted_soil_moisture_pct?: number | null;
  expected_rainfall_mm?: number | null;
  priority?: string | null;
  data_origin?: string | null;
  start_time?: string;
  end_time?: string;
  irrigation_method?: string | null;
  field_irrigation_method?: string | null;
  field_irrigation_method_confirmed?: boolean | number | null;
  cycle_group_id?: string | null;
  cycle_index?: number | null;
  total_cycles?: number | null;
  soak_interval_minutes?: number | null;
  explanation_json?: string | ScheduleExplanation | null;
  explanation?: ScheduleExplanation | null;
  userRole?: 'OWNER' | 'MANAGER' | 'VIEWER' | null;
};

type OptimizationSlot = Omit<ScheduleRow, 'id' | 'scheduled_time' | 'duration_minutes'> & {
  id?: string;
  slot_id: string;
  date: string;
  target_depth_mm: number;
  target_volume_liters: number;
  status: string;
  scheduled_time?: string;
  duration_minutes?: number;
};

type BlockedField = {
  field_id: string;
  field_name?: string;
  status: string;
  reason: string;
  recommended_method?: string | null;
};

type OptimizationResult = {
  onDemand?: boolean;
  predictionId?: string | null;
  optimized_plan?: {
    horizon_hours: number;
    total_fields_analyzed: number;
    fields_requiring_irrigation: number;
    critical_fields: number;
    total_planned_water_liters: number;
    total_required_water_liters?: number;
    scheduled_slots: OptimizationSlot[];
    configuration_required_fields?: BlockedField[];
    method_confirmation_required_fields?: BlockedField[];
    plans: Array<{
      optimization_metadata: {
        field_id: string;
        field_name: string;
        data_origin?: string;
        irrigation_method?: string | null;
        irrigation_method_confirmed?: boolean;
        max_cycle_duration_min?: number | null;
        hourly_weather_available?: boolean;
        missing_data?: string[];
      };
      summary_metrics?: {
        total_required_water_liters?: number;
        total_weekly_depth_mm?: number;
        total_pump_runtime_minutes?: number;
        total_cycles?: number;
      };
      immediate_advisory?: {
        action?: string;
        inputMoisturePct?: number;
        effectiveRainMm?: number;
        reason?: string;
      };
      soil_moisture_7day_trajectory?: Array<{
        date: string;
        projected_vwc_pct: number;
      }>;
    }>;
  };
  blocked_fields?: BlockedField[];
  insertedCount?: number;
  cancelledCount?: number;
};

function parseExplanation(row: {
  explanation?: ScheduleExplanation | null;
  explanation_json?: string | ScheduleExplanation | null;
}): ScheduleExplanation | null {
  if (row.explanation && typeof row.explanation === 'object') return row.explanation;
  if (!row.explanation_json) return null;
  if (typeof row.explanation_json === 'object') return row.explanation_json;
  try {
    return JSON.parse(row.explanation_json) as ScheduleExplanation;
  } catch {
    return null;
  }
}

function methodLabel(methodId?: string | null): string {
  if (!methodId) return 'Unconfirmed Method';
  return getIrrigationMethodReference(methodId)?.displayName || methodId;
}

const priorityClasses: Record<string, string> = {
  CRITICAL: 'bg-red-100 text-red-800 border-red-200',
  HIGH: 'bg-orange-100 text-orange-800 border-orange-200',
  MEDIUM: 'bg-amber-100 text-amber-800 border-amber-200',
  LOW: 'bg-sage/15 text-sage border-sage/30',
};

function localDateTimeValue(value: string) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '';
  const offset = date.getTimezoneOffset() * 60000;
  return new Date(date.getTime() - offset).toISOString().slice(0, 16);
}

function priorityClass(priority?: string | null) {
  return priorityClasses[String(priority || 'LOW').toUpperCase()] || priorityClasses.LOW;
}

export default function IrrigationScheduleOptimizer({
  initialFieldId,
  availableWater,
  onAvailableWaterChange,
  refreshToken,
}: {
  initialFieldId?: string;
  availableWater: string;
  onAvailableWaterChange: (value: string) => void;
  refreshToken: number;
}) {
  const [schedules, setSchedules] = useState<ScheduleRow[]>([]);
  const [executions, setExecutions] = useState<any[]>([]);
  const [cycleGroups, setCycleGroups] = useState<any[]>([]);
  const [optimization, setOptimization] = useState<OptimizationResult | null>(null);
  const [horizonHours, setHorizonHours] = useState(48);
  const [replacePending, setReplacePending] = useState(false);
  const [selectedFieldId, setSelectedFieldId] = useState(initialFieldId || '');
  const [selectedScheduleId, setSelectedScheduleId] = useState('');
  const [selectedPreviewSlotId, setSelectedPreviewSlotId] = useState('');
  const [editTime, setEditTime] = useState('');
  const [editDuration, setEditDuration] = useState('');
  const [execStart, setExecStart] = useState('');
  const [execEnd, setExecEnd] = useState('');
  const [execDuration, setExecDuration] = useState('');
  const [execVolume, setExecVolume] = useState('');
  const [execOrigin, setExecOrigin] = useState<'FARMER_REPORTED' | 'OPERATOR_ENTERED' | 'SENSOR_MEASURED'>('FARMER_REPORTED');
  const [execDeviationReason, setExecDeviationReason] = useState('');
  const [execNotes, setExecNotes] = useState('');
  const [outcomeVolume, setOutcomeVolume] = useState('');
  const [outcomeDuration, setOutcomeDuration] = useState('');
  const [outcomeMoistureBefore, setOutcomeMoistureBefore] = useState('');
  const [outcomeMoistureAfter, setOutcomeMoistureAfter] = useState('');
  const [outcomeFeedback, setOutcomeFeedback] = useState('');
  const [outcomeOrigin, setOutcomeOrigin] = useState<'FARMER_REPORTED' | 'OPERATOR_ENTERED' | 'SENSOR_MEASURED'>('FARMER_REPORTED');
  const [loading, setLoading] = useState(false);
  const [savingId, setSavingId] = useState('');
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (initialFieldId) setSelectedFieldId(initialFieldId);
  }, [initialFieldId]);

  const refreshExecutions = async () => {
    try {
      const response = await fetch('/api/irrigation/executions', { cache: 'no-store' });
      const result = await response.json();
      if (response.ok && result.success && Array.isArray(result.data)) {
        setExecutions(result.data);
        setCycleGroups(Array.isArray(result.cycleGroups) ? result.cycleGroups : []);
      }
    } catch {
      // Preserve UI responsiveness if executions endpoint is temporarily unavailable
    }
  };

  const refreshSchedules = async () => {
    const response = await fetch('/api/irrigation/schedules', { cache: 'no-store' });
    const result = await response.json();
    if (!response.ok || !result.success || !Array.isArray(result.data)) {
      throw new Error(result.error || 'Unable to retrieve irrigation schedules.');
    }
    setSchedules(result.data);
    await refreshExecutions();
  };

  useEffect(() => {
    refreshSchedules().catch((loadError: Error) => setError(loadError.message));
    if (refreshToken > 0) setOptimization(null);
  }, [refreshToken]);

  const actionableRows = useMemo(
    () => schedules.filter((schedule) => ['RECOMMENDED', 'SCHEDULED', 'ACTIVE'].includes(schedule.status)),
    [schedules]
  );
  const previewSlots = optimization?.optimized_plan?.scheduled_slots || [];
  const previewSlotKeys = new Set(
    previewSlots.flatMap((slot) =>
      optimization?.onDemand
        ? [
            `on-demand:${slot.field_id}:${slot.slot_id}`,
            ...(optimization.predictionId ? [`on-demand:${slot.field_id}:${optimization.predictionId}:${slot.slot_id}`] : []),
          ]
        : [`optimizer:${slot.field_id}:${slot.slot_id}`]
    )
  );
  const persistedRows = actionableRows
    .filter((schedule) => !schedule.optimizer_slot_id || !previewSlotKeys.has(schedule.optimizer_slot_id))
    .map((schedule) => ({
        ...schedule,
        target_depth_mm: schedule.water_depth_mm,
        target_volume_liters: schedule.water_volume_liters,
        slot_id: schedule.id,
        date:
          schedule.scheduled_time?.slice(0, 10) ||
          schedule.optimizer_slot_id?.match(/SLOT-(\d{4}-\d{2}-\d{2})/)?.[1] ||
          '',
      }));
  const displayRows = [...previewSlots, ...persistedRows];
  const selectedSchedule = schedules.find((schedule) => schedule.id === selectedScheduleId);
  const selectedPreviewSlot = previewSlots.find((slot) => slot.slot_id === selectedPreviewSlotId);
  const selectedPlan = optimization?.optimized_plan?.plans.find(
    (plan) => plan.optimization_metadata.field_id === selectedFieldId
  );
  const selectedBlocked = optimization?.blocked_fields?.find((field) => field.field_id === selectedFieldId);

  const runOptimization = async () => {
    setLoading(true);
    setError('');
    setNotice('');
    try {
      const trimmedBudget = availableWater.trim();
      const parsedBudget = trimmedBudget ? Number(trimmedBudget) : null;
      if (parsedBudget !== null && (!Number.isFinite(parsedBudget) || parsedBudget <= 0)) {
        throw new Error('If specified, Available water (L) must be a positive number.');
      }

      const response = await fetch('/api/irrigation/optimize', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          horizonHours,
          ...(parsedBudget !== null ? { waterAvailableLiters: parsedBudget } : {}),
          replacePending,
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Schedule optimization failed.');
      }
      setOptimization(result);
      setNotice(
        `${result.insertedCount || 0} recommendation(s) saved, ${result.updatedCount || 0} updated. ${result.cancelledCount || 0} prior pending recommendation(s) replaced.`
      );
      await refreshSchedules();
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Schedule optimization failed.');
    } finally {
      setLoading(false);
    }
  };

  const selectSchedule = (schedule: ScheduleRow) => {
    setSelectedFieldId(schedule.field_id);
    setSelectedScheduleId(schedule.id);
    setSelectedPreviewSlotId('');
    setEditTime(schedule.scheduled_time ? localDateTimeValue(schedule.scheduled_time) : '');
    setEditDuration(schedule.duration_minutes === null ? '' : String(schedule.duration_minutes));
    const existingExec = executionByScheduleId.get(schedule.id);
    setExecStart(existingExec?.actualStartTime ? localDateTimeValue(existingExec.actualStartTime) : '');
    setExecEnd(existingExec?.actualEndTime ? localDateTimeValue(existingExec.actualEndTime) : '');
    setExecDuration(existingExec?.actualDurationMinutes != null ? String(existingExec.actualDurationMinutes) : '');
    setExecVolume(existingExec?.actualVolumeLiters != null ? String(existingExec.actualVolumeLiters) : '');
    setExecDeviationReason(existingExec?.deviationReason || '');
    setExecNotes(existingExec?.farmerNotes || '');
    setOutcomeVolume(existingExec?.actualVolumeLiters != null ? String(existingExec.actualVolumeLiters) : '');
    setOutcomeDuration(existingExec?.actualDurationMinutes != null ? String(existingExec.actualDurationMinutes) : '');
    setOutcomeMoistureBefore('');
    setOutcomeMoistureAfter('');
    setOutcomeFeedback('');
  };

  const executionByScheduleId = useMemo(() => {
    const map = new Map<string, any>();
    for (const exec of executions) {
      const existing = map.get(exec.scheduleId);
      if (!existing || (existing.executionStatus === 'CANCELLED' && exec.executionStatus !== 'CANCELLED')) {
        map.set(exec.scheduleId, exec);
      }
    }
    return map;
  }, [executions]);

  const createExecution = async (
    schedule: ScheduleRow,
    targetStatus: 'PENDING' | 'IN_PROGRESS' | 'SKIPPED' | 'CANCELLED'
  ) => {
    setSavingId(schedule.id);
    setError('');
    setNotice('');
    try {
      const payload: Record<string, unknown> = {
        scheduleId: schedule.id,
        executionStatus: targetStatus,
        dataOrigin: execOrigin,
      };
      if (targetStatus === 'IN_PROGRESS') {
        payload.actualStartTime = execStart ? new Date(execStart).toISOString() : new Date().toISOString();
      }
      if (execDeviationReason.trim()) payload.deviationReason = execDeviationReason.trim();
      if (execNotes.trim()) payload.farmerNotes = execNotes.trim();
      const response = await fetch('/api/irrigation/executions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Failed to record execution.');
      }
      setNotice(`Execution recorded as ${targetStatus}.`);
      await refreshSchedules();
    } catch (execErr) {
      setError(execErr instanceof Error ? execErr.message : 'Failed to record execution.');
    } finally {
      setSavingId('');
    }
  };

  const transitionExecution = async (
    execution: any,
    targetStatus: 'IN_PROGRESS' | 'COMPLETED' | 'PARTIALLY_COMPLETED' | 'SKIPPED' | 'CANCELLED'
  ) => {
    setSavingId(execution.scheduleId);
    setError('');
    setNotice('');
    try {
      const payload: Record<string, unknown> = {
        executionStatus: targetStatus,
        dataOrigin: execOrigin,
      };
      if (targetStatus === 'IN_PROGRESS') {
        payload.actualStartTime = execStart ? new Date(execStart).toISOString() : new Date().toISOString();
      } else if (targetStatus === 'COMPLETED' || targetStatus === 'PARTIALLY_COMPLETED') {
        const startIso = execStart
          ? new Date(execStart).toISOString()
          : execution.actualStartTime || new Date(Date.now() - 60000).toISOString();
        const endIso = execEnd ? new Date(execEnd).toISOString() : new Date().toISOString();
        payload.actualStartTime = startIso;
        payload.actualEndTime = endIso;
        if (execDuration.trim()) payload.actualDurationMinutes = Number(execDuration);
        if (execVolume.trim()) payload.actualVolumeLiters = Number(execVolume);
      }
      if (execDeviationReason.trim()) payload.deviationReason = execDeviationReason.trim();
      if (execNotes.trim()) payload.farmerNotes = execNotes.trim();

      const response = await fetch(`/api/irrigation/executions/${encodeURIComponent(execution.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Failed to update execution.');
      }
      setNotice(`Execution updated to ${targetStatus}.`);
      await refreshSchedules();
    } catch (execErr) {
      setError(execErr instanceof Error ? execErr.message : 'Failed to update execution.');
    } finally {
      setSavingId('');
    }
  };

  const submitOutcomeForExecution = async (execution: any) => {
    setSavingId(execution.scheduleId);
    setError('');
    setNotice('');
    try {
      const payload: Record<string, unknown> = {
        fieldId: execution.fieldId,
        scheduleId: execution.scheduleId,
        executionId: execution.id,
        predictionId: execution.predictionId || undefined,
        irrigationMethod: execution.actualIrrigationMethod || execution.plannedIrrigationMethod || undefined,
        actualIrrigationAt: execution.actualEndTime || execution.actualStartTime || new Date().toISOString(),
        dataOrigin: outcomeOrigin,
      };
      if (outcomeVolume.trim()) payload.actualVolumeLiters = Number(outcomeVolume);
      if (outcomeDuration.trim()) payload.actualDurationMinutes = Number(outcomeDuration);
      if (outcomeMoistureBefore.trim()) payload.observedMoistureBeforePct = Number(outcomeMoistureBefore);
      if (outcomeMoistureAfter.trim()) payload.observedMoistureAfterPct = Number(outcomeMoistureAfter);
      if (outcomeFeedback.trim()) payload.farmerFeedback = outcomeFeedback.trim();

      const response = await fetch('/api/irrigation/outcomes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const result = await response.json();
      if (!response.ok || !result.success) {
        throw new Error(result.error || 'Failed to submit irrigation outcome.');
      }
      setNotice(`Outcome submitted (${result.reviewStatus} / ${result.eligibilityStatus}).`);
      await refreshSchedules();
    } catch (outErr) {
      setError(outErr instanceof Error ? outErr.message : 'Failed to submit outcome.');
    } finally {
      setSavingId('');
    }
  };

  const updateSchedule = async () => {
    if (!selectedSchedule) return;
    setSavingId(selectedSchedule.id);
    setError('');
    try {
      const response = await fetch(`/api/irrigation/schedules/${encodeURIComponent(selectedSchedule.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scheduledTime: new Date(editTime).toISOString(),
          durationMinutes: Number(editDuration),
        }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error || 'Schedule update failed.');
      setNotice('Schedule updated. Active or completed cycles were not changed.');
      await refreshSchedules();
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : 'Schedule update failed.');
    } finally {
      setSavingId('');
    }
  };

  const changeScheduleStatus = async (schedule: ScheduleRow, status: 'SCHEDULED' | 'CANCELLED') => {
    setSavingId(schedule.id);
    setError('');
    try {
      const response = await fetch(`/api/irrigation/schedules/${encodeURIComponent(schedule.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status }),
      });
      const result = await response.json();
      if (!response.ok || !result.success) throw new Error(result.error || 'Schedule update failed.');
      setNotice(status === 'CANCELLED' ? 'Recommendation cancelled.' : 'Recommendation confirmed as scheduled.');
      await refreshSchedules();
    } catch (updateError) {
      setError(updateError instanceof Error ? updateError.message : 'Schedule update failed.');
    } finally {
      setSavingId('');
    }
  };

  const confirmCycleGroup = async (groupRows: ScheduleRow[]) => {
    const eligible = groupRows.filter(
      (row) =>
        row.status === 'RECOMMENDED' &&
        !row.configuration_required &&
        ['LIVE_INGEST', 'SIMULATED'].includes(String(row.data_origin || '').toUpperCase())
    );
    if (eligible.length === 0) return;
    setSavingId(eligible[0].id);
    setError('');
    try {
      for (const row of eligible) {
        const res = await fetch(`/api/irrigation/schedules/${encodeURIComponent(row.id)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: 'SCHEDULED' }),
        });
        const json = await res.json();
        if (!res.ok || !json.success) {
          throw new Error(json.error || `Failed to confirm cycle ${row.cycle_index || 1}.`);
        }
      }
      setNotice(`Confirmed ${eligible.length} cycle(s) as scheduled.`);
      await refreshSchedules();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Group confirmation failed.');
    } finally {
      setSavingId('');
    }
  };

  const plannedRows = displayRows.filter((row) =>
    previewSlots.length
      ? row.status !== 'ADEQUATE_MOISTURE'
      : Boolean(row.scheduled_time) || Boolean(row.configuration_required)
  );
  const timelineRows = plannedRows.filter((row) =>
    ['RECOMMENDED', 'SCHEDULED', 'ACTIVE'].includes(row.status) &&
    Boolean(row.scheduled_time)
  );
  const analyzed = optimization?.optimized_plan?.total_fields_analyzed || 0;
  const fieldsNeedingWater = optimization?.optimized_plan?.fields_requiring_irrigation || 0;
  const critical = optimization?.optimized_plan?.critical_fields || 0;
  const plannedWater = optimization?.optimized_plan?.total_planned_water_liters || 0;
  const requiredWater = optimization?.optimized_plan?.total_required_water_liters || 0;
  const upcomingCount = schedules.filter((schedule) => ['RECOMMENDED', 'SCHEDULED', 'ACTIVE'].includes(schedule.status)).length;
  const blockedFields = optimization?.blocked_fields || [];
  const configurationRequiredFields = optimization?.optimized_plan?.configuration_required_fields || [];
  const methodConfirmationRequiredFields = optimization?.optimized_plan?.method_confirmation_required_fields || [];

  const activeInspectionRow = selectedSchedule || selectedPreviewSlot || null;
  const selectedExecution = selectedSchedule ? executionByScheduleId.get(selectedSchedule.id) || null : null;
  const activeExplanation = activeInspectionRow ? parseExplanation(activeInspectionRow) : null;
  const activeCycleGroupSiblings = useMemo(() => {
    if (!activeInspectionRow?.cycle_group_id) return activeInspectionRow ? [activeInspectionRow] : [];
    const targetGroup = activeInspectionRow.cycle_group_id;
    const fromSchedules = schedules.filter(
      (s) => s.cycle_group_id === targetGroup && ['RECOMMENDED', 'SCHEDULED', 'ACTIVE'].includes(s.status)
    );
    if (fromSchedules.length > 0) {
      return [...fromSchedules].sort((a, b) => Number(a.cycle_index || 1) - Number(b.cycle_index || 1));
    }
    const fromPreview = previewSlots.filter((s) => s.cycle_group_id === targetGroup);
    return [...fromPreview].sort((a, b) => Number(a.cycle_index || 1) - Number(b.cycle_index || 1));
  }, [activeInspectionRow, schedules, previewSlots]);

  return (
    <div className="space-y-5">
      <div className="p-5 border border-line rounded-panel bg-surface space-y-4">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h3 className="font-display text-lg font-semibold text-ink">Optimized irrigation plan</h3>
            <p className="text-xs text-muted mt-1">
              Uses the existing predictor, verified weather, measured field flow, and a shared-pump allocation.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-3">
            <label className="text-xs text-muted">
              Available water budget (L, optional)
              <input
                type="number"
                min="1"
                step="1"
                value={availableWater}
                onChange={(event) => onAvailableWaterChange(event.target.value)}
                placeholder="No tank cap"
                className="mt-1 block w-36 rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink"
              />
            </label>
            <label className="text-xs text-muted">
              Horizon
              <select
                value={horizonHours}
                onChange={(event) => setHorizonHours(Number(event.target.value))}
                className="mt-1 block rounded-lg border border-line bg-white px-3 py-2 text-sm text-ink"
              >
                <option value={24}>Next 24 hours</option>
                <option value={48}>Next 48 hours</option>
                <option value={168}>Next 7 days</option>
              </select>
            </label>
            <label className="flex items-center gap-2 pb-2 text-xs text-muted">
              <input
                type="checkbox"
                checked={replacePending}
                onChange={(event) => setReplacePending(event.target.checked)}
              />
              Replace pending optimizer recommendations
            </label>
            <button
              type="button"
              onClick={runOptimization}
              disabled={loading}
              className="rounded-pill bg-ink px-4 py-2.5 text-xs font-semibold text-on-dark transition-opacity hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {loading ? 'Optimizing…' : 'Generate optimized plan'}
            </button>
          </div>
        </div>
        <p className="text-[11px] text-muted">
          No flow-rate, water-budget, sensor, or forecast estimates are substituted. Recommendations remain unconfirmed until a farmer schedules them.
        </p>
        {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
        {notice && <p role="status" className="text-sm text-sage">{notice}</p>}
      </div>

      <section className="grid grid-cols-2 gap-3 xl:grid-cols-6">
        {[
          ['Fields analyzed', analyzed],
          ['Need irrigation', fieldsNeedingWater],
          ['Critical priority', critical],
          ['Water required', `${Number(requiredWater).toLocaleString()} L`],
          ['Planned water', `${Number(plannedWater).toLocaleString()} L`],
          ['Upcoming activities', upcomingCount],
        ].map(([label, value]) => (
          <div key={String(label)} className="rounded-panel border border-line bg-surface p-4">
            <span className="block text-[10px] font-medium uppercase tracking-wider text-muted">{label}</span>
            <span className="mt-1 block font-display text-2xl font-semibold text-ink">{value}</span>
          </div>
        ))}
      </section>

      <section className="space-y-3">
        <div>
          <h3 className="font-display text-lg font-semibold text-ink">Field-wise irrigation schedule</h3>
          <p className="text-xs text-muted">Prediction-linked recommendations, allocated by priority within low-evaporation windows.</p>
        </div>
        {plannedRows.length ? (
          <div className="overflow-x-auto rounded-panel border border-line">
            <table className="w-full min-w-[1240px] text-left text-xs">
              <thead className="border-b border-line bg-ink/5 text-muted">
                <tr>
                  <th className="p-3">Field &amp; Method</th>
                  <th className="p-3">Cycle</th>
                  <th className="p-3">Priority</th>
                  <th className="p-3">Start / end</th>
                  <th className="p-3">Duration</th>
                  <th className="p-3">Soak wait</th>
                  <th className="p-3">Water</th>
                  <th className="p-3">Flow (L/min)</th>
                  <th className="p-3">Status</th>
                  <th className="p-3">Reason</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {plannedRows.map((row) => {
                  const schedule = schedules.find((item) => item.id === row.id);
                  const scheduleTime = row.scheduled_time || `${row.date}T${row.start_time || '00:00'}:00`;
                  const allocated =
                    ['RECOMMENDED', 'SCHEDULED', 'ACTIVE'].includes(row.status) &&
                    !row.configuration_required &&
                    Boolean(row.scheduled_time);
                  const rowExpl = parseExplanation(row);
                  const effMethod = row.irrigation_method || rowExpl?.irrigation_method || row.field_irrigation_method || null;
                  const cycleIdx = row.cycle_index ?? rowExpl?.cycle_index;
                  const cycleTotal = row.total_cycles ?? rowExpl?.total_cycles;
                  return (
                    <tr
                      key={row.id || row.slot_id}
                      onClick={() => {
                        if (schedule) selectSchedule(schedule);
                        else {
                          setSelectedFieldId(row.field_id);
                          setSelectedScheduleId('');
                          setSelectedPreviewSlotId(row.slot_id);
                        }
                      }}
                      className="cursor-pointer hover:bg-ink/5"
                    >
                      <td className="p-3">
                        <div className="font-medium text-ink">{row.field_name}</div>
                        <div className="text-[10px] text-muted mt-0.5">
                          {effMethod ? methodLabel(effMethod) : 'Method unconfirmed'}
                          {row.prediction_action ? ` · ${row.prediction_action.replace(/_/g, ' ')}` : ''}
                        </div>
                      </td>
                      <td className="p-3 font-mono">
                        {cycleIdx && cycleTotal ? `${cycleIdx} of ${cycleTotal}` : '1 of 1'}
                      </td>
                      <td className="p-3">
                        <span className={`rounded-pill border px-2 py-1 text-[10px] font-semibold ${priorityClass(row.priority)}`}>
                          {row.priority || 'LOW'}
                        </span>
                      </td>
                      <td className="p-3 font-mono">
                        {row.status === 'RAIN_SKIPPED'
                          ? 'Postponed — rain'
                          : allocated
                          ? `${new Date(scheduleTime).toLocaleString([], { dateStyle: 'short', timeStyle: 'short' })}${row.end_time ? ` – ${row.end_time}` : ''}`
                          : row.status === 'FLOW_RATE_REQUIRED' || row.configuration_required
                          ? 'Pending Configuration'
                          : 'Not allocated'}
                      </td>
                      <td className="p-3">
                        {row.status === 'FLOW_RATE_REQUIRED' || row.configuration_required || row.duration_minutes == null
                          ? 'Pending Configuration'
                          : `${row.duration_minutes} min`}
                      </td>
                      <td className="p-3 text-muted">
                        {row.soak_interval_minutes != null
                          ? `${row.soak_interval_minutes} min`
                          : rowExpl?.absorption_interval?.status === 'UNAVAILABLE'
                          ? 'Unavailable'
                          : '—'}
                      </td>
                      <td className="p-3">{Number(row.target_volume_liters || row.water_volume_liters || 0).toLocaleString()} L</td>
                      <td className="p-3">{row.flow_rate_snapshot_lpm ?? 'Not Configured'}</td>
                      <td className="p-3">
                        <div>
                          {row.status === 'FLOW_RATE_REQUIRED' || row.configuration_required
                            ? 'Pending Configuration'
                            : row.status === 'RECOMMENDED'
                            ? 'Pending'
                            : row.status}
                        </div>
                        {'id' in row && row.id && executionByScheduleId.get(row.id) && (
                          <div className="mt-1 inline-block rounded-pill border border-line bg-bg px-2 py-0.5 text-[10px] font-mono text-ink">
                            Exec: {executionByScheduleId.get(row.id).executionStatus}
                          </div>
                        )}
                      </td>
                      <td className="max-w-64 p-3" title={row.reason || ''}>{row.reason || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="rounded-panel border border-line bg-surface/40 p-5 text-sm text-muted">
            No schedule has passed the required sensor, verified-weather, water-budget, and conflict checks.
          </div>
        )}
        {methodConfirmationRequiredFields.length > 0 && (
          <div className="rounded-panel border border-amber-700/30 bg-amber-50/40 p-4">
            <h4 className="text-sm font-semibold text-ink">Irrigation method confirmation recommended</h4>
            <ul className="mt-2 space-y-1.5 text-xs text-ink">
              {methodConfirmationRequiredFields.map((field) => (
                <li key={field.field_id}>
                  <span className="font-semibold">{field.field_name || field.field_id}:</span> {field.reason}
                </li>
              ))}
            </ul>
          </div>
        )}
        {blockedFields.length > 0 && (
          <div className="rounded-panel border border-line bg-bg p-4">
            <h4 className="text-sm font-semibold text-ink">Fields not scheduled</h4>
            <ul className="mt-2 space-y-2 text-xs text-muted">
              {blockedFields.map((field) => (
                <li key={field.field_id}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedFieldId(field.field_id);
                      setSelectedScheduleId('');
                    }}
                    className="font-medium text-ink underline decoration-dotted"
                  >
                    {field.field_name || field.field_id}
                  </button>
                  {`: ${field.reason}`}
                </li>
              ))}
            </ul>
          </div>
        )}
        {configurationRequiredFields.length > 0 && (
          <div className="rounded-panel border border-line bg-bg p-4">
            <h4 className="text-sm font-semibold text-ink">Water need calculated; scheduling configuration needed</h4>
            <ul className="mt-2 space-y-2 text-xs text-muted">
              {configurationRequiredFields.map((field) => (
                <li key={field.field_id}>
                  <button
                    type="button"
                    onClick={() => {
                      setSelectedFieldId(field.field_id);
                      setSelectedScheduleId('');
                    }}
                    className="font-medium text-ink underline decoration-dotted"
                  >
                    {field.field_name || field.field_id}
                  </button>
                  {`: ${field.reason}`}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>

      <section className="space-y-3">
        <div>
          <h3 className="font-display text-lg font-semibold text-ink">Irrigation timeline</h3>
          <p className="text-xs text-muted">Local-day view; resource conflicts are withheld instead of overlapping the shared pump.</p>
        </div>
        {timelineRows.length ? (
          <div className="space-y-3">
            {Array.from(new Set(timelineRows.map((row) => row.date || row.scheduled_time?.slice(0, 10) || ''))).map((date) => {
              const rows = timelineRows.filter((row) => (row.date || row.scheduled_time?.slice(0, 10) || '') === date);
              return (
                <div key={date} className="rounded-panel border border-line bg-surface p-4">
                  <div className="mb-3 text-xs font-semibold text-ink">{date}</div>
                  <div className="relative h-14 rounded-lg bg-ink/5">
                    {[0, 6, 12, 18, 24].map((hour) => (
                      <div key={hour} className="absolute inset-y-0 border-l border-line/70" style={{ left: `${(hour / 24) * 100}%` }}>
                        <span className="absolute -top-4 -translate-x-1/2 text-[9px] text-muted">{String(hour).padStart(2, '0')}:00</span>
                      </div>
                    ))}
                    {rows.map((row) => {
                      const time = row.scheduled_time || `${row.date}T${row.start_time || '00:00'}:00`;
                      const start = new Date(time);
                      const minutes = start.getHours() * 60 + start.getMinutes();
                      const left = Math.min(99, (minutes / 1440) * 100);
                      const width = Math.max(2, Math.min(100 - left, ((row.duration_minutes || 1) / 1440) * 100));
                      return (
                        <button
                          key={row.id || row.slot_id}
                          type="button"
                          title={`${row.field_name}: ${row.duration_minutes} min, ${row.status}`}
                          onClick={() => {
                            const schedule = schedules.find((item) => item.id === row.id);
                            if (schedule) selectSchedule(schedule);
                            else {
                              setSelectedFieldId(row.field_id);
                              setSelectedPreviewSlotId(row.slot_id);
                            }
                          }}
                          className={`absolute top-3 h-8 overflow-hidden rounded-md border px-1 text-left text-[9px] font-semibold ${priorityClass(row.priority)}`}
                          style={{ left: `${left}%`, width: `${width}%` }}
                        >
                          {row.field_name}
                        </button>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <p className="rounded-panel border border-line p-4 text-xs text-muted">The timeline will appear when verified recommendations are available.</p>
        )}
      </section>

      <section className="rounded-panel border border-line bg-surface p-5">
        <h3 className="font-display text-lg font-semibold text-ink">Schedule details &amp; cycle explanation</h3>
        {selectedSchedule ? (
          <div className="mt-3 grid gap-5 lg:grid-cols-[1fr_auto]">
            <div className="space-y-4 text-xs text-muted">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <p><span className="font-semibold text-ink">Field:</span> {selectedSchedule.field_name} ({selectedSchedule.field_id})</p>
                <p><span className="font-semibold text-ink">Irrigation method:</span> {methodLabel(selectedSchedule.irrigation_method || activeExplanation?.irrigation_method || selectedSchedule.field_irrigation_method)} {(selectedSchedule.irrigation_method || activeExplanation?.irrigation_method) ? '(Confirmed)' : '(Confirmation Required)'}</p>
                <p><span className="font-semibold text-ink">Cycle water:</span> {Number(selectedSchedule.water_volume_liters || 0).toLocaleString()} L ({selectedSchedule.water_depth_mm} mm)</p>
                <p><span className="font-semibold text-ink">Cycle count:</span> Cycle {selectedSchedule.cycle_index ?? activeExplanation?.cycle_index ?? 1} of {selectedSchedule.total_cycles ?? activeExplanation?.total_cycles ?? 1} (Max cycle {activeExplanation?.max_cycle_duration_min ?? 60} min)</p>
                <p><span className="font-semibold text-ink">Total group volume:</span> {activeCycleGroupSiblings.reduce((s, r) => s + Number(r.water_volume_liters || 0), 0).toLocaleString()} L ({activeCycleGroupSiblings.reduce((s, r) => s + Number(r.duration_minutes || 0), 0)} min total)</p>
                <p><span className="font-semibold text-ink">Measured flow:</span> {selectedSchedule.flow_rate_snapshot_lpm != null ? `${selectedSchedule.flow_rate_snapshot_lpm} L/min` : 'Not Configured'}</p>
                <p><span className="font-semibold text-ink">Moisture trajectory:</span> {selectedSchedule.current_soil_moisture_pct ?? '—'}% → {selectedSchedule.predicted_soil_moisture_pct ?? '—'}%</p>
                <p><span className="font-semibold text-ink">Available water budget:</span> {selectedSchedule.water_available_liters != null ? `${Number(selectedSchedule.water_available_liters).toLocaleString()} L` : 'Unconfigured'}</p>
              </div>

              {activeCycleGroupSiblings.length > 0 && (
                <div className="rounded-lg border border-line bg-bg p-3 space-y-2">
                  <span className="font-mono text-[10px] uppercase tracking-wider text-muted block">
                    Cycle Sequence &amp; Soil Absorption Intervals
                  </span>
                  <div className="space-y-1.5">
                    {activeCycleGroupSiblings.map((cyc) => {
                      const cycExpl = parseExplanation(cyc);
                      const cycStart = cyc.scheduled_time ? new Date(cyc.scheduled_time) : null;
                      const cycEnd = cycStart && cyc.duration_minutes ? new Date(cycStart.getTime() + cyc.duration_minutes * 60000) : null;
                      return (
                        <div key={cyc.id || cyc.cycle_index} className="flex flex-wrap items-center justify-between gap-2 border-b border-line/60 pb-1.5 last:border-b-0 last:pb-0">
                          <span className="font-medium text-ink">
                            Cycle {cyc.cycle_index || 1}: {cycStart ? cycStart.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : 'Pending'}
                            {cycEnd ? ` – ${cycEnd.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}
                            {` (${cyc.duration_minutes ?? '—'}m · ${Number(cyc.water_volume_liters || 0).toLocaleString()} L)`}
                          </span>
                          <span className="text-[11px] text-muted">
                            {cyc.soak_interval_minutes != null
                              ? `Wait ${cyc.soak_interval_minutes}m absorption (${cycExpl?.absorption_interval?.is_estimate ? 'reference estimate' : 'measured'})`
                              : cycExpl?.absorption_interval?.status === 'UNAVAILABLE'
                              ? 'Absorption unavailable'
                              : Number(cyc.cycle_index || 1) < Number(cyc.total_cycles || 1)
                              ? 'Sequential pause'
                              : 'Final cycle'}
                          </span>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {activeExplanation && (
                <div className="rounded-lg border border-line bg-bg p-3 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-mono text-[10px] uppercase tracking-wider text-muted">
                      Scheduling Explanation &amp; Time-Slot Score
                    </span>
                    {activeExplanation.selected_slot_score != null && (
                      <span className="rounded-pill border border-sage/40 bg-sage/10 px-2 py-0.5 text-[10px] font-mono text-ink">
                        Slot Score: {activeExplanation.selected_slot_score}/100
                      </span>
                    )}
                  </div>
                  {activeExplanation.split_reason && (
                    <p><span className="font-semibold text-ink">Cycle splitting:</span> {activeExplanation.split_reason}</p>
                  )}
                  {activeExplanation.absorption_interval?.reason && (
                    <p><span className="font-semibold text-ink">Absorption interval:</span> {activeExplanation.absorption_interval.reason}</p>
                  )}
                  {activeExplanation.score_breakdown && (
                    <ul className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-[11px]">
                      {Object.entries(activeExplanation.score_breakdown).map(([factor, info]) => (
                        <li key={factor} className="rounded border border-line/70 bg-surface px-2 py-1">
                          <span className="font-semibold text-ink">{factor.replace(/_/g, ' ')}: {info.score}/{info.max}</span>
                          <span className="block text-muted">{info.detail}</span>
                        </li>
                      ))}
                    </ul>
                  )}
                  {activeExplanation.alternative_slots && activeExplanation.alternative_slots.length > 0 && (
                    <div>
                      <span className="font-semibold text-ink block mb-1">Alternative suitable time slots:</span>
                      <div className="flex flex-wrap gap-1.5">
                        {activeExplanation.alternative_slots.map((alt, idx) => (
                          <span key={idx} className="rounded-pill border border-line bg-surface px-2.5 py-0.5 text-[10px] font-mono text-ink">
                            {alt.date} {alt.start_time}–{alt.end_time} ({alt.shift}, {alt.score}/100)
                          </span>
                        ))}
                      </div>
                    </div>
                  )}
                  {activeExplanation.weather_considerations && (
                    <p>
                      <span className="font-semibold text-ink">Weather context:</span>{' '}
                      Temp {activeExplanation.weather_considerations.daily_temp_min_c ?? '—'}–{activeExplanation.weather_considerations.daily_temp_max_c ?? '—'}°C,{' '}
                      Rain {activeExplanation.weather_considerations.daily_rainfall_mm ?? 0}mm ({activeExplanation.weather_considerations.daily_rain_probability_pct ?? 0}%),{' '}
                      ET0 {activeExplanation.weather_considerations.et0_mm_day ?? '—'} mm/day ·{' '}
                      {activeExplanation.hourly_weather_available ? 'Hourly forecast used' : 'Hourly forecast unavailable (daily fallback)'}
                    </p>
                  )}
                  {activeExplanation.missing_data && activeExplanation.missing_data.length > 0 && (
                    <p className="text-[11px] text-amber-800">
                      <span className="font-semibold">Missing data &amp; limitations:</span> {activeExplanation.missing_data.join(' ')}
                    </p>
                  )}
                </div>
              )}

              <p><span className="font-semibold text-ink">Reason:</span> {selectedSchedule.reason || 'No reason recorded.'}</p>
            </div>
            {['RECOMMENDED', 'SCHEDULED'].includes(selectedSchedule.status) && selectedSchedule.userRole === 'VIEWER' && (
              <p className="mt-2 text-xs text-muted">
                Read-only viewer access: schedule edits and execution controls require OWNER or MANAGER permissions.
              </p>
            )}
            {['RECOMMENDED', 'SCHEDULED'].includes(selectedSchedule.status) && selectedSchedule.userRole !== 'VIEWER' && (
              <div className="flex flex-col gap-2">
                {selectedSchedule.configuration_required ? (
                  <p className="max-w-56 text-[10px] text-amber-700">
                    Configure a measured field flow rate, then regenerate this saved recommendation before scheduling.
                  </p>
                ) : (
                  <>
                    <label className="text-[11px] text-muted">
                      Start time
                      <input
                        type="datetime-local"
                        value={editTime}
                        onChange={(event) => setEditTime(event.target.value)}
                        className="mt-1 block rounded-lg border border-line bg-white px-2 py-1.5 text-xs text-ink"
                      />
                    </label>
                    <label className="text-[11px] text-muted">
                      Duration (minutes)
                      <input
                        type="number"
                        min="1"
                        max="1440"
                        value={editDuration}
                        onChange={(event) => setEditDuration(event.target.value)}
                        className="mt-1 block w-full rounded-lg border border-line bg-white px-2 py-1.5 text-xs text-ink"
                      />
                    </label>
                    <button
                      type="button"
                      disabled={savingId === selectedSchedule.id}
                      onClick={updateSchedule}
                      className="rounded-pill border border-line px-3 py-2 text-xs font-semibold text-ink disabled:opacity-50"
                    >
                      Save changes
                    </button>
                  </>
                )}
                {selectedSchedule.status === 'RECOMMENDED' &&
                  !selectedSchedule.configuration_required &&
                  ['LIVE_INGEST', 'SIMULATED'].includes(String(selectedSchedule.data_origin || '').toUpperCase()) && (
                  <>
                    <button
                      type="button"
                      disabled={savingId === selectedSchedule.id}
                      onClick={() => changeScheduleStatus(selectedSchedule, 'SCHEDULED')}
                      className="rounded-pill bg-sage px-3 py-2 text-xs font-semibold text-white disabled:opacity-50"
                    >
                      Confirm schedule
                    </button>
                    {activeCycleGroupSiblings.filter((s) => s.status === 'RECOMMENDED' && 'id' in s && Boolean(s.id)).length > 1 && (
                      <button
                        type="button"
                        disabled={Boolean(savingId)}
                        onClick={() =>
                          confirmCycleGroup(
                            activeCycleGroupSiblings.filter((s): s is ScheduleRow => 'id' in s && Boolean(s.id))
                          )
                        }
                        className="rounded-pill border border-sage px-3 py-1.5 text-[11px] font-semibold text-ink hover:bg-sage/10 disabled:opacity-50"
                      >
                        Confirm all {activeCycleGroupSiblings.filter((s) => s.status === 'RECOMMENDED' && 'id' in s && Boolean(s.id)).length} cycles
                      </button>
                    )}
                  </>
                )}
                {selectedSchedule.status === 'RECOMMENDED' &&
                  !selectedSchedule.configuration_required &&
                  !['LIVE_INGEST', 'SIMULATED'].includes(String(selectedSchedule.data_origin || '').toUpperCase()) && (
                  <p className="max-w-48 text-[10px] text-amber-700">
                    Demo or unverified inputs remain advisory-only and cannot be confirmed operationally.
                  </p>
                )}
                <button
                  type="button"
                  disabled={savingId === selectedSchedule.id}
                  onClick={() => changeScheduleStatus(selectedSchedule, 'CANCELLED')}
                  className="rounded-pill border border-red-200 px-3 py-2 text-xs font-semibold text-red-700 disabled:opacity-50"
                >
                  Cancel recommendation
                </button>
              </div>
            )}
            {selectedSchedule.status === 'SCHEDULED' && selectedSchedule.userRole !== 'VIEWER' && (
              <div className="mt-4 w-full rounded-lg border border-line bg-bg p-3.5 space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <span className="font-mono text-[10px] uppercase tracking-wider text-muted block">
                      Real-World Execution Tracking (Phase 2D)
                    </span>
                    <span className="font-semibold text-ink">
                      Planned: {selectedSchedule.duration_minutes ?? '—'} min · {Number(selectedSchedule.water_volume_liters || 0).toLocaleString()} L
                    </span>
                  </div>
                  <span className="rounded-pill border border-line bg-surface px-2.5 py-0.5 font-mono text-[11px] font-semibold text-ink">
                    Execution: {selectedExecution ? selectedExecution.executionStatus : 'NOT_STARTED'}
                  </span>
                </div>

                {selectedExecution && (
                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 rounded border border-line bg-surface p-2.5 text-[11px]">
                    <div>
                      <span className="text-muted block">Actual Duration</span>
                      <span className="font-semibold text-ink">
                        {selectedExecution.comparison?.formatted?.actualDurationLabel || 'Not available'}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted block">Actual Water Volume</span>
                      <span className="font-semibold text-ink">
                        {selectedExecution.comparison?.formatted?.actualVolumeLabel || 'Not available'}
                      </span>
                    </div>
                    <div>
                      <span className="text-muted block">Data Origin</span>
                      <span className="font-mono text-ink">{selectedExecution.dataOrigin}</span>
                    </div>
                  </div>
                )}

                {(!selectedExecution || ['PENDING', 'IN_PROGRESS'].includes(selectedExecution.executionStatus)) && (
                  <div className="space-y-2.5">
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2">
                      <label className="text-[11px] text-muted">
                        Actual Start
                        <input
                          type="datetime-local"
                          value={execStart}
                          onChange={(e) => setExecStart(e.target.value)}
                          className="mt-1 block w-full rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                        />
                      </label>
                      <label className="text-[11px] text-muted">
                        Actual End
                        <input
                          type="datetime-local"
                          value={execEnd}
                          onChange={(e) => setExecEnd(e.target.value)}
                          className="mt-1 block w-full rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                        />
                      </label>
                      <label className="text-[11px] text-muted">
                        Measured Duration (min, optional)
                        <input
                          type="number"
                          min="1"
                          placeholder="Not available"
                          value={execDuration}
                          onChange={(e) => setExecDuration(e.target.value)}
                          className="mt-1 block w-full rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                        />
                      </label>
                      <label className="text-[11px] text-muted">
                        Measured Volume (L, optional)
                        <input
                          type="number"
                          min="1"
                          placeholder="Not available"
                          value={execVolume}
                          onChange={(e) => setExecVolume(e.target.value)}
                          className="mt-1 block w-full rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                        />
                      </label>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <label className="text-[11px] text-muted">
                        Provenance
                        <select
                          value={execOrigin}
                          onChange={(e) => setExecOrigin(e.target.value as any)}
                          className="mt-1 block w-full rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                        >
                          <option value="FARMER_REPORTED">Farmer Reported</option>
                          <option value="OPERATOR_ENTERED">Operator Entered</option>
                          <option value="SENSOR_MEASURED">Sensor Measured</option>
                        </select>
                      </label>
                      <label className="text-[11px] text-muted">
                        Deviation / Skip Reason (optional)
                        <input
                          type="text"
                          placeholder="e.g. Pump interrupted, rain arrived"
                          value={execDeviationReason}
                          onChange={(e) => setExecDeviationReason(e.target.value)}
                          className="mt-1 block w-full rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                        />
                      </label>
                      <label className="text-[11px] text-muted">
                        Notes (optional)
                        <input
                          type="text"
                          placeholder="Field observation"
                          value={execNotes}
                          onChange={(e) => setExecNotes(e.target.value)}
                          className="mt-1 block w-full rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                        />
                      </label>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {!selectedExecution && (
                        <>
                          <button
                            type="button"
                            disabled={savingId === selectedSchedule.id}
                            onClick={() => createExecution(selectedSchedule, 'IN_PROGRESS')}
                            className="rounded-pill bg-sage px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                          >
                            Start Execution
                          </button>
                          <button
                            type="button"
                            disabled={savingId === selectedSchedule.id}
                            onClick={() => createExecution(selectedSchedule, 'SKIPPED')}
                            className="rounded-pill border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink disabled:opacity-50"
                          >
                            Mark Skipped
                          </button>
                        </>
                      )}
                      {selectedExecution?.executionStatus === 'PENDING' && (
                        <>
                          <button
                            type="button"
                            disabled={savingId === selectedSchedule.id}
                            onClick={() => transitionExecution(selectedExecution, 'IN_PROGRESS')}
                            className="rounded-pill bg-sage px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                          >
                            Start Execution
                          </button>
                          <button
                            type="button"
                            disabled={savingId === selectedSchedule.id}
                            onClick={() => transitionExecution(selectedExecution, 'SKIPPED')}
                            className="rounded-pill border border-line bg-surface px-3 py-1.5 text-xs font-semibold text-ink disabled:opacity-50"
                          >
                            Mark Skipped
                          </button>
                        </>
                      )}
                      {selectedExecution?.executionStatus === 'IN_PROGRESS' && (
                        <>
                          <button
                            type="button"
                            disabled={savingId === selectedSchedule.id}
                            onClick={() => transitionExecution(selectedExecution, 'COMPLETED')}
                            className="rounded-pill bg-sage px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                          >
                            Mark Completed
                          </button>
                          <button
                            type="button"
                            disabled={savingId === selectedSchedule.id}
                            onClick={() => transitionExecution(selectedExecution, 'PARTIALLY_COMPLETED')}
                            className="rounded-pill border border-amber-700/40 bg-amber-50/40 px-3 py-1.5 text-xs font-semibold text-ink disabled:opacity-50"
                          >
                            Mark Partial
                          </button>
                        </>
                      )}
                      {selectedExecution && ['PENDING', 'IN_PROGRESS'].includes(selectedExecution.executionStatus) && (
                        <button
                          type="button"
                          disabled={savingId === selectedSchedule.id}
                          onClick={() => transitionExecution(selectedExecution, 'CANCELLED')}
                          className="rounded-pill border border-red-200 px-3 py-1.5 text-xs font-semibold text-red-700 disabled:opacity-50"
                        >
                          Cancel Execution
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {selectedExecution && ['COMPLETED', 'PARTIALLY_COMPLETED', 'SKIPPED'].includes(selectedExecution.executionStatus) && (
                  <div className="border-t border-line pt-3 space-y-2">
                    {selectedExecution.linkedOutcome ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                        <span className="font-semibold text-ink">
                          Outcome recorded ({selectedExecution.linkedOutcome.reviewStatus} · {selectedExecution.linkedOutcome.eligibilityStatus})
                        </span>
                        <span className="text-muted">
                          Before/After moisture:{' '}
                          {selectedExecution.linkedOutcome.observedMoistureBeforePct ?? 'Not available'}% →{' '}
                          {selectedExecution.linkedOutcome.observedMoistureAfterPct ?? 'Not available'}%
                        </span>
                      </div>
                    ) : (
                      <div className="space-y-2">
                        <span className="font-semibold text-ink block text-[11px]">
                          Record Observed Outcome &amp; Farmer Feedback
                        </span>
                        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-2">
                          <input
                            type="number"
                            min="1"
                            placeholder="Actual Vol (L)"
                            value={outcomeVolume}
                            onChange={(e) => setOutcomeVolume(e.target.value)}
                            className="rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                          />
                          <input
                            type="number"
                            min="1"
                            placeholder="Actual Dur (min)"
                            value={outcomeDuration}
                            onChange={(e) => setOutcomeDuration(e.target.value)}
                            className="rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                          />
                          <input
                            type="number"
                            min="0"
                            max="100"
                            placeholder="Moisture Before %"
                            value={outcomeMoistureBefore}
                            onChange={(e) => setOutcomeMoistureBefore(e.target.value)}
                            className="rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                          />
                          <input
                            type="number"
                            min="0"
                            max="100"
                            placeholder="Moisture After %"
                            value={outcomeMoistureAfter}
                            onChange={(e) => setOutcomeMoistureAfter(e.target.value)}
                            className="rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                          />
                          <select
                            value={outcomeOrigin}
                            onChange={(e) => setOutcomeOrigin(e.target.value as any)}
                            className="rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                          >
                            <option value="FARMER_REPORTED">Farmer Reported</option>
                            <option value="OPERATOR_ENTERED">Operator Entered</option>
                            <option value="SENSOR_MEASURED">Sensor Measured</option>
                          </select>
                        </div>
                        <div className="flex flex-wrap gap-2">
                          <input
                            type="text"
                            placeholder="Observed crop/soil response feedback..."
                            value={outcomeFeedback}
                            onChange={(e) => setOutcomeFeedback(e.target.value)}
                            className="flex-1 min-w-48 rounded border border-line bg-surface px-2 py-1 text-xs text-ink"
                          />
                          <button
                            type="button"
                            disabled={savingId === selectedSchedule.id}
                            onClick={() => submitOutcomeForExecution(selectedExecution)}
                            className="rounded-pill bg-sage px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50"
                          >
                            Submit Outcome
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        ) : selectedPreviewSlot ? (
          <div className="mt-3 space-y-2 text-xs text-muted">
            <p><span className="font-semibold text-ink">Field:</span> {selectedPreviewSlot.field_name}</p>
            <p><span className="font-semibold text-ink">Irrigation method:</span> {methodLabel(selectedPreviewSlot.irrigation_method || activeExplanation?.irrigation_method)}</p>
            <p><span className="font-semibold text-ink">Cycle:</span> {selectedPreviewSlot.cycle_index ?? 1} of {selectedPreviewSlot.total_cycles ?? 1} {selectedPreviewSlot.soak_interval_minutes != null ? `(Wait ${selectedPreviewSlot.soak_interval_minutes}m absorption)` : ''}</p>
            <p><span className="font-semibold text-ink">Water:</span> {Number(selectedPreviewSlot.target_volume_liters || 0).toLocaleString()} L ({selectedPreviewSlot.target_depth_mm} mm)</p>
            <p><span className="font-semibold text-ink">Recommended time:</span> {selectedPreviewSlot.scheduled_time || 'Not allocated'}</p>
            {activeExplanation?.alternative_slots && activeExplanation.alternative_slots.length > 0 && (
              <p><span className="font-semibold text-ink">Alternatives:</span> {activeExplanation.alternative_slots.map((a) => `${a.date} ${a.start_time}–${a.end_time} (${a.score}/100)`).join(', ')}</p>
            )}
            <p><span className="font-semibold text-ink">Reason:</span> {selectedPreviewSlot.reason}</p>
          </div>
        ) : selectedPlan ? (
          <div className="mt-3 space-y-2 text-xs text-muted">
            <p><span className="font-semibold text-ink">Field:</span> {selectedPlan.optimization_metadata.field_name}</p>
            <p><span className="font-semibold text-ink">Irrigation method:</span> {methodLabel(selectedPlan.optimization_metadata.irrigation_method)}</p>
            <p><span className="font-semibold text-ink">Current moisture:</span> {selectedPlan.immediate_advisory?.inputMoisturePct ?? 'Unavailable'}%</p>
            <p><span className="font-semibold text-ink">Total demand:</span> {Number(selectedPlan.summary_metrics?.total_required_water_liters || 0).toLocaleString()} L ({selectedPlan.summary_metrics?.total_cycles ?? 0} cycle(s), max {selectedPlan.optimization_metadata.max_cycle_duration_min ?? 60} min)</p>
            {selectedPlan.optimization_metadata.missing_data && selectedPlan.optimization_metadata.missing_data.length > 0 && (
              <p><span className="font-semibold text-ink">Missing data / limitations:</span> {selectedPlan.optimization_metadata.missing_data.join(' ')}</p>
            )}
            <p>{selectedPlan.immediate_advisory?.reason || 'No irrigation requirement was returned for this field.'}</p>
          </div>
        ) : selectedBlocked ? (
          <p className="mt-3 text-xs text-muted">
            {selectedBlocked.field_name || selectedBlocked.field_id}: {selectedBlocked.reason}
          </p>
        ) : (
          <p className="mt-3 text-xs text-muted">Select a field or schedule to view its sensor, prediction, cycle breakdown, weather, and allocation details.</p>
        )}
      </section>

      {cycleGroups.length > 0 && (
        <section className="rounded-panel border border-line bg-surface p-5 space-y-3">
          <div>
            <span className="font-mono text-[10px] uppercase tracking-wider text-muted block">
              Cycle-Group Execution Summary
            </span>
            <h3 className="font-display text-base font-semibold text-ink">
              Multi-Cycle Completion Rollup
            </h3>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            {cycleGroups.map((cg: any) => (
              <div key={cg.cycleGroupId} className="rounded-lg border border-line bg-bg p-3.5 space-y-1.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-ink">
                    {cg.fieldName || cg.fieldId} · {cg.expectedTotalCycles} Cycles
                  </span>
                  <span className="rounded-pill border border-line bg-surface px-2.5 py-0.5 font-mono text-[10px] font-semibold text-ink">
                    {cg.groupStatus}
                  </span>
                </div>
                <div className="font-mono text-[11px] text-muted">
                  Completed: {cg.completedCount} · In Progress: {cg.inProgressCount} · Pending/Unstarted:{' '}
                  {cg.pendingCount + cg.unstartedCount} · Partial: {cg.partiallyCompletedCount} · Skipped:{' '}
                  {cg.skippedCount} · Cancelled: {cg.cancelledCount}
                </div>
                <div className="text-[11px] text-muted">
                  Measured Volume:{' '}
                  <span className="font-semibold text-ink">
                    {cg.measuredVolumeTotalLiters != null
                      ? `${Math.round(cg.measuredVolumeTotalLiters).toLocaleString()} L (${cg.measuredVolumeCyclesCount}/${cg.expectedTotalCycles} cycles)`
                      : 'Not available'}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
    </div>
  );
}
