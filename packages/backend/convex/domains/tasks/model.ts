/**
 * Tasks domain model: ownership checks, input validation against a list's
 * capabilities, and ordering helpers. No Convex function wrappers here, and
 * no writes: every write goes through `TaskWriter` (writer.ts).
 */

import {
  MAX_SUBTASKS,
  TaskValidationError,
  isSupportedTaskRule,
  isTaskPriority,
  keyBetween,
  normalizeTags,
  normalizeTaskNotes,
  normalizeTaskReminders,
  normalizeTaskTitle,
  validateTaskBlock,
  validateTaskDue,
  validateTimeZone,
  type TaskCapabilities,
  type TaskReminder,
} from "@qali/domain/tasks";

import type { Doc, Id } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { capabilitiesForProvider } from "../../integrations/tasks/registry";

export type TaskDoc = Doc<"tasks">;
export type TaskListDoc = Doc<"taskLists">;
export type TaskRow = Omit<TaskDoc, "_id" | "_creationTime">;

export const INBOX_NAME = "Inbox";

/** Every rejection a caller can fix reads as a plain message. */
export function fail(message: string): never {
  throw new TaskValidationError(message);
}

// --- Lists ---------------------------------------------------------------------

/** Every live list of the user, in menu order. Bounded by MAX_TASK_LISTS. */
export async function liveLists(ctx: QueryCtx, userId: string): Promise<TaskListDoc[]> {
  const lists = await ctx.db
    .query("taskLists")
    .withIndex("by_userId_and_sortKey", (q) => q.eq("userId", userId))
    .take(400);
  return lists.filter((list) => list.deletedAt === undefined);
}

export async function findInbox(ctx: QueryCtx, userId: string): Promise<TaskListDoc | null> {
  return (await liveLists(ctx, userId)).find((list) => list.isInbox) ?? null;
}

/** The user's Inbox, created on first use. It sorts first. */
export async function ensureInbox(ctx: MutationCtx, userId: string): Promise<TaskListDoc> {
  const lists = await liveLists(ctx, userId);
  const existing = lists.find((list) => list.isInbox);
  if (existing) return existing;
  const now = Date.now();
  const id = await ctx.db.insert("taskLists", {
    userId,
    name: INBOX_NAME,
    color: "neutral",
    sortKey: keyBetween(null, lists[0]?.sortKey ?? null),
    isInbox: true,
    writable: true,
    createdAt: now,
    updatedAt: now,
  });
  return (await ctx.db.get(id))!;
}

export async function ownedList(
  ctx: QueryCtx,
  userId: string,
  listId: Id<"taskLists">,
): Promise<TaskListDoc> {
  const list = await ctx.db.get(listId);
  if (!list || list.userId !== userId || list.deletedAt !== undefined) fail("List not found");
  return list;
}

/** A list the caller may write tasks into. */
export async function writableList(
  ctx: QueryCtx,
  userId: string,
  listId: Id<"taskLists">,
): Promise<TaskListDoc> {
  const list = await ownedList(ctx, userId, listId);
  if (!list.writable) fail("This list is read-only");
  return list;
}

/** The provider a list syncs with, or undefined for Qali's own lists. */
export async function providerOfList(
  ctx: QueryCtx,
  list: TaskListDoc,
): Promise<string | undefined> {
  if (!list.connectionId) return undefined;
  const connection = await ctx.db.get(list.connectionId);
  return connection?.provider ?? "";
}

export async function capabilitiesOfList(
  ctx: QueryCtx,
  list: TaskListDoc,
): Promise<TaskCapabilities> {
  return capabilitiesForProvider(await providerOfList(ctx, list));
}

// --- Tasks ---------------------------------------------------------------------

export async function ownedTask(
  ctx: QueryCtx,
  userId: string,
  taskId: Id<"tasks">,
  options: { includeTrashed?: boolean } = {},
): Promise<TaskDoc> {
  const task = await ctx.db.get(taskId);
  if (
    !task ||
    task.userId !== userId ||
    (!options.includeTrashed && task.deletedAt !== undefined)
  ) {
    fail("Task not found");
  }
  return task;
}

/** A parent's live subtasks in manual order (at most MAX_SUBTASKS). */
export async function subtasksOf(ctx: QueryCtx, parentId: Id<"tasks">): Promise<TaskDoc[]> {
  return await ctx.db
    .query("tasks")
    .withIndex("by_parentTaskId_and_deletedAt_and_sortKey", (q) =>
      q.eq("parentTaskId", parentId).eq("deletedAt", undefined),
    )
    .take(MAX_SUBTASKS);
}

/** Subtasks trashed together with their parent (same stamp). */
export async function trashedSubtasksOf(
  ctx: QueryCtx,
  parentId: Id<"tasks">,
  stamp: number,
): Promise<TaskDoc[]> {
  return await ctx.db
    .query("tasks")
    .withIndex("by_parentTaskId_and_deletedAt_and_sortKey", (q) =>
      q.eq("parentTaskId", parentId).eq("deletedAt", stamp),
    )
    .take(MAX_SUBTASKS);
}

/** A key above every open top-level task in the list (new tasks go on top). */
export async function topOfListKey(ctx: QueryCtx, listId: Id<"taskLists">): Promise<string> {
  const first = await ctx.db
    .query("tasks")
    .withIndex("by_listId_deletedAt_parentTaskId_status_sortKey", (q) =>
      q
        .eq("listId", listId)
        .eq("deletedAt", undefined)
        .eq("parentTaskId", undefined)
        .eq("status", "open"),
    )
    .first();
  return keyBetween(null, first?.sortKey ?? null);
}

/** A key after every subtask of the parent (checklists grow downwards). */
export async function endOfSubtasksKey(ctx: QueryCtx, parentId: Id<"tasks">): Promise<string> {
  const last = await ctx.db
    .query("tasks")
    .withIndex("by_parentTaskId_and_deletedAt_and_sortKey", (q) =>
      q.eq("parentTaskId", parentId).eq("deletedAt", undefined),
    )
    .order("desc")
    .first();
  return keyBetween(last?.sortKey ?? null, null);
}

/** A key between two neighbours the client saw. A stale pair (a concurrent
 * move reordered them) falls back to "just after `prev`". */
export function keyBetweenNeighbours(prev: string | null, next: string | null): string {
  if (prev !== null && next !== null && prev >= next) return keyBetween(prev, null);
  return keyBetween(prev, next);
}

export function linkedEventKey(localCalendarId: Id<"calendars">, providerEventId: string): string {
  return `${localCalendarId}:${providerEventId}`;
}

// --- Input ----------------------------------------------------------------------

export interface TaskFieldInput {
  title?: string;
  notes?: string | null;
  priority?: number;
  tags?: string[];
  due?: { ms: number; allDay: boolean } | null;
  timeZone?: string;
  recurrence?: string[] | null;
  recurrenceMode?: "fromDue" | "fromCompletion";
  reminders?: TaskReminder[] | null;
  schedule?: { startMs: number; endMs: number } | null;
}

/**
 * Turn user input into a row patch, enforcing the owning list's capabilities
 * and the domain limits. `undefined` leaves a field alone; `null` clears it.
 */
export function taskPatchFromInput(
  input: TaskFieldInput,
  caps: TaskCapabilities,
): Partial<TaskRow> {
  const patch: Partial<TaskRow> = {};
  if (input.title !== undefined) patch.title = normalizeTaskTitle(input.title);
  if (input.notes !== undefined) patch.notes = normalizeTaskNotes(input.notes);
  if (input.priority !== undefined) {
    if (!isTaskPriority(input.priority)) fail("Invalid priority");
    if (!caps.priority && input.priority !== 0) fail("This list has no priorities");
    patch.priority = input.priority;
  }
  if (input.tags !== undefined) {
    const tags = normalizeTags(input.tags);
    if (!caps.tags && tags.length > 0) fail("This list has no tags");
    patch.tags = tags;
  }
  if (input.due !== undefined) {
    if (input.due === null) {
      patch.dueMs = undefined;
      patch.dueAllDay = undefined;
    } else {
      validateTaskDue(input.due);
      if (!input.due.allDay && !caps.dueTime) fail("This list only holds due dates, not times");
      patch.dueMs = input.due.ms;
      patch.dueAllDay = input.due.allDay;
    }
  }
  if (input.timeZone !== undefined) patch.timeZone = validateTimeZone(input.timeZone);
  if (input.recurrenceMode !== undefined) patch.recurrenceMode = input.recurrenceMode;
  if (input.recurrence !== undefined) {
    if (input.recurrence === null || input.recurrence.length === 0) {
      patch.recurrence = undefined;
      patch.recurrenceMode = undefined;
    } else {
      if (!caps.recurrence) fail("This list has no repeating tasks");
      if (!isSupportedTaskRule(input.recurrence)) fail("Unsupported repeat rule");
      patch.recurrence = input.recurrence;
    }
  }
  if (input.reminders !== undefined) {
    if (input.reminders === null) {
      patch.reminders = undefined;
    } else {
      const reminders = normalizeTaskReminders(input.reminders);
      if (reminders.length > caps.maxReminders) {
        fail(
          caps.maxReminders === 0
            ? "This list has no reminders"
            : `This list holds at most ${caps.maxReminders} reminders`,
        );
      }
      patch.reminders = reminders;
    }
  }
  if (input.schedule !== undefined) {
    if (input.schedule === null) {
      patch.scheduledStartMs = undefined;
      patch.scheduledEndMs = undefined;
    } else {
      validateTaskBlock(input.schedule.startMs, input.schedule.endMs);
      patch.scheduledStartMs = input.schedule.startMs;
      patch.scheduledEndMs = input.schedule.endMs;
    }
  }
  return patch;
}

/** Whole-row invariants that span fields. */
export function assertTaskConsistent(task: TaskRow): void {
  if (task.recurrence) {
    if (task.parentTaskId) fail("Subtasks can't repeat");
    if (task.dueMs === undefined) fail("A repeating task needs a due date");
  }
  if ((task.dueMs === undefined) !== (task.dueAllDay === undefined)) fail("Invalid due date");
  if ((task.scheduledStartMs === undefined) !== (task.scheduledEndMs === undefined)) {
    fail("Invalid time block");
  }
}
