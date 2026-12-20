export interface QuietHoursEvaluation {
  inQuietHours: boolean;
  resumeAt: Date | null;
  resumeAtIso: string | null;
}

interface LocalDateTimeParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
}

function getLocalParts(date: Date, timeZone: string): LocalDateTimeParts {
  const fmt = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const parts = fmt.formatToParts(date);
  const byType = new Map<string, number>();
  for (const p of parts) {
    if (p.type !== 'literal') {
      byType.set(p.type, Number(p.value));
    }
  }
  const rawHour = byType.get('hour') ?? 0;
  return {
    year: byType.get('year') ?? date.getUTCFullYear(),
    month: byType.get('month') ?? date.getUTCMonth() + 1,
    day: byType.get('day') ?? date.getUTCDate(),
    hour: rawHour === 24 ? 0 : rawHour,
    minute: byType.get('minute') ?? date.getUTCMinutes(),
  };
}

function parseHhMm(raw: string | null | undefined): { hour: number; minute: number; totalMinutes: number } | null {
  if (!raw) return null;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(raw.trim());
  if (!match) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  return { hour, minute, totalMinutes: hour * 60 + minute };
}

function addDaysToYmd(year: number, month: number, day: number, deltaDays: number): {
  year: number;
  month: number;
  day: number;
} {
  const utc = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: utc.getUTCFullYear(),
    month: utc.getUTCMonth() + 1,
    day: utc.getUTCDate(),
  };
}

/**
 * Converts a target wall-clock date/time in `timeZone` back to an exact UTC Date,
 * converging across timezone offsets and daylight-saving transitions.
 */
function zonedLocalToUtc(
  target: LocalDateTimeParts,
  timeZone: string,
  notBefore: Date
): Date {
  const desiredLocalMs = Date.UTC(
    target.year,
    target.month - 1,
    target.day,
    target.hour,
    target.minute,
    0,
    0
  );

  let utcMs = desiredLocalMs;
  for (let i = 0; i < 3; i += 1) {
    const actualParts = getLocalParts(new Date(utcMs), timeZone);
    const actualLocalMs = Date.UTC(
      actualParts.year,
      actualParts.month - 1,
      actualParts.day,
      actualParts.hour,
      actualParts.minute,
      0,
      0
    );
    const diffMs = desiredLocalMs - actualLocalMs;
    utcMs += diffMs;
    if (diffMs === 0) break;
  }

  // Ensure monotonic forward progress (e.g., if a spring-forward gap maps right around `notBefore`)
  if (utcMs <= notBefore.getTime()) {
    utcMs = notBefore.getTime() + 60_000;
  }

  return new Date(utcMs);
}

/**
 * Evaluates whether `now` falls inside a recipient's quiet-hours window in their IANA timezone,
 * handling both same-day windows (`09:00`-`17:00`) and overnight windows (`22:00`-`06:00`), plus DST.
 */
export function evaluateQuietHoursSchedule(params: {
  now?: Date;
  quietHoursEnabled: boolean;
  quietHoursStart: string | null | undefined;
  quietHoursEnd: string | null | undefined;
  timezone: string | null | undefined;
}): QuietHoursEvaluation {
  if (!params.quietHoursEnabled) {
    return { inQuietHours: false, resumeAt: null, resumeAtIso: null };
  }

  const start = parseHhMm(params.quietHoursStart);
  const end = parseHhMm(params.quietHoursEnd);
  if (!start || !end || start.totalMinutes === end.totalMinutes) {
    return { inQuietHours: false, resumeAt: null, resumeAtIso: null };
  }

  const now = params.now ?? new Date();
  let tz = (params.timezone || 'Asia/Kolkata').trim() || 'Asia/Kolkata';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
  } catch {
    tz = 'Asia/Kolkata';
  }

  const localNow = getLocalParts(now, tz);
  const nowMinutes = localNow.hour * 60 + localNow.minute;

  let inQuiet = false;
  let resumeYmd = { year: localNow.year, month: localNow.month, day: localNow.day };

  if (start.totalMinutes < end.totalMinutes) {
    // Same-day quiet window
    if (nowMinutes >= start.totalMinutes && nowMinutes < end.totalMinutes) {
      inQuiet = true;
    }
  } else {
    // Overnight quiet window (e.g. 22:00 -> 06:00)
    if (nowMinutes >= start.totalMinutes) {
      inQuiet = true;
      resumeYmd = addDaysToYmd(localNow.year, localNow.month, localNow.day, 1);
    } else if (nowMinutes < end.totalMinutes) {
      inQuiet = true;
    }
  }

  if (!inQuiet) {
    return { inQuietHours: false, resumeAt: null, resumeAtIso: null };
  }

  const resumeAt = zonedLocalToUtc(
    {
      year: resumeYmd.year,
      month: resumeYmd.month,
      day: resumeYmd.day,
      hour: end.hour,
      minute: end.minute,
    },
    tz,
    now
  );

  return {
    inQuietHours: true,
    resumeAt,
    resumeAtIso: resumeAt.toISOString(),
  };
}
