/**
 * Tasks, provider-neutral.
 *
 * One model for Qali's own lists and every task provider plugged in later
 * (TickTick, Todoist, …). Plugins translate their wire shapes into these
 * units; the UI and the backend only ever reason in them.
 *
 * Time follows the calendar's conventions so tasks and events sit on one
 * grid: a timed due date is a real instant, an all-day (date-only) due date is
 * UTC midnight of a floating calendar date, exactly like an all-day event's
 * `startMs`.
 */

import { MS_PER_MINUTE, utcToZoned } from "../availability";
import { MAX_REMINDER_MINUTES } from "../reminders";

export const MAX_TASK_TITLE_LENGTH = 500;
export const MAX_TASK_NOTES_LENGTH = 20_000;
export const MAX_TASK_TAGS = 10;
export const MAX_TAG_LENGTH = 40;
/** Per parent. Also bounds every cascade (trash, move) to one transaction. */
export const MAX_SUBTASKS = 100;
export const MAX_TASK_REMINDERS = 5;
/** Per user, across every source. Lists are read whole, so this bounds it. */
export const MAX_TASK_LISTS = 200;
export const MAX_LIST_NAME_LENGTH = 80;
/** A time block shorter than one grid snap would be invisible. */
export const MIN_TASK_BLOCK_MINUTES = 15;
/** A time block is a plan for a day, not a multi-day span. */
export const MAX_TASK_BLOCK_MINUTES = 24 * 60;
/** All-day task reminders may fire on the day itself: -540 is 09:00. */
export const MIN_TASK_REMINDER_MINUTES = -24 * 60 + 1;
/** Trashed tasks stay restorable for this long. */
export const TASK_TRASH_RETENTION_MS = 30 * 24 * 60 * MS_PER_MINUTE;
/** Completed tasks (and recurring-completion records) are kept this long. */
export const COMPLETED_TASK_RETENTION_MS = 365 * 24 * 60 * MS_PER_MINUTE;

/** List colours are keys into the app's `--event-*` palette, so a list's
 * tasks read in the same hues as events. */
export const TASK_LIST_COLORS = ["neutral", "1", "2", "3", "4", "5", "6", "7", "8"] as const;
export type TaskListColor = (typeof TASK_LIST_COLORS)[number];

export function isTaskListColor(value: string): value is TaskListColor {
  return (TASK_LIST_COLORS as readonly string[]).includes(value);
}

/** 0 = none, 1 = low, 2 = medium, 3 = high. Plugins map provider scales
 * (TickTick 0/1/3/5, Todoist 1–4 inverted) onto this. */
export type TaskPriority = 0 | 1 | 2 | 3;

export function isTaskPriority(value: number): value is TaskPriority {
  return value === 0 || value === 1 || value === 2 || value === 3;
}

export type TaskStatus = "open" | "completed";

/** How a recurring task finds its next due date: on the rule's own cadence
 * from the due date, or counted from the day it was actually completed. */
export type TaskRecurrenceMode = "fromDue" | "fromCompletion";

export interface TaskDue {
  readonly ms: number;
  readonly allDay: boolean;
}

/** Minutes before the anchor: the due instant for a timed task, local
 * midnight of the due date for an all-day one (negative = later that day). */
export interface TaskReminder {
  readonly minutes: number;
}

/** A rejection the caller can fix; its message is safe to show. */
export class TaskValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TaskValidationError";
  }
}

function collapse(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

export function normalizeTaskTitle(title: string): string {
  const cleaned = collapse(title);
  if (!cleaned) throw new TaskValidationError("A task needs a title");
  if (cleaned.length > MAX_TASK_TITLE_LENGTH) {
    throw new TaskValidationError(
      `Task titles can be at most ${MAX_TASK_TITLE_LENGTH} characters`,
    );
  }
  return cleaned;
}

export function normalizeListName(name: string): string {
  const cleaned = collapse(name);
  if (!cleaned) throw new TaskValidationError("A list needs a name");
  if (cleaned.length > MAX_LIST_NAME_LENGTH) {
    throw new TaskValidationError(
      `List names can be at most ${MAX_LIST_NAME_LENGTH} characters`,
    );
  }
  return cleaned;
}

export function normalizeTaskNotes(notes: string | null | undefined): string | undefined {
  const trimmed = notes?.trim() ?? "";
  if (trimmed.length > MAX_TASK_NOTES_LENGTH) {
    throw new TaskValidationError("Notes are too long");
  }
  return trimmed || undefined;
}

/** Tags compare case-insensitively and never carry the leading `#`. */
export function normalizeTag(tag: string): string {
  return tag.trim().replace(/^#+/, "").replace(/\s+/g, "-").toLowerCase();
}

export function normalizeTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of tags) {
    const tag = normalizeTag(raw);
    if (!tag) continue;
    if (tag.length > MAX_TAG_LENGTH) {
      throw new TaskValidationError(`Tags can be at most ${MAX_TAG_LENGTH} characters`);
    }
    if (!out.includes(tag)) out.push(tag);
  }
  if (out.length > MAX_TASK_TAGS) {
    throw new TaskValidationError(`A task can have at most ${MAX_TASK_TAGS} tags`);
  }
  return out;
}

/** Deduped, ascending, range-checked reminder offsets. */
export function normalizeTaskReminders(reminders: readonly TaskReminder[]): TaskReminder[] {
  const minutes = new Set<number>();
  for (const r of reminders) {
    if (
      !Number.isInteger(r.minutes) ||
      r.minutes < MIN_TASK_REMINDER_MINUTES ||
      r.minutes > MAX_REMINDER_MINUTES
    ) {
      throw new TaskValidationError("Reminder offset out of range");
    }
    minutes.add(r.minutes);
  }
  if (minutes.size > MAX_TASK_REMINDERS) {
    throw new TaskValidationError(`A task can have at most ${MAX_TASK_REMINDERS} reminders`);
  }
  return [...minutes].sort((a, b) => a - b).map((m) => ({ minutes: m }));
}

export function validateTaskDue(due: TaskDue): void {
  if (!Number.isFinite(due.ms)) throw new TaskValidationError("Invalid due date");
  if (due.allDay && due.ms % 86_400_000 !== 0) {
    throw new TaskValidationError("An all-day due date must be a UTC midnight");
  }
}

/** A block must end after it starts and fit in a day. */
export function validateTaskBlock(startMs: number, endMs: number): void {
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    throw new TaskValidationError("Invalid time block");
  }
  const minutes = (endMs - startMs) / MS_PER_MINUTE;
  if (minutes < MIN_TASK_BLOCK_MINUTES || minutes > MAX_TASK_BLOCK_MINUTES) {
    throw new TaskValidationError("A time block must be between 15 minutes and a day long");
  }
}

export function validateTimeZone(timeZone: string): string {
  try {
    new Intl.DateTimeFormat(undefined, { timeZone });
  } catch {
    throw new TaskValidationError("Unknown time zone");
  }
  return timeZone;
}

/** The calendar date a due date falls on in `timeZone`. */
export function dueDateKey(due: TaskDue, timeZone: string): string {
  return due.allDay
    ? new Date(due.ms).toISOString().slice(0, 10)
    : utcToZoned(due.ms, timeZone).dateKey;
}

/** UTC midnight of a date key: the all-day due representation. */
export function allDayDueMs(dateKey: string): number {
  return Date.parse(`${dateKey}T00:00:00Z`);
}

// --- The field split ------------------------------------------------------------
//
// A task row carries two kinds of field:
//  - mirrored: what a task provider can hold. A plugin reads and writes
//    exactly these, gated by its capabilities.
//  - overlay: Qali-only planning state (manual order, time block, linked
//    calendar event). Never leaves Qali, which is how time-blocking survives
//    on a list synced from a provider that has no such concept.

export const MIRRORED_TASK_FIELDS = [
  "title",
  "notes",
  "status",
  "completedAt",
  "priority",
  "tags",
  "dueMs",
  "dueAllDay",
  "timeZone",
  "recurrence",
  "recurrenceMode",
  "reminders",
  "listId",
  "parentTaskId",
] as const;
export type MirroredTaskField = (typeof MIRRORED_TASK_FIELDS)[number];

/** Structural equality for the plain values a task row holds. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((x, i) => sameValue(x, b[i]));
  }
  if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a).filter((k) => (a as Record<string, unknown>)[k] !== undefined);
    const kb = Object.keys(b).filter((k) => (b as Record<string, unknown>)[k] !== undefined);
    return (
      ka.length === kb.length &&
      ka.every((k) =>
        sameValue((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]),
      )
    );
  }
  return false;
}

/** Which of `fields` differ between two versions of a row. */
export function changedFields<K extends string>(
  before: Partial<Record<K, unknown>> | null,
  after: Partial<Record<K, unknown>> | null,
  fields: readonly K[],
): K[] {
  return fields.filter((field) => !sameValue(before?.[field], after?.[field]));
}
