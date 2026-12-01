import type { RecurrenceMode, TaskRecord } from './types.ts';

/** Return YYYY-MM-DD in local time for a Date or ISO string. */
export function toLocalDateKey(input: Date | string = new Date()): string {
  const d = typeof input === 'string' ? new Date(input) : input;
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/** Normalize a date-only string ("YYYY-MM-DD") to an ISO boundary or compare directly. */
export function parseComparableInstant(value: string): number {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return new Date(`${value}T00:00:00`).getTime();
  }
  return new Date(value).getTime();
}

/** True if defer_at is null or already reached by nowIso. */
export function isTaskAvailable(deferAt: string | null, nowIso: string): boolean {
  if (!deferAt) return true;
  return parseComparableInstant(deferAt) <= new Date(nowIso).getTime();
}

/**
 * Only hard external deadlines trigger overdue status.
 * Planned dates express intention and never mark a task overdue.
 */
export function isTaskOverdue(task: Pick<TaskRecord, 'deadline_at' | 'status'>, nowIso: string): boolean {
  if (!task.deadline_at) return false;
  if (task.status === 'done' || task.status === 'wont_do') return false;
  if (/^\d{4}-\d{2}-\d{2}$/.test(task.deadline_at)) {
    const todayKey = toLocalDateKey(nowIso);
    return task.deadline_at < todayKey;
  }
  return new Date(task.deadline_at).getTime() < new Date(nowIso).getTime();
}

/** True if task belongs in Today view (planned today/earlier or deadline today/earlier, and not deferred). */
export function isTaskForToday(
  task: Pick<TaskRecord, 'defer_at' | 'planned_for' | 'deadline_at' | 'status'>,
  nowIso: string,
): boolean {
  if (task.status === 'done' || task.status === 'wont_do' || task.status === 'triage') {
    return false;
  }
  if (!isTaskAvailable(task.defer_at, nowIso)) {
    return false;
  }
  const todayKey = toLocalDateKey(nowIso);
  if (task.planned_for && task.planned_for <= todayKey) {
    return true;
  }
  if (task.deadline_at) {
    const deadlineKey = task.deadline_at.slice(0, 10);
    if (deadlineKey <= todayKey) {
      return true;
    }
  }
  return false;
}

interface ParsedRule {
  count: number;
  unit: 'd' | 'w' | 'm' | 'y';
}

export function parseRecurrenceRule(rrule: string): ParsedRule | null {
  const norm = rrule.trim().toLowerCase();
  if (norm === 'daily') return { count: 1, unit: 'd' };
  if (norm === 'weekly') return { count: 1, unit: 'w' };
  if (norm === 'monthly') return { count: 1, unit: 'm' };
  if (norm === 'yearly') return { count: 1, unit: 'y' };
  const match = /^every:(\d+)([dwmy])$/.exec(norm);
  if (!match) return null;
  const count = Number.parseInt(match[1], 10);
  if (count <= 0) return null;
  return { count, unit: match[2] as ParsedRule['unit'] };
}

function addIntervalToIso(isoOrDate: string, rule: ParsedRule): string {
  const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(isoOrDate);
  const base = isDateOnly ? new Date(`${isoOrDate}T00:00:00`) : new Date(isoOrDate);
  const next = new Date(base.getTime());
  if (rule.unit === 'd') {
    next.setDate(next.getDate() + rule.count);
  } else if (rule.unit === 'w') {
    next.setDate(next.getDate() + rule.count * 7);
  } else if (rule.unit === 'm') {
    next.setMonth(next.getMonth() + rule.count);
  } else {
    next.setFullYear(next.getFullYear() + rule.count);
  }
  return isDateOnly ? toLocalDateKey(next) : next.toISOString();
}

/**
 * Compute next tripartite dates for a recurring task upon completion or won't-do.
 * Preserves relative spacing between defer, planned, and deadline.
 */
export function computeNextOccurrenceDates(
  task: Pick<TaskRecord, 'rrule' | 'recurrence_mode' | 'defer_at' | 'planned_for' | 'deadline_at'>,
  completedAtIso: string,
): { defer_at: string | null; planned_for: string | null; deadline_at: string | null } | null {
  if (!task.rrule) return null;
  const parsed = parseRecurrenceRule(task.rrule);
  if (!parsed) return null;

  const mode: RecurrenceMode = task.recurrence_mode ?? 'after_completion';
  if (mode === 'on_schedule') {
    const baseKey = toLocalDateKey(completedAtIso);
    const shiftForward = (val: string | null): string | null => {
      if (!val) return null;
      let next = addIntervalToIso(val, parsed);
      while (next.slice(0, 10) <= baseKey) {
        next = addIntervalToIso(next, parsed);
      }
      return next;
    };
    const nextDefer = shiftForward(task.defer_at);
    const nextPlanned = shiftForward(task.planned_for);
    const nextDeadline = shiftForward(task.deadline_at);
    if (!nextDefer && !nextPlanned && !nextDeadline) {
      return {
        defer_at: null,
        planned_for: addIntervalToIso(baseKey, parsed),
        deadline_at: null,
      };
    }
    return { defer_at: nextDefer, planned_for: nextPlanned, deadline_at: nextDeadline };
  }

  // after_completion: anchor to completion date while keeping offsets if both exist
  const completedDate = toLocalDateKey(completedAtIso);
  const nextBaseDate = addIntervalToIso(completedDate, parsed);

  if (!task.defer_at && !task.planned_for && !task.deadline_at) {
    return { defer_at: null, planned_for: nextBaseDate, deadline_at: null };
  }

  const anchorSource = task.planned_for ?? task.defer_at ?? task.deadline_at!;
  const anchorMs = parseComparableInstant(anchorSource);
  const nextAnchorMs = parseComparableInstant(nextBaseDate);
  const shiftFromAnchor = (val: string | null): string | null => {
    if (!val) return null;
    const isDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(val);
    const offsetMs = parseComparableInstant(val) - anchorMs;
    const shifted = new Date(nextAnchorMs + offsetMs);
    return isDateOnly ? toLocalDateKey(shifted) : shifted.toISOString();
  };

  return {
    defer_at: shiftFromAnchor(task.defer_at),
    planned_for: shiftFromAnchor(task.planned_for),
    deadline_at: shiftFromAnchor(task.deadline_at),
  };
}
