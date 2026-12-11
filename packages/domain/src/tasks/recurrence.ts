/**
 * Recurring tasks.
 *
 * A recurring task is one live row whose due date advances when it is
 * completed (the way Todoist and TickTick behave), so a synced task keeps its
 * provider identity across occurrences. The backend records each completed
 * occurrence separately for history. The rule is the RFC 5545 subset the
 * event editor emits (FREQ, INTERVAL, BYDAY for weekly, COUNT, UNTIL).
 *
 * All stepping is wall-clock date math in the task's zone: a 09:00 task stays
 * at 09:00 across a DST change.
 */

import {
  MS_PER_DAY,
  addDaysToDateKey,
  parseDateKey,
  utcToZoned,
  weekdayOfDateKey,
  zonedToUtcMs,
} from "../availability";
import {
  allDayDueMs,
  dueDateKey,
  type TaskDue,
  type TaskRecurrenceMode,
} from "./model";

export type TaskFreq = "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY";

const BYDAY_CODES = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;

export interface TaskRule {
  readonly freq: TaskFreq;
  readonly interval: number;
  /** WEEKLY only; 0 = Sunday … 6 = Saturday. */
  readonly byWeekday?: readonly number[];
  /** Occurrences left, counting the current one. */
  readonly count?: number;
  /** Inclusive last instant an occurrence may fall on. */
  readonly untilMs?: number;
}

/** Hard stop for catch-up loops over absurd gaps. */
const MAX_STEPS = 2_000;

/** Parse the supported subset; null for anything else (the task then simply
 * does not repeat rather than repeating wrongly). */
export function parseTaskRule(lines: readonly string[]): TaskRule | null {
  const line = lines.find((l) => l.startsWith("RRULE:"));
  if (!line) return null;
  const fields = new Map<string, string>();
  for (const part of line.slice("RRULE:".length).split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) return null;
    fields.set(part.slice(0, eq), part.slice(eq + 1));
  }
  const allowed = new Set(["FREQ", "INTERVAL", "BYDAY", "COUNT", "UNTIL", "WKST"]);
  for (const key of fields.keys()) if (!allowed.has(key)) return null;

  const freq = fields.get("FREQ");
  if (
    freq !== "DAILY" &&
    freq !== "WEEKLY" &&
    freq !== "MONTHLY" &&
    freq !== "YEARLY"
  ) {
    return null;
  }
  const interval = positiveInt(fields.get("INTERVAL") ?? "1");
  if (interval === null) return null;

  let byWeekday: number[] | undefined;
  const byDay = fields.get("BYDAY");
  if (byDay !== undefined) {
    if (freq !== "WEEKLY") return null;
    byWeekday = [];
    for (const code of byDay.split(",")) {
      const index = BYDAY_CODES.indexOf(code as (typeof BYDAY_CODES)[number]);
      if (index < 0) return null;
      if (!byWeekday.includes(index)) byWeekday.push(index);
    }
    byWeekday.sort((a, b) => a - b);
  }

  const countText = fields.get("COUNT");
  const untilText = fields.get("UNTIL");
  if (countText !== undefined && untilText !== undefined) return null;
  let count: number | undefined;
  if (countText !== undefined) {
    const parsed = positiveInt(countText);
    if (parsed === null) return null;
    count = parsed;
  }
  let untilMs: number | undefined;
  if (untilText !== undefined) {
    const parsed = parseUntil(untilText);
    if (parsed === null) return null;
    untilMs = parsed;
  }
  return { freq, interval, byWeekday, count, untilMs };
}

export function isSupportedTaskRule(lines: readonly string[]): boolean {
  return parseTaskRule(lines) !== null;
}

/** Serialize back to a single RRULE line (only COUNT ever changes). */
export function formatTaskRule(rule: TaskRule): string[] {
  const parts = [`FREQ=${rule.freq}`];
  if (rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.freq === "WEEKLY" && rule.byWeekday && rule.byWeekday.length > 0) {
    // Monday-first, matching what the event editor writes.
    const order = [1, 2, 3, 4, 5, 6, 0];
    const days = order.filter((d) => rule.byWeekday!.includes(d));
    parts.push(`BYDAY=${days.map((d) => BYDAY_CODES[d]).join(",")}`);
  }
  if (rule.count !== undefined) parts.push(`COUNT=${rule.count}`);
  if (rule.untilMs !== undefined) parts.push(`UNTIL=${formatUntil(rule.untilMs)}`);
  return [`RRULE:${parts.join(";")}`];
}

export interface NextOccurrence {
  readonly due: TaskDue;
  /** The rule the next instance carries (COUNT decremented). */
  readonly recurrence: string[];
  /** Whole calendar days between the old due date and the new one. */
  readonly dayShift: number;
}

/**
 * The due date that follows completing a recurring task, or null when the
 * series is over (COUNT reached, past UNTIL) or the rule is unsupported.
 *
 * - `fromDue` steps along the rule from the old due date, then keeps stepping
 *   until it reaches the completion day, so finishing a daily task a week late
 *   yields today, not a backlog of seven overdue copies.
 * - `fromCompletion` steps once from the completion day, keeping the time of
 *   day ("water plants 3 days after I last did").
 */
export function nextTaskOccurrence(args: {
  readonly recurrence: readonly string[];
  readonly due: TaskDue;
  readonly completedAtMs: number;
  readonly timeZone: string;
  readonly mode?: TaskRecurrenceMode;
}): NextOccurrence | null {
  const rule = parseTaskRule(args.recurrence);
  if (!rule) return null;
  const { due, timeZone } = args;
  const mode = args.mode ?? "fromDue";

  const dueKey = dueDateKey(due, timeZone);
  const minutes = due.allDay ? 0 : utcToZoned(due.ms, timeZone).minutes;
  const completionKey = utcToZoned(args.completedAtMs, timeZone).dateKey;

  let remaining = rule.count;
  let key = mode === "fromCompletion" ? completionKey : dueKey;
  const anchorKey = key;

  for (let step = 0; step < MAX_STEPS; step += 1) {
    if (remaining !== undefined) {
      if (remaining <= 1) return null;
      remaining -= 1;
    }
    key = stepOnce(rule, key, anchorKey);
    const ms = due.allDay ? allDayDueMs(key) : zonedToUtcMs(key, minutes, timeZone);
    if (rule.untilMs !== undefined && ms > rule.untilMs) return null;
    if (mode === "fromDue" && key < completionKey) continue;
    return {
      due: { ms, allDay: due.allDay },
      recurrence: formatTaskRule({ ...rule, count: remaining }),
      dayShift: daysBetween(dueKey, key),
    };
  }
  return null;
}

/** Move an instant by whole calendar days, keeping its wall-clock time. */
export function shiftByCalendarDays(
  ms: number,
  days: number,
  timeZone: string,
): number {
  const { dateKey, minutes } = utcToZoned(ms, timeZone);
  return zonedToUtcMs(addDaysToDateKey(dateKey, days), minutes, timeZone);
}

function stepOnce(rule: TaskRule, key: string, anchorKey: string): string {
  switch (rule.freq) {
    case "DAILY":
      return addDaysToDateKey(key, rule.interval);
    case "WEEKLY": {
      if (!rule.byWeekday || rule.byWeekday.length === 0) {
        return addDaysToDateKey(key, 7 * rule.interval);
      }
      const anchorWeek = mondayOf(anchorKey);
      let candidate = key;
      for (let i = 0; i < 7 * rule.interval + 7; i += 1) {
        candidate = addDaysToDateKey(candidate, 1);
        const weeks = Math.round(
          daysBetween(anchorWeek, mondayOf(candidate)) / 7,
        );
        if (
          weeks % rule.interval === 0 &&
          rule.byWeekday.includes(weekdayOfDateKey(candidate))
        ) {
          return candidate;
        }
      }
      return addDaysToDateKey(key, 7 * rule.interval);
    }
    case "MONTHLY":
      return addMonthsClamped(key, rule.interval, anchorKey);
    case "YEARLY":
      return addMonthsClamped(key, 12 * rule.interval, anchorKey);
  }
}

/** Add months, clamping to the month's last day, but aiming for the anchor's
 * day-of-month so a series that started on the 31st returns to the 31st after
 * passing through a 30-day month. */
function addMonthsClamped(key: string, months: number, anchorKey: string): string {
  const parsed = parseDateKey(key)!;
  const anchorDay = parseDateKey(anchorKey)!.day;
  const total = parsed.year * 12 + (parsed.month - 1) + months;
  const year = Math.floor(total / 12);
  const month = (total % 12) + 1;
  const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(Math.max(anchorDay, parsed.day), lastDay);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function mondayOf(key: string): string {
  const weekday = weekdayOfDateKey(key);
  return addDaysToDateKey(key, -((weekday + 6) % 7));
}

function daysBetween(fromKey: string, toKey: string): number {
  return Math.round((Date.parse(`${toKey}T00:00:00Z`) - Date.parse(`${fromKey}T00:00:00Z`)) / MS_PER_DAY);
}

function positiveInt(text: string): number | null {
  if (!/^[1-9]\d{0,5}$/.test(text)) return null;
  return Number(text);
}

function parseUntil(text: string): number | null {
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})Z?)?$/.exec(text);
  if (!m) return null;
  const [year, month, day] = [Number(m[1]), Number(m[2]), Number(m[3])];
  if (m[4] === undefined) {
    // A bare date is inclusive of that whole (UTC) day.
    return Date.UTC(year, month - 1, day, 23, 59, 59);
  }
  return Date.UTC(year, month - 1, day, Number(m[4]), Number(m[5]), Number(m[6]));
}

function formatUntil(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}
