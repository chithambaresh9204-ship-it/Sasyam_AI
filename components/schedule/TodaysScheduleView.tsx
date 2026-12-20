'use client';

import React, { useState, useEffect, useCallback, useMemo } from 'react';
import type { Translations } from '@/lib/i18n';
import {
  FARM_TASK_CATEGORIES,
  computeFreeTimeGaps,
  formatDurationLabel,
  formatTime12h,
  resolveTaskScheduleTimes,
  type FarmTaskCategory,
  type FarmTaskRecord,
} from '@/lib/schedule/farm-tasks';
import TimePeriodIllustration from './TimePeriodIllustration';

interface FieldOption {
  id: string;
  name: string;
  crop_type?: string;
}

interface TodaysScheduleViewProps {
  t: Translations;
  fields: FieldOption[];
  isViewer?: boolean;
  onNotify?: (msg: string, type?: 'success' | 'error' | 'info') => void;
}

function getCategoryLabel(cat: FarmTaskCategory, t: Translations): string {
  switch (cat) {
    case 'FIELD_INSPECTION':
      return t.sched_cat_field_inspection;
    case 'IRRIGATION':
      return t.sched_cat_irrigation;
    case 'SOWING':
      return t.sched_cat_sowing;
    case 'FERTILIZER_APPLICATION':
      return t.sched_cat_fertilizer;
    case 'SPRAYING':
      return t.sched_cat_spraying;
    case 'WEEDING':
      return t.sched_cat_weeding;
    case 'HARVESTING':
      return t.sched_cat_harvesting;
    case 'CROP_MONITORING':
      return t.sched_cat_crop_monitoring;
    default:
      return t.sched_cat_other;
  }
}

function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export default function TodaysScheduleView({
  t,
  fields,
  isViewer = false,
  onNotify,
}: TodaysScheduleViewProps) {
  const [selectedDate, setSelectedDate] = useState<string>(todayIsoDate);
  const [tasks, setTasks] = useState<FarmTaskRecord[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [busyId, setBusyId] = useState<string | null>(null);

  // Modal state
  const [modalOpen, setModalOpen] = useState<boolean>(false);
  const [editingTask, setEditingTask] = useState<FarmTaskRecord | null>(null);
  const [title, setTitle] = useState<string>('');
  const [description, setDescription] = useState<string>('');
  const [fieldId, setFieldId] = useState<string>('');
  const [taskDate, setTaskDate] = useState<string>(todayIsoDate);
  const [startTime, setStartTime] = useState<string>('06:00');
  const [timeMode, setTimeMode] = useState<'end_time' | 'duration'>('end_time');
  const [endTime, setEndTime] = useState<string>('07:30');
  const [durationMinutes, setDurationMinutes] = useState<string>('90');
  const [allowOvernight, setAllowOvernight] = useState<boolean>(false);
  const [category, setCategory] = useState<FarmTaskCategory>('FIELD_INSPECTION');
  const [notes, setNotes] = useState<string>('');
  const [formError, setFormError] = useState<string | null>(null);
  const [overlapConflicts, setOverlapConflicts] = useState<Array<{ id: string; title: string; startTime: string; endTime: string }>>([]);
  const [saving, setSaving] = useState<boolean>(false);

  const loadTasks = useCallback(async (dateStr: string) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/farm-tasks?date=${encodeURIComponent(dateStr)}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setTasks(json.tasks || []);
      } else {
        onNotify?.(json.error || 'Could not load schedule', 'error');
      }
    } catch {
      onNotify?.('Failed to load schedule', 'error');
    } finally {
      setLoading(false);
    }
  }, [onNotify]);

  useEffect(() => {
    loadTasks(selectedDate);
  }, [selectedDate, loadTasks]);

  const sortedTasks = useMemo(
    () => [...tasks].sort((a, b) => a.startTime.localeCompare(b.startTime)),
    [tasks]
  );

  const gaps = useMemo(() => computeFreeTimeGaps(sortedTasks), [sortedTasks]);
  const gapAfterMap = useMemo(() => {
    const map = new Map<string, (typeof gaps)[number]>();
    for (const g of gaps) map.set(g.afterTaskId, g);
    return map;
  }, [gaps]);

  const summary = useMemo(() => {
    const total = sortedTasks.length;
    const completed = sortedTasks.filter((item) => item.status === 'COMPLETED').length;
    const pending = total - completed;
    const totalMinutes = sortedTasks.reduce((acc, item) => acc + item.durationMinutes, 0);
    return {
      total,
      completed,
      pending,
      hoursLabel: (totalMinutes / 60).toFixed(1),
    };
  }, [sortedTasks]);

  const previewTimeResolution = useMemo(() => {
    return resolveTaskScheduleTimes({
      startTime,
      endTime: timeMode === 'end_time' ? endTime : undefined,
      durationMinutes: timeMode === 'duration' ? Number(durationMinutes) : undefined,
      allowOvernight,
    });
  }, [startTime, timeMode, endTime, durationMinutes, allowOvernight]);

  const openAddModal = () => {
    setEditingTask(null);
    setTitle('');
    setDescription('');
    setFieldId(fields[0]?.id || '');
    setTaskDate(selectedDate);
    setStartTime('06:00');
    setTimeMode('end_time');
    setEndTime('07:30');
    setDurationMinutes('90');
    setAllowOvernight(false);
    setCategory('FIELD_INSPECTION');
    setNotes('');
    setFormError(null);
    setOverlapConflicts([]);
    setModalOpen(true);
  };

  const openEditModal = (task: FarmTaskRecord) => {
    setEditingTask(task);
    setTitle(task.title);
    setDescription(task.description || '');
    setFieldId(task.fieldId || '');
    setTaskDate(task.taskDate);
    setStartTime(task.startTime);
    setTimeMode('end_time');
    setEndTime(task.endTime);
    setDurationMinutes(String(task.durationMinutes));
    setAllowOvernight(task.spansOvernight);
    setCategory(task.category);
    setNotes(task.notes || '');
    setFormError(null);
    setOverlapConflicts([]);
    setModalOpen(true);
  };

  const submitTask = async (allowOverlapOverride = false) => {
    setFormError(null);
    if (!title.trim()) {
      setFormError('Task name is required.');
      return;
    }
    if (!previewTimeResolution.ok) {
      setFormError(previewTimeResolution.error);
      return;
    }

    setSaving(true);
    try {
      const payload = {
        title: title.trim(),
        description: description.trim() || null,
        fieldId: fieldId || null,
        taskDate,
        startTime: previewTimeResolution.value.startTime,
        endTime: previewTimeResolution.value.endTime,
        durationMinutes: previewTimeResolution.value.durationMinutes,
        allowOvernight,
        category,
        notes: notes.trim() || null,
        allowOverlap: allowOverlapOverride,
      };

      const url = editingTask ? `/api/farm-tasks/${encodeURIComponent(editingTask.id)}` : '/api/farm-tasks';
      const res = await fetch(url, {
        method: editingTask ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();

      if (res.status === 409 && Array.isArray(json.conflicts)) {
        setOverlapConflicts(json.conflicts);
        setFormError(json.error || 'This task overlaps with another scheduled task.');
        return;
      }

      if (!res.ok || !json.success) {
        setFormError(json.error || 'Could not save task.');
        return;
      }

      setModalOpen(false);
      setOverlapConflicts([]);
      onNotify?.(editingTask ? 'Task updated.' : 'Task added to schedule.', 'success');
      if (taskDate !== selectedDate) {
        setSelectedDate(taskDate);
      } else {
        await loadTasks(selectedDate);
      }
    } catch {
      setFormError('Network error while saving task.');
    } finally {
      setSaving(false);
    }
  };

  const toggleStatus = async (task: FarmTaskRecord) => {
    if (isViewer) return;
    setBusyId(task.id);
    const nextStatus = task.status === 'COMPLETED' ? 'PENDING' : 'COMPLETED';
    try {
      const res = await fetch(`/api/farm-tasks/${encodeURIComponent(task.id)}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setTasks((prev) => prev.map((item) => (item.id === task.id ? json.task : item)));
      } else {
        onNotify?.(json.error || 'Could not update task status', 'error');
      }
    } finally {
      setBusyId(null);
    }
  };

  const deleteTask = async (task: FarmTaskRecord) => {
    if (isViewer) return;
    setBusyId(task.id);
    try {
      const res = await fetch(`/api/farm-tasks/${encodeURIComponent(task.id)}`, {
        method: 'DELETE',
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setTasks((prev) => prev.filter((item) => item.id !== task.id));
        onNotify?.('Task deleted.', 'info');
      } else {
        onNotify?.(json.error || 'Could not delete task', 'error');
      }
    } finally {
      setBusyId(null);
    }
  };

  const formattedHeaderDate = useMemo(() => {
    const [y, m, d] = selectedDate.split('-').map(Number);
    const dt = new Date(y, m - 1, d);
    return dt.toLocaleDateString(undefined, {
      weekday: 'long',
      month: 'long',
      day: 'numeric',
      year: 'numeric',
    });
  }, [selectedDate]);

  return (
    <div className="space-y-6 max-w-5xl mx-auto">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-line">
        <div>
          <span className="text-xs uppercase tracking-[0.08em] font-medium text-muted block mb-1">
            {formattedHeaderDate}
          </span>
          <h1 className="font-display text-2xl sm:text-3xl font-bold text-ink">
            {t.sched_title}
          </h1>
          <p className="text-sm text-muted mt-1">{t.sched_subtitle}</p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <input
            type="date"
            value={selectedDate}
            onChange={(e) => e.target.value && setSelectedDate(e.target.value)}
            aria-label={t.sched_date}
            className="h-11 rounded-xl border border-line bg-surface px-3.5 text-sm font-medium text-ink outline-none focus:border-sage"
          />
          {!isViewer && (
            <button
              type="button"
              onClick={openAddModal}
              className="h-11 px-5 rounded-xl bg-ink text-on-dark text-sm font-semibold shadow-sm hover:bg-ink/90 transition-colors flex items-center gap-2"
            >
              <span className="text-lg leading-none">+</span>
              <span>{t.sched_add_task}</span>
            </button>
          )}
        </div>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="rounded-panel border border-line bg-surface p-4 space-y-1">
          <span className="text-xs uppercase tracking-wider font-medium text-muted block">
            {t.sched_total_tasks}
          </span>
          <span className="font-display text-2xl font-bold text-ink block">{summary.total}</span>
        </div>
        <div className="rounded-panel border border-line bg-surface p-4 space-y-1">
          <span className="text-xs uppercase tracking-wider font-medium text-muted block">
            {t.sched_completed_tasks}
          </span>
          <span className="font-display text-2xl font-bold text-sage block">{summary.completed}</span>
        </div>
        <div className="rounded-panel border border-line bg-surface p-4 space-y-1">
          <span className="text-xs uppercase tracking-wider font-medium text-muted block">
            {t.sched_pending_tasks}
          </span>
          <span className="font-display text-2xl font-bold text-amber-700 block">{summary.pending}</span>
        </div>
        <div className="rounded-panel border border-line bg-surface p-4 space-y-1">
          <span className="text-xs uppercase tracking-wider font-medium text-muted block">
            {t.sched_planned_hours}
          </span>
          <span className="font-display text-2xl font-bold text-ink block">{summary.hoursLabel} h</span>
        </div>
      </div>

      {/* Main Chronological Daily Timeline */}
      {loading ? (
        <div className="rounded-panel border border-line bg-surface p-8 text-center text-sm text-muted">
          Loading schedule...
        </div>
      ) : sortedTasks.length === 0 ? (
        <div className="rounded-panel border border-dashed border-line bg-surface/60 p-10 text-center space-y-4">
          <div className="mx-auto w-20 h-16">
            <TimePeriodIllustration startTime="07:00" className="w-20 h-16" />
          </div>
          <div className="space-y-1">
            <h3 className="font-display text-lg font-semibold text-ink">{t.sched_empty_title}</h3>
            <p className="text-sm text-muted max-w-md mx-auto">{t.sched_empty_desc}</p>
          </div>
          {!isViewer && (
            <button
              type="button"
              onClick={openAddModal}
              className="h-11 px-6 rounded-xl bg-sage text-on-dark text-sm font-semibold hover:bg-sage/90 transition-colors"
            >
              + {t.sched_add_task}
            </button>
          )}
        </div>
      ) : (
        <div className="relative pl-6 sm:pl-8 space-y-4">
          {/* Vertical timeline connector */}
          <div className="absolute left-2.5 sm:left-3.5 top-4 bottom-4 w-0.5 bg-line" aria-hidden="true" />

          {sortedTasks.map((task) => {
            const isCompleted = task.status === 'COMPLETED';
            const gapAfter = gapAfterMap.get(task.id);

            return (
              <React.Fragment key={task.id}>
                <div className="relative">
                  {/* Timeline node */}
                  <span
                    className={`absolute -left-[22px] sm:-left-[26px] top-6 w-4 h-4 rounded-full border-2 border-bg ${
                      isCompleted ? 'bg-sage' : 'bg-amber-500'
                    }`}
                  />

                  <div
                    className={`rounded-panel border p-4 sm:p-5 transition-colors flex flex-col md:flex-row md:items-center justify-between gap-4 ${
                      isCompleted
                        ? 'border-sage/30 bg-sage/5'
                        : 'border-line bg-surface shadow-xs'
                    }`}
                  >
                    <div className="flex items-start gap-4 min-w-0">
                      <TimePeriodIllustration
                        startTime={task.startTime}
                        className="w-20 h-16 sm:w-24 sm:h-18"
                      />

                      <div className="space-y-1.5 min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                          <span className="font-bold text-ink text-sm">
                            {formatTime12h(task.startTime)} – {formatTime12h(task.endTime)}
                          </span>
                          <span className="px-2 py-0.5 rounded-pill bg-bg border border-line text-muted font-semibold">
                            {formatDurationLabel(task.durationMinutes)}
                            {task.spansOvernight ? ' (+1d)' : ''}
                          </span>
                          <span
                            className={`px-2.5 py-0.5 rounded-pill font-semibold ${
                              isCompleted
                                ? 'bg-sage/15 text-sage'
                                : 'bg-amber-100 text-amber-900'
                            }`}
                          >
                            {isCompleted ? t.sched_completed_badge : t.sched_pending_badge}
                          </span>
                        </div>

                        <h3
                          className={`font-display text-lg font-bold text-ink ${
                            isCompleted ? 'line-through opacity-75' : ''
                          }`}
                        >
                          {task.title}
                        </h3>

                        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
                          <span className="px-2.5 py-0.5 rounded-pill bg-stone-100 text-ink font-medium">
                            {getCategoryLabel(task.category, t)}
                          </span>
                          {task.fieldName && (
                            <span className="px-2.5 py-0.5 rounded-pill bg-bg border border-line text-ink font-medium">
                              {task.fieldName}
                            </span>
                          )}
                        </div>

                        {task.description && (
                          <p className="text-sm text-ink/80 pt-0.5">{task.description}</p>
                        )}
                        {task.notes && (
                          <p className="text-xs text-muted italic">Note: {task.notes}</p>
                        )}
                      </div>
                    </div>

                    {!isViewer && (
                      <div className="flex flex-wrap items-center gap-2 flex-shrink-0">
                        <button
                          type="button"
                          disabled={busyId === task.id}
                          onClick={() => toggleStatus(task)}
                          className={`h-10 px-4 rounded-xl text-xs font-semibold transition-colors ${
                            isCompleted
                              ? 'border border-line bg-bg text-ink hover:bg-stone-100'
                              : 'bg-sage text-on-dark hover:bg-sage/90'
                          }`}
                        >
                          {isCompleted ? t.sched_mark_pending : `✓ ${t.sched_mark_done}`}
                        </button>
                        <button
                          type="button"
                          disabled={busyId === task.id}
                          onClick={() => openEditModal(task)}
                          className="h-10 px-3.5 rounded-xl border border-line bg-bg text-xs font-semibold text-ink hover:bg-stone-100 transition-colors"
                        >
                          {t.sched_edit}
                        </button>
                        <button
                          type="button"
                          disabled={busyId === task.id}
                          onClick={() => deleteTask(task)}
                          className="h-10 px-3.5 rounded-xl border border-rose-200 bg-rose-50 text-xs font-semibold text-rose-800 hover:bg-rose-100 transition-colors"
                        >
                          {t.sched_delete}
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {gapAfter && (
                  <div className="flex items-center gap-2 pl-2 py-1 text-xs font-mono text-muted">
                    <span className="px-2.5 py-1 rounded-pill border border-dashed border-line bg-bg/70">
                      {t.sched_free_time} · {formatDurationLabel(gapAfter.durationMinutes)} (
                      {formatTime12h(gapAfter.startTime)} – {formatTime12h(gapAfter.endTime)})
                    </span>
                  </div>
                )}
              </React.Fragment>
            );
          })}
        </div>
      )}

      {/* Add / Edit Task Modal */}
      {modalOpen && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="w-full max-w-lg rounded-panel border border-line bg-surface p-6 space-y-4 shadow-xl">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-xl font-bold text-ink">
                {editingTask ? t.sched_edit_task : t.sched_add_task}
              </h2>
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="w-9 h-9 rounded-full border border-line text-muted hover:text-ink flex items-center justify-center"
              >
                ✕
              </button>
            </div>

            {formError && (
              <div className="rounded-xl border border-rose-300 bg-rose-50 px-4 py-3 text-xs text-rose-900 space-y-2">
                <p className="font-semibold">{formError}</p>
                {overlapConflicts.length > 0 && (
                  <div className="flex flex-wrap items-center gap-2 pt-1">
                    <button
                      type="button"
                      disabled={saving}
                      onClick={() => submitTask(true)}
                      className="px-3 py-1.5 rounded-lg bg-amber-700 text-white font-semibold hover:bg-amber-800"
                    >
                      {t.sched_conflict_confirm}
                    </button>
                  </div>
                )}
              </div>
            )}

            <div className="space-y-3 text-sm">
              <label className="block space-y-1">
                <span className="text-xs font-semibold text-ink">{t.sched_task_name} *</span>
                <input
                  type="text"
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  maxLength={160}
                  className="w-full h-11 rounded-xl border border-line bg-bg px-3 text-sm text-ink outline-none focus:border-sage"
                  placeholder="e.g. Morning drip check"
                />
              </label>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-ink">{t.sched_category}</span>
                  <select
                    value={category}
                    onChange={(e) => setCategory(e.target.value as FarmTaskCategory)}
                    className="w-full h-11 rounded-xl border border-line bg-bg px-3 text-sm text-ink outline-none focus:border-sage"
                  >
                    {FARM_TASK_CATEGORIES.map((cat) => (
                      <option key={cat} value={cat}>
                        {getCategoryLabel(cat, t)}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-ink">{t.sched_select_field}</span>
                  <select
                    value={fieldId}
                    onChange={(e) => setFieldId(e.target.value)}
                    className="w-full h-11 rounded-xl border border-line bg-bg px-3 text-sm text-ink outline-none focus:border-sage"
                  >
                    <option value="">{t.sched_all_fields}</option>
                    {fields.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </label>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-ink">{t.sched_date} *</span>
                  <input
                    type="date"
                    value={taskDate}
                    onChange={(e) => setTaskDate(e.target.value)}
                    className="w-full h-11 rounded-xl border border-line bg-bg px-3 text-sm text-ink outline-none focus:border-sage"
                  />
                </label>

                <label className="block space-y-1">
                  <span className="text-xs font-semibold text-ink">{t.sched_start_time} *</span>
                  <input
                    type="time"
                    value={startTime}
                    onChange={(e) => setStartTime(e.target.value)}
                    className="w-full h-11 rounded-xl border border-line bg-bg px-3 text-sm text-ink outline-none focus:border-sage"
                  />
                </label>
              </div>

              {/* Time mode switch: End Time vs Duration */}
              <div className="space-y-2 rounded-xl border border-line bg-bg/60 p-3">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setTimeMode('end_time')}
                    className={`flex-1 h-9 rounded-lg text-xs font-semibold transition-colors ${
                      timeMode === 'end_time' ? 'bg-ink text-on-dark' : 'text-muted hover:text-ink'
                    }`}
                  >
                    {t.sched_mode_end_time}
                  </button>
                  <button
                    type="button"
                    onClick={() => setTimeMode('duration')}
                    className={`flex-1 h-9 rounded-lg text-xs font-semibold transition-colors ${
                      timeMode === 'duration' ? 'bg-ink text-on-dark' : 'text-muted hover:text-ink'
                    }`}
                  >
                    {t.sched_mode_duration}
                  </button>
                </div>

                {timeMode === 'end_time' ? (
                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-ink">{t.sched_end_time} *</span>
                    <input
                      type="time"
                      value={endTime}
                      onChange={(e) => setEndTime(e.target.value)}
                      className="w-full h-11 rounded-xl border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-sage"
                    />
                  </label>
                ) : (
                  <label className="block space-y-1">
                    <span className="text-xs font-semibold text-ink">{t.sched_duration_mins} *</span>
                    <input
                      type="number"
                      min={1}
                      max={1440}
                      value={durationMinutes}
                      onChange={(e) => setDurationMinutes(e.target.value)}
                      className="w-full h-11 rounded-xl border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-sage"
                    />
                  </label>
                )}

                <label className="flex items-center gap-2 text-xs text-muted cursor-pointer pt-1">
                  <input
                    type="checkbox"
                    checked={allowOvernight}
                    onChange={(e) => setAllowOvernight(e.target.checked)}
                    className="rounded border-line"
                  />
                  <span>{t.sched_overnight}</span>
                </label>

                {previewTimeResolution.ok && (
                  <div className="flex items-center justify-between text-xs font-mono text-sage pt-1">
                    <span>
                      {formatTime12h(previewTimeResolution.value.startTime)} →{' '}
                      {formatTime12h(previewTimeResolution.value.endTime)}
                      {previewTimeResolution.value.spansOvernight ? ' (+1 day)' : ''}
                    </span>
                    <span>{formatDurationLabel(previewTimeResolution.value.durationMinutes)}</span>
                  </div>
                )}
              </div>

              <label className="block space-y-1">
                <span className="text-xs font-semibold text-ink">{t.sched_task_desc}</span>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  className="w-full rounded-xl border border-line bg-bg px-3 py-2 text-sm text-ink outline-none focus:border-sage"
                />
              </label>

              <label className="block space-y-1">
                <span className="text-xs font-semibold text-ink">{t.sched_notes}</span>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  className="w-full h-10 rounded-xl border border-line bg-bg px-3 text-sm text-ink outline-none focus:border-sage"
                />
              </label>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setModalOpen(false)}
                className="h-11 px-5 rounded-xl border border-line bg-bg text-sm font-semibold text-ink hover:bg-stone-100"
              >
                {t.sched_cancel}
              </button>
              <button
                type="button"
                disabled={saving}
                onClick={() => submitTask(false)}
                className="h-11 px-6 rounded-xl bg-ink text-on-dark text-sm font-semibold hover:bg-ink/90 disabled:opacity-50"
              >
                {saving ? 'Saving...' : editingTask ? t.sched_update_task : t.sched_save_task}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
