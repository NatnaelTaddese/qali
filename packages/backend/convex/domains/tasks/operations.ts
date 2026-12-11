/**
 * Multi-row task operations: status changes, trash, restore and moves. Each
 * touches at most a task and its subtasks (≤ MAX_SUBTASKS + 1 rows), so every
 * one fits a single transaction.
 */

import { nextTaskOccurrence, shiftByCalendarDays } from "@qali/domain/tasks";

import type { Id } from "../../_generated/dataModel";
import {
  fail,
  subtasksOf,
  topOfListKey,
  trashedSubtasksOf,
  type TaskDoc,
  type TaskListDoc,
} from "./model";
import type { TaskWriter } from "./writer";

/** Marker pushed instead of the local due-date advance (see WriteOptions). */
export const COMPLETE_OCCURRENCE = "completeOccurrence";

/**
 * Complete a task. A recurring top-level task stays one live row: its due
 * date (and time block) advance to the next occurrence, its checklist resets,
 * and a completed history record of this occurrence is written beside it.
 * Returns the history record's id for a recurring task.
 */
export async function completeTask(
  w: TaskWriter,
  task: TaskDoc,
  nowMs: number,
): Promise<Id<"tasks"> | null> {
  if (task.status === "completed") return null;
  const next =
    task.recurrence && !task.parentTaskId && task.dueMs !== undefined
      ? nextTaskOccurrence({
          recurrence: task.recurrence,
          due: { ms: task.dueMs, allDay: task.dueAllDay ?? false },
          completedAtMs: nowMs,
          timeZone: task.timeZone ?? "UTC",
          mode: task.recurrenceMode,
        })
      : null;
  if (!next) {
    await w.patch(task, { status: "completed", completedAt: nowMs });
    return null;
  }

  const record = await w.insert({
    userId: task.userId,
    listId: task.listId,
    title: task.title,
    notes: task.notes,
    status: "completed",
    completedAt: nowMs,
    priority: task.priority,
    tags: [],
    dueMs: task.dueMs,
    dueAllDay: task.dueAllDay,
    timeZone: task.timeZone,
    // The rule this occurrence ran under, so reopening it can step back.
    recurrence: undefined,
    sortKey: task.sortKey,
    occurrenceOf: task._id,
    createdAt: nowMs,
    updatedAt: nowMs,
  });

  const timeZone = task.timeZone ?? "UTC";
  const shift = (ms: number | undefined) =>
    ms === undefined ? undefined : shiftByCalendarDays(ms, next.dayShift, timeZone);
  for (const sub of await subtasksOf(w.ctx, task._id)) {
    if (sub.status === "completed") {
      await w.patch(sub, { status: "open", completedAt: undefined });
    }
  }
  const live = (await w.ctx.db.get(task._id))!;
  await w.patch(
    live,
    {
      dueMs: next.due.ms,
      recurrence: next.recurrence,
      scheduledStartMs: shift(live.scheduledStartMs),
      scheduledEndMs: shift(live.scheduledEndMs),
      linkedEvent: undefined,
      linkedEventKey: undefined,
    },
    { pushAs: [COMPLETE_OCCURRENCE] },
  );
  // Stamp the record with the live row's new version so a reopen can tell
  // whether the user has touched the advanced task since.
  const advanced = (await w.ctx.db.get(task._id))!;
  await w.ctx.db.patch(record._id, {
    recurrence: task.recurrence,
    updatedAt: advanced.updatedAt,
  });
  return record._id;
}

/**
 * Reopen a completed task. Reopening the history record of a recurring
 * completion steps the live task back to this occurrence when nobody has
 * touched it since; otherwise the record becomes an ordinary open task.
 */
export async function reopenTask(w: TaskWriter, task: TaskDoc): Promise<void> {
  if (task.status === "open") return;
  if (!task.occurrenceOf) {
    await w.patch(task, { status: "open", completedAt: undefined });
    return;
  }
  const live = await w.ctx.db.get(task.occurrenceOf);
  if (
    live &&
    live.deletedAt === undefined &&
    live.status === "open" &&
    live.updatedAt === task.updatedAt &&
    task.dueMs !== undefined &&
    live.dueMs !== undefined
  ) {
    const back = task.dueMs - live.dueMs;
    await w.patch(live, {
      dueMs: task.dueMs,
      recurrence: task.recurrence,
      scheduledStartMs: live.scheduledStartMs === undefined ? undefined : live.scheduledStartMs + back,
      scheduledEndMs: live.scheduledEndMs === undefined ? undefined : live.scheduledEndMs + back,
    });
    await w.remove(task);
    return;
  }
  await w.patch(task, {
    status: "open",
    completedAt: undefined,
    occurrenceOf: undefined,
    recurrence: undefined,
  });
}

/** Trash a task and its subtasks with one shared stamp, so a restore brings
 * back exactly what went together. */
export async function trashTask(w: TaskWriter, task: TaskDoc, nowMs: number): Promise<void> {
  if (task.deletedAt !== undefined) return;
  if (!task.parentTaskId) {
    for (const sub of await subtasksOf(w.ctx, task._id)) {
      // The parent's counters keep counting these: they return with it.
      await w.patch(sub, { deletedAt: nowMs }, { touch: false, skipCounters: true });
    }
  }
  await w.patch(task, { deletedAt: nowMs }, { touch: false });
}

export async function restoreTask(w: TaskWriter, task: TaskDoc): Promise<void> {
  const stamp = task.deletedAt;
  if (stamp === undefined) return;
  let listId = task.listId;
  if (task.parentTaskId) {
    const parent = await w.ctx.db.get(task.parentTaskId);
    if (!parent || parent.deletedAt !== undefined) fail("Restore the parent task first");
    // The parent may have moved lists while this subtask sat in the trash.
    listId = parent.listId;
  }
  const list = await w.ctx.db.get(listId);
  if (!list || list.deletedAt !== undefined) fail("That task's list was deleted");
  await w.patch(task, { deletedAt: undefined, listId }, { touch: false });
  if (!task.parentTaskId) {
    for (const sub of await trashedSubtasksOf(w.ctx, task._id, stamp)) {
      await w.patch(sub, { deletedAt: undefined }, { touch: false, skipCounters: true });
    }
  }
}

/** Move a top-level task (and its subtasks) to another list. */
export async function moveTaskToList(
  w: TaskWriter,
  task: TaskDoc,
  list: TaskListDoc,
  sortKey?: string,
  options: { clearRemote?: boolean } = {},
): Promise<TaskDoc> {
  if (task.parentTaskId) fail("Move the parent task instead");
  if (task.listId === list._id) {
    return sortKey === undefined ? task : await w.patch(task, { sortKey });
  }
  const remote = options.clearRemote ? { remoteId: undefined, remoteVersion: undefined } : {};
  const subtasks = await subtasksOf(w.ctx, task._id);
  const moved = await w.patch(task, {
    listId: list._id,
    sortKey: sortKey ?? (await topOfListKey(w.ctx, list._id)),
    ...remote,
  });
  for (const sub of subtasks) {
    await w.patch(sub, { listId: list._id, ...remote }, { touch: false });
  }
  return moved;
}

/** Hard-delete a task with its subtasks (trashed ones included). */
export async function destroyTask(w: TaskWriter, task: TaskDoc): Promise<number> {
  let rows = 0;
  if (!task.parentTaskId) {
    const subs = await w.ctx.db
      .query("tasks")
      .withIndex("by_parentTaskId_and_deletedAt_and_sortKey", (q) =>
        q.eq("parentTaskId", task._id),
      )
      .take(200);
    for (const sub of subs) {
      await w.remove(sub, { skipCounters: true });
      rows += 1;
    }
  }
  await w.remove(task);
  return rows + 1;
}
