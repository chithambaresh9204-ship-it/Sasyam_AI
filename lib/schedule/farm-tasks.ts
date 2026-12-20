export const FARM_TASK_CATEGORIES = [
  'FIELD_INSPECTION',
  'IRRIGATION',
  'SOWING',
  'FERTILIZER_APPLICATION',
  'SPRAYING',
  'WEEDING',
  'HARVESTING',
  'CROP_MONITORING',
  'OTHER',
] as const;

export type FarmTaskCategory = (typeof FARM_TASK_CATEGORIES)[number];
export type FarmTaskStatus = 'PENDING' | 'COMPLETED';
export type TimePeriodKey =
  | 'sunrise'
  | 'morning'
  | 'daytime'
  | 'afternoon'
  | 'sunset'
  | 'night';

export interface FarmTaskRecord {
  id: string;
  farmerId: string;
  fieldId: string | null;
  fieldName?: string | null;
  title: string;
  description: string | null;
  taskDate: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
  spansOvernight: boolean;
  category: FarmTaskCategory;
  notes: string | null;
  status: FarmTaskStatus;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface TaskTimeResolution {
  startTime: string;
  endTime: string;
  durationMinutes: number;
  spansOvernight: boolean;
}

export interface ScheduleGap {
  afterTaskId: string;
  beforeTaskId: string;
  startTime: string;
  endTime: string;
  durationMinutes: number;
}

export function isValidDateString(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) return false;
  const [y, m, d] = value.trim().split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  return (
    dt.getUTCFullYear() === y &&
    dt.getUTCMonth() === m - 1 &&
    dt.getUTCDate() === d
  );
}

export function parseTimeToMinutes(raw: unknown): number | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  const match = /^(\d{2}):(\d{2})$/.exec(trimmed);
  if (!match) return null;
  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;
  return hours * 60 + minutes;
}

export function formatMinutesToTime(totalMinutes: number): string {
  const normalized = ((totalMinutes % 1440) + 1440) % 1440;
  const h = Math.floor(normalized / 60);
  const m = normalized % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`;
}

export function formatTime12h(time24: string): string {
  const mins = parseTimeToMinutes(time24);
  if (mins === null) return time24;
  const h24 = Math.floor(mins / 60);
  const m = mins % 60;
  const period = h24 >= 12 ? 'PM' : 'AM';
  const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
  return `${h12}:${String(m).padStart(2, '0')} ${period}`;
}

export function formatDurationLabel(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes <= 0) return '0m';
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h === 0) return `${m}m`;
  if (m === 0) return `${h}h`;
  return `${h}h ${m}m`;
}

/**
 * Resolves and validates startTime, endTime, durationMinutes, and overnight flag.
 * Supports entering either (startTime + endTime) OR (startTime + durationMinutes).
 */
export function resolveTaskScheduleTimes(input: {
  startTime: string;
  endTime?: string | null;
  durationMinutes?: number | null;
  allowOvernight?: boolean;
}): { ok: true; value: TaskTimeResolution } | { ok: false; error: string } {
  const startMin = parseTimeToMinutes(input.startTime);
  if (startMin === null) {
    return { ok: false, error: 'Start time must be a valid HH:MM (24-hour) time.' };
  }
  const normalizedStart = formatMinutesToTime(startMin);

  const hasEnd = typeof input.endTime === 'string' && input.endTime.trim() !== '';
  const hasDuration =
    input.durationMinutes !== undefined &&
    input.durationMinutes !== null &&
    String(input.durationMinutes).trim() !== '';

  if (!hasEnd && !hasDuration) {
    return { ok: false, error: 'Provide either an end time or a positive duration.' };
  }

  if (hasEnd && !hasDuration) {
    const endMin = parseTimeToMinutes(input.endTime);
    if (endMin === null) {
      return { ok: false, error: 'End time must be a valid HH:MM (24-hour) time.' };
    }
    if (endMin === startMin) {
      return { ok: false, error: 'End time must be after start time (duration must be positive).' };
    }
    if (endMin < startMin) {
      if (!input.allowOvernight) {
        return {
          ok: false,
          error: 'End time must be after start time. Enable overnight if the task crosses midnight.',
        };
      }
      const durationMinutes = 1440 - startMin + endMin;
      return {
        ok: true,
        value: {
          startTime: normalizedStart,
          endTime: formatMinutesToTime(endMin),
          durationMinutes,
          spansOvernight: true,
        },
      };
    }
    return {
      ok: true,
      value: {
        startTime: normalizedStart,
        endTime: formatMinutesToTime(endMin),
        durationMinutes: endMin - startMin,
        spansOvernight: false,
      },
    };
  }

  const durationNum = Number(input.durationMinutes);
  if (!Number.isFinite(durationNum) || !Number.isInteger(durationNum) || durationNum <= 0) {
    return { ok: false, error: 'Duration must be a positive whole number of minutes.' };
  }
  if (durationNum > 1440) {
    return { ok: false, error: 'Task duration cannot exceed 24 hours (1440 minutes).' };
  }

  const totalEnd = startMin + durationNum;
  const spansOvernight = totalEnd >= 1440;
  if (spansOvernight && input.allowOvernight === false) {
    return {
      ok: false,
      error: 'Task crosses midnight; enable overnight or shorten duration.',
    };
  }

  return {
    ok: true,
    value: {
      startTime: normalizedStart,
      endTime: formatMinutesToTime(totalEnd),
      durationMinutes: durationNum,
      spansOvernight,
    },
  };
}

/**
 * Maps a task's start time (HH:MM) to one of the 6 agricultural time-of-day illustrations.
 */
export function getTimePeriodIllustration(startTime: string): TimePeriodKey {
  const mins = parseTimeToMinutes(startTime);
  if (mins === null) return 'morning';
  if (mins >= 300 && mins < 420) return 'sunrise';    // 5:00 AM - 7:00 AM
  if (mins >= 420 && mins < 600) return 'morning';    // 7:00 AM - 10:00 AM
  if (mins >= 600 && mins < 900) return 'daytime';    // 10:00 AM - 3:00 PM
  if (mins >= 900 && mins < 1020) return 'afternoon'; // 3:00 PM - 5:00 PM
  if (mins >= 1020 && mins < 1140) return 'sunset';   // 5:00 PM - 7:00 PM
  return 'night';                                     // 7:00 PM - 5:00 AM
}

function dateToDayNumber(dateStr: string): number {
  const [y, m, d] = dateStr.split('-').map(Number);
  return Math.floor(Date.UTC(y, m - 1, d) / 86400000);
}

function toTimelineInterval(task: {
  taskDate: string;
  startTime: string;
  durationMinutes: number;
}): { start: number; end: number } | null {
  if (!isValidDateString(task.taskDate)) return null;
  const startMin = parseTimeToMinutes(task.startTime);
  if (startMin === null || !Number.isFinite(task.durationMinutes) || task.durationMinutes <= 0) {
    return null;
  }
  const dayOffset = dateToDayNumber(task.taskDate) * 1440;
  const start = dayOffset + startMin;
  return { start, end: start + task.durationMinutes };
}

/**
 * Returns all existing tasks whose [start, end) interval overlaps the candidate task.
 * Back-to-back tasks (endA === startB) do not overlap.
 */
export function findOverlappingTasks<
  T extends { id?: string; taskDate: string; startTime: string; durationMinutes: number }
>(
  candidate: { id?: string; taskDate: string; startTime: string; durationMinutes: number },
  existingTasks: T[]
): T[] {
  const candInterval = toTimelineInterval(candidate);
  if (!candInterval) return [];

  return existingTasks.filter((other) => {
    if (candidate.id && other.id && candidate.id === other.id) return false;
    const otherInterval = toTimelineInterval(other);
    if (!otherInterval) return false;
    return candInterval.start < otherInterval.end && otherInterval.start < candInterval.end;
  });
}

/**
 * Computes free-time gaps between chronologically sorted tasks on a single day.
 */
export function computeFreeTimeGaps(tasks: FarmTaskRecord[]): ScheduleGap[] {
  if (tasks.length < 2) return [];
  const sorted = [...tasks].sort((a, b) => a.startTime.localeCompare(b.startTime));
  const gaps: ScheduleGap[] = [];

  for (let i = 0; i < sorted.length - 1; i++) {
    const curr = sorted[i];
    const next = sorted[i + 1];
    if (curr.spansOvernight) continue;
    const currEnd = parseTimeToMinutes(curr.endTime);
    const nextStart = parseTimeToMinutes(next.startTime);
    if (currEnd === null || nextStart === null) continue;
    const diff = nextStart - currEnd;
    if (diff > 0) {
      gaps.push({
        afterTaskId: curr.id,
        beforeTaskId: next.id,
        startTime: curr.endTime,
        endTime: next.startTime,
        durationMinutes: diff,
      });
    }
  }
  return gaps;
}
