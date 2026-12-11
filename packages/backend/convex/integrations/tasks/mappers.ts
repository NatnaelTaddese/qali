/**
 * The field boundary between a task row and a provider task. Only mirrored
 * fields cross it, fitted to the plugin's capabilities on the way out and
 * normalized to Qali's limits on the way in (a provider's data is never
 * rejected for being longer than Qali allows; it is trimmed).
 */

import {
  MAX_TASK_NOTES_LENGTH,
  MAX_TASK_TAGS,
  MAX_TASK_TITLE_LENGTH,
  allDayDueMs,
  dueDateKey,
  isSupportedTaskRule,
  normalizeTag,
  type TaskCapabilities,
} from "@qali/domain/tasks";

import type { Doc } from "../../_generated/dataModel";
import type { ProviderTaskArg } from "./validators";
import type { ProviderTaskWrite } from "./types";

type TaskDoc = Doc<"tasks">;
type TaskRow = Omit<TaskDoc, "_id" | "_creationTime">;

/** Basic HTML → plain text, for providers without rich notes. */
export function plainText(html: string): string {
  return html
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|li|h[1-6])>/gi, "\n")
    .replace(/<li[^>]*>/gi, "- ")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The provider write for a row. `fields` is the outbox's dirty set, or
 * "all" for a create. Fields the plugin can't hold are left out.
 */
export function taskWriteFromRow(
  row: TaskDoc,
  fields: readonly string[] | "all",
  caps: TaskCapabilities,
  subtasks: readonly TaskDoc[] = [],
): ProviderTaskWrite {
  const has = (field: string) => fields === "all" || fields.includes(field);
  // The due date and the repeat always travel together: providers that keep
  // the repeat inside the due date (Todoist's due string, TickTick's
  // startDate + repeatFlag) would otherwise drop one when the other changes.
  const dueOrRepeat =
    has("dueMs") || has("dueAllDay") || has("timeZone") || has("recurrence") || has("recurrenceMode");
  const out: { -readonly [K in keyof ProviderTaskWrite]: ProviderTaskWrite[K] } = {};
  if (has("title")) out.title = row.title;
  if (has("notes")) {
    out.notes = row.notes === undefined ? null : caps.richNotes ? row.notes : plainText(row.notes);
  }
  if (has("status")) out.completed = row.status === "completed";
  if (has("completeOccurrence")) out.completed = true;
  if (has("priority") && caps.priority) out.priority = row.priority;
  if (has("tags") && caps.tags) out.tags = row.tags;
  if (dueOrRepeat) {
    if (row.dueMs === undefined) {
      out.due = null;
    } else if (!row.dueAllDay && !caps.dueTime) {
      // A date-only provider gets the timed due date's calendar day.
      const key = dueDateKey({ ms: row.dueMs, allDay: false }, row.timeZone ?? "UTC");
      out.due = { ms: allDayDueMs(key), allDay: true };
    } else {
      out.due = { ms: row.dueMs, allDay: row.dueAllDay ?? false };
    }
    if (row.timeZone) out.timeZone = row.timeZone;
  }
  if (dueOrRepeat && caps.recurrence) {
    out.recurrence = row.recurrence ?? null;
    if (row.recurrenceMode) out.recurrenceMode = row.recurrenceMode;
  }
  if (has("reminders") && caps.maxReminders > 0) {
    out.reminders = row.reminders ? row.reminders.slice(0, caps.maxReminders) : null;
  }
  if ((has("checklist") || fields === "all") && caps.subtasks === "checklist") {
    out.checklist = subtasks.map((sub) => ({
      id: sub.remoteId,
      title: sub.title,
      completed: sub.status === "completed",
    }));
  }
  return out;
}

function clampTags(tags: readonly string[]): string[] {
  const out: string[] = [];
  for (const raw of tags) {
    const tag = normalizeTag(raw).slice(0, 40);
    if (tag && !out.includes(tag)) out.push(tag);
    if (out.length === MAX_TASK_TAGS) break;
  }
  return out;
}

/**
 * The row fields a provider task sets. Only fields the provider spoke about
 * (and the plugin's capabilities cover) appear in the result: absent keys
 * leave Qali's value alone.
 */
export function rowFieldsFromProviderTask(
  task: ProviderTaskArg,
  caps: TaskCapabilities,
): Partial<TaskRow> {
  const out: Partial<TaskRow> = {};
  out.title = task.title.replace(/\s+/g, " ").trim().slice(0, MAX_TASK_TITLE_LENGTH) || "(No title)";
  out.status = task.completed ? "completed" : "open";
  out.completedAt = task.completed ? (task.completedAtMs ?? Date.now()) : undefined;
  if (task.notes !== undefined) {
    out.notes = task.notes?.trim().slice(0, MAX_TASK_NOTES_LENGTH) || undefined;
  }
  if (task.priority !== undefined && caps.priority) out.priority = task.priority;
  if (task.tags !== undefined && caps.tags) out.tags = clampTags(task.tags);
  if (task.due !== undefined) {
    out.dueMs = task.due?.ms;
    out.dueAllDay = task.due ? task.due.allDay : undefined;
    if (task.due?.allDay && task.due.ms % 86_400_000 !== 0) {
      out.dueMs = allDayDueMs(new Date(task.due.ms).toISOString().slice(0, 10));
    }
  }
  if (task.timeZone !== undefined) out.timeZone = task.timeZone;
  if (task.recurrence !== undefined && caps.recurrence) {
    const rule = task.recurrence && isSupportedTaskRule(task.recurrence) ? task.recurrence : undefined;
    out.recurrence = rule;
    out.recurrenceMode = rule ? task.recurrenceMode : undefined;
  }
  if (task.reminders !== undefined && caps.maxReminders > 0) {
    out.reminders = task.reminders ?? [];
  }
  // A repeat needs a due date to step from.
  const dueAfter = "dueMs" in out ? out.dueMs : undefined;
  if (out.recurrence && dueAfter === undefined && task.due === null) {
    out.recurrence = undefined;
    out.recurrenceMode = undefined;
  }
  return out;
}
