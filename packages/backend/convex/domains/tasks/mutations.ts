/** Write side of the tasks domain, at `api.domains.tasks.mutations.*`. Each
 * public mutation resolves the caller and delegates to a `*Core(ctx, userId,
 * args)`, so tests and the assistant drive the exact same code. */

import {
  MAX_SUBTASKS,
  MAX_TASK_LISTS,
  isTaskListColor,
  keyBetween,
  normalizeListName,
} from "@qali/domain/tasks";
import { v, type Infer } from "convex/values";

import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import { internalMutation, mutation, type MutationCtx } from "../../_generated/server";
import { authComponent } from "../../auth";
import { consumeRateLimit } from "../../infrastructure/rateLimit";
import { capabilitiesForProvider } from "../../integrations/tasks/registry";
import {
  capabilitiesOfList,
  endOfSubtasksKey,
  ensureInbox,
  fail,
  keyBetweenNeighbours,
  liveLists,
  ownedList,
  ownedTask,
  taskPatchFromInput,
  topOfListKey,
  writableList,
} from "./model";
import {
  completeTask,
  destroyTask,
  moveTaskToList,
  reopenTask,
  restoreTask as restoreTaskRow,
  trashTask as trashTaskRow,
} from "./operations";
import { enqueueOutbox } from "./outbox";
import { TaskWriter } from "./writer";

async function requireUserId(ctx: MutationCtx): Promise<string> {
  const user = await authComponent.safeGetAuthUser(ctx);
  if (!user) throw new Error("Not authenticated");
  return user._id;
}

const taskFieldArgs = {
  notes: v.optional(v.union(v.string(), v.null())),
  priority: v.optional(v.number()),
  tags: v.optional(v.array(v.string())),
  due: v.optional(v.union(v.object({ ms: v.number(), allDay: v.boolean() }), v.null())),
  timeZone: v.optional(v.string()),
  recurrence: v.optional(v.union(v.array(v.string()), v.null())),
  recurrenceMode: v.optional(v.union(v.literal("fromDue"), v.literal("fromCompletion"))),
  reminders: v.optional(v.union(v.array(v.object({ minutes: v.number() })), v.null())),
  schedule: v.optional(
    v.union(v.object({ startMs: v.number(), endMs: v.number() }), v.null()),
  ),
};

// --- Lists ---------------------------------------------------------------------

const createListArgs = v.object({
  name: v.string(),
  color: v.optional(v.string()),
  /** Create it in a connected app instead of in Qali. */
  connectionId: v.optional(v.id("taskConnections")),
});

export async function createListCore(
  ctx: MutationCtx,
  userId: string,
  args: Infer<typeof createListArgs>,
): Promise<Id<"taskLists">> {
  await ensureInbox(ctx, userId);
  const lists = await liveLists(ctx, userId);
  if (lists.length >= MAX_TASK_LISTS) fail(`At most ${MAX_TASK_LISTS} lists`);
  const color = args.color ?? "neutral";
  if (!isTaskListColor(color)) fail("Unknown colour");
  if (args.connectionId) {
    const connection = await ctx.db.get(args.connectionId);
    if (!connection || connection.userId !== userId || connection.status !== "active") {
      fail("That account isn't connected");
    }
    if (!capabilitiesForProvider(connection.provider).manageLists) {
      fail("Lists can't be created in that app from Qali");
    }
  }
  const now = Date.now();
  const listId = await ctx.db.insert("taskLists", {
    userId,
    connectionId: args.connectionId,
    name: normalizeListName(args.name),
    color,
    sortKey: keyBetween(lists[lists.length - 1]?.sortKey ?? null, null),
    isInbox: false,
    writable: true,
    createdAt: now,
    updatedAt: now,
  });
  if (args.connectionId) {
    await enqueueOutbox(
      ctx,
      { userId, connectionId: args.connectionId, kind: "list", listId, op: "upsert", dirty: ["name", "color"] },
      { known: false },
    );
  }
  return listId;
}

export const createList = mutation({
  args: createListArgs.fields,
  returns: v.id("taskLists"),
  handler: async (ctx, args) => createListCore(ctx, await requireUserId(ctx), args),
});

const updateListArgs = v.object({
  listId: v.id("taskLists"),
  name: v.optional(v.string()),
  color: v.optional(v.string()),
  /** Neighbours after a drag in the list menu. */
  prevListId: v.optional(v.union(v.id("taskLists"), v.null())),
  nextListId: v.optional(v.union(v.id("taskLists"), v.null())),
});

export async function updateListCore(
  ctx: MutationCtx,
  userId: string,
  args: Infer<typeof updateListArgs>,
): Promise<null> {
  const list = await ownedList(ctx, userId, args.listId);
  const patch: { name?: string; color?: string; sortKey?: string; updatedAt: number } = {
    updatedAt: Date.now(),
  };
  const dirty: string[] = [];
  if (args.name !== undefined) {
    if (list.isInbox) fail("The Inbox can't be renamed");
    patch.name = normalizeListName(args.name);
    if (patch.name !== list.name) dirty.push("name");
  }
  if (args.color !== undefined) {
    if (!isTaskListColor(args.color)) fail("Unknown colour");
    patch.color = args.color;
    if (patch.color !== list.color) dirty.push("color");
  }
  if (args.prevListId !== undefined || args.nextListId !== undefined) {
    const prev = args.prevListId ? await ownedList(ctx, userId, args.prevListId) : null;
    const next = args.nextListId ? await ownedList(ctx, userId, args.nextListId) : null;
    patch.sortKey = keyBetweenNeighbours(prev?.sortKey ?? null, next?.sortKey ?? null);
  }
  if (list.connectionId && dirty.length > 0) {
    // Colour is Qali's own unless the provider has one; renames go upstream.
    if (dirty.includes("name") && !(await capabilitiesOfList(ctx, list)).manageLists) {
      fail("This list is renamed in its own app");
    }
    await enqueueOutbox(
      ctx,
      { userId, connectionId: list.connectionId, kind: "list", listId: list._id, op: "upsert", dirty },
      { known: list.remoteId !== undefined },
    );
  }
  await ctx.db.patch(list._id, patch);
  return null;
}

export const updateList = mutation({
  args: updateListArgs.fields,
  returns: v.null(),
  handler: async (ctx, args) => updateListCore(ctx, await requireUserId(ctx), args),
});

const deleteListArgs = v.object({
  listId: v.id("taskLists"),
  /** What happens to the list's tasks: moved to the Inbox, or deleted. */
  tasks: v.union(v.literal("moveToInbox"), v.literal("delete")),
});

export async function deleteListCore(
  ctx: MutationCtx,
  userId: string,
  args: Infer<typeof deleteListArgs>,
): Promise<null> {
  const list = await ownedList(ctx, userId, args.listId);
  if (list.isInbox) fail("The Inbox can't be deleted");
  if (list.connectionId) {
    if (!(await capabilitiesOfList(ctx, list)).manageLists || !list.writable) {
      fail("This list is deleted in its own app");
    }
    // Deleting the provider list deletes its tasks there; locally the drain
    // below moves or removes them without a per-task push.
    await enqueueOutbox(
      ctx,
      {
        userId,
        connectionId: list.connectionId,
        kind: "list",
        listId: list._id,
        op: "delete",
        dirty: [],
        remoteId: list.remoteId,
      },
      { known: list.remoteId !== undefined },
    );
  }
  const inbox = await ensureInbox(ctx, userId);
  const now = Date.now();
  await ctx.db.patch(list._id, { deletedAt: now, updatedAt: now });
  await ctx.scheduler.runAfter(0, internal.domains.tasks.mutations.drainDeletedList, {
    listId: list._id,
    inboxId: inbox._id,
    mode: args.tasks,
  });
  return null;
}

export const deleteList = mutation({
  args: deleteListArgs.fields,
  returns: v.null(),
  handler: async (ctx, args) => deleteListCore(ctx, await requireUserId(ctx), args),
});

/** Rows one drain transaction may touch. A top-level task brings at most
 * MAX_SUBTASKS rows with it, so the budget is checked per task. */
const DRAIN_ROW_BUDGET = 400;

export const drainDeletedList = internalMutation({
  args: {
    listId: v.id("taskLists"),
    inboxId: v.optional(v.id("taskLists")),
    mode: v.union(v.literal("moveToInbox"), v.literal("delete")),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const list = await ctx.db.get(args.listId);
    if (!list || list.deletedAt === undefined) return null;
    const inbox = args.inboxId ? await ctx.db.get(args.inboxId) : null;
    const moveTo = args.mode === "moveToInbox" && inbox && inbox.deletedAt === undefined ? inbox : null;
    // The provider side (if any) went with the list delete: no per-task push.
    const w = new TaskWriter(ctx, "sync");
    let touched = 0;
    const again = async () => {
      await ctx.scheduler.runAfter(0, internal.domains.tasks.mutations.drainDeletedList, args);
      return null;
    };

    // Live top-level tasks, each with its subtasks. Every pass moves the
    // batch out of this index range, so the next `take` sees fresh rows.
    for (;;) {
      const batch = await ctx.db
        .query("tasks")
        .withIndex("by_listId_deletedAt_parentTaskId_status_sortKey", (q) =>
          q.eq("listId", list._id).eq("deletedAt", undefined).eq("parentTaskId", undefined),
        )
        .take(10);
      if (batch.length === 0) break;
      for (const task of batch) {
        if (touched + MAX_SUBTASKS + 1 > DRAIN_ROW_BUDGET) return await again();
        if (moveTo) {
          await moveTaskToList(w, task, moveTo, undefined, { clearRemote: true });
          touched += 1 + (task.subtaskCount ?? 0);
        } else {
          touched += await destroyTask(w, task);
        }
      }
    }

    // Everything else in the list: trashed rows and stragglers. They can't be
    // restored into a deleted list, so they go.
    if (DRAIN_ROW_BUDGET - touched < 50) return await again();
    const rest = await ctx.db
      .query("tasks")
      .withIndex("by_listId_and_remoteId", (q) => q.eq("listId", list._id))
      .take(DRAIN_ROW_BUDGET - touched);
    for (const task of rest) await w.remove(task);
    if (rest.length > 0) return await again();

    // Keep the row while its provider delete is still queued: the push needs
    // it. The push removes it once the provider confirms.
    const pending = await ctx.db
      .query("taskOutbox")
      .withIndex("by_listId", (q) => q.eq("listId", list._id))
      .first();
    if (!pending) await ctx.db.delete(list._id);
    return null;
  },
});

// --- Tasks ---------------------------------------------------------------------

const createTaskArgs = v.object({
  title: v.string(),
  listId: v.optional(v.id("taskLists")),
  parentTaskId: v.optional(v.id("tasks")),
  ...taskFieldArgs,
});

export type CreateTaskArgs = Infer<typeof createTaskArgs>;

/** Generous for a person, tight enough to stop a runaway client. */
const CREATE_LIMIT = 300;
const CREATE_WINDOW_MS = 60_000;

export async function createTaskCore(
  ctx: MutationCtx,
  userId: string,
  args: CreateTaskArgs,
): Promise<Id<"tasks">> {
  if (!(await consumeRateLimit(ctx, `tasks:create:${userId}`, CREATE_LIMIT, CREATE_WINDOW_MS))) {
    fail("Too many new tasks at once. Try again in a minute");
  }
  const parent = args.parentTaskId ? await ownedTask(ctx, userId, args.parentTaskId) : null;
  if (parent?.parentTaskId) fail("Subtasks can't have subtasks");
  if (parent && (parent.subtaskCount ?? 0) >= MAX_SUBTASKS) {
    fail(`A task can have at most ${MAX_SUBTASKS} subtasks`);
  }
  const list = parent
    ? await writableList(ctx, userId, parent.listId)
    : args.listId
      ? await writableList(ctx, userId, args.listId)
      : await ensureInbox(ctx, userId);
  const caps = await capabilitiesOfList(ctx, list);
  if (parent && caps.subtasks === "none") fail("This list has no subtasks");

  const patch = taskPatchFromInput(args, caps);
  if (parent && caps.subtasks === "checklist") {
    // A checklist item is a title and a checkbox, nothing more.
    for (const field of ["notes", "dueMs", "recurrence", "reminders"] as const) {
      if (patch[field] !== undefined) fail("Checklist items only have a title");
    }
  }
  const now = Date.now();
  const w = new TaskWriter(ctx);
  const task = await w.insert({
    userId,
    listId: list._id,
    parentTaskId: parent?._id,
    title: patch.title!,
    notes: patch.notes,
    status: "open",
    priority: patch.priority ?? 0,
    tags: patch.tags ?? [],
    dueMs: patch.dueMs,
    dueAllDay: patch.dueAllDay,
    timeZone: patch.timeZone,
    recurrence: patch.recurrence,
    recurrenceMode: patch.recurrence ? patch.recurrenceMode : undefined,
    reminders: patch.reminders,
    scheduledStartMs: patch.scheduledStartMs,
    scheduledEndMs: patch.scheduledEndMs,
    sortKey: parent ? await endOfSubtasksKey(ctx, parent._id) : await topOfListKey(ctx, list._id),
    createdAt: now,
    updatedAt: now,
  });
  return task._id;
}

export const createTask = mutation({
  args: createTaskArgs.fields,
  returns: v.id("tasks"),
  handler: async (ctx, args) => createTaskCore(ctx, await requireUserId(ctx), args),
});

const updateTaskArgs = v.object({
  taskId: v.id("tasks"),
  title: v.optional(v.string()),
  /** Move a top-level task (with its subtasks) to another list. */
  listId: v.optional(v.id("taskLists")),
  ...taskFieldArgs,
});

export type UpdateTaskArgs = Infer<typeof updateTaskArgs>;

export async function updateTaskCore(
  ctx: MutationCtx,
  userId: string,
  args: UpdateTaskArgs,
): Promise<null> {
  const w = new TaskWriter(ctx);
  let task = await ownedTask(ctx, userId, args.taskId);
  await writableList(ctx, userId, task.listId);
  if (args.listId !== undefined && args.listId !== task.listId) {
    task = await moveTaskToList(w, task, await writableList(ctx, userId, args.listId));
  }
  const list = await ownedList(ctx, userId, task.listId);
  const { taskId: _taskId, listId: _listId, ...fields } = args;
  const patch = taskPatchFromInput(fields, await capabilitiesOfList(ctx, list));
  // Clearing the date a repeat hangs on ends the repeat with it.
  if (args.due === null && args.recurrence === undefined && task.recurrence) {
    patch.recurrence = undefined;
    patch.recurrenceMode = undefined;
  }
  if (Object.keys(patch).length > 0) await w.patch(task, patch);
  return null;
}

export const updateTask = mutation({
  args: updateTaskArgs.fields,
  returns: v.null(),
  handler: async (ctx, args) => updateTaskCore(ctx, await requireUserId(ctx), args),
});

const moveTaskArgs = v.object({
  taskId: v.id("tasks"),
  /** Target list; defaults to the task's own (a reorder). Ignored for
   * subtasks, which always live with their parent. */
  listId: v.optional(v.id("taskLists")),
  /** The rows the client shows directly above and below the drop point. */
  prevTaskId: v.optional(v.union(v.id("tasks"), v.null())),
  nextTaskId: v.optional(v.union(v.id("tasks"), v.null())),
});

export async function moveTaskCore(
  ctx: MutationCtx,
  userId: string,
  args: Infer<typeof moveTaskArgs>,
): Promise<null> {
  const task = await ownedTask(ctx, userId, args.taskId);
  const listId = task.parentTaskId ? task.listId : (args.listId ?? task.listId);
  const neighbour = async (id: Id<"tasks"> | null | undefined) => {
    if (!id) return null;
    const row = await ownedTask(ctx, userId, id);
    // Subtasks order only against their siblings. Top-level tasks may order
    // against another list's: the Today and Upcoming views mix lists, and
    // sort keys share one key space, so a drop there lands where it was let go.
    if (row.parentTaskId !== task.parentTaskId) return null;
    return row.sortKey;
  };
  const sortKey = keyBetweenNeighbours(
    await neighbour(args.prevTaskId),
    await neighbour(args.nextTaskId),
  );
  const w = new TaskWriter(ctx);
  if (listId !== task.listId) {
    await writableList(ctx, userId, task.listId);
    await moveTaskToList(w, task, await writableList(ctx, userId, listId), sortKey);
  } else {
    // Manual order is overlay: a reorder never reaches a provider.
    await w.patch(task, { sortKey });
  }
  return null;
}

export const moveTask = mutation({
  args: moveTaskArgs.fields,
  returns: v.null(),
  handler: async (ctx, args) => moveTaskCore(ctx, await requireUserId(ctx), args),
});

const setTaskStatusArgs = v.object({ taskId: v.id("tasks"), completed: v.boolean() });

export async function setTaskStatusCore(
  ctx: MutationCtx,
  userId: string,
  args: Infer<typeof setTaskStatusArgs>,
): Promise<Id<"tasks"> | null> {
  const task = await ownedTask(ctx, userId, args.taskId);
  await writableList(ctx, userId, task.listId);
  const w = new TaskWriter(ctx);
  if (args.completed) return await completeTask(w, task, Date.now());
  await reopenTask(w, task);
  return null;
}

export const setTaskStatus = mutation({
  args: setTaskStatusArgs.fields,
  /** A recurring task's history record of this completion, if any. */
  returns: v.union(v.id("tasks"), v.null()),
  handler: async (ctx, args) => setTaskStatusCore(ctx, await requireUserId(ctx), args),
});

export async function trashTaskCore(
  ctx: MutationCtx,
  userId: string,
  args: { taskId: Id<"tasks"> },
): Promise<null> {
  const task = await ownedTask(ctx, userId, args.taskId);
  await writableList(ctx, userId, task.listId);
  await trashTaskRow(new TaskWriter(ctx), task, Date.now());
  return null;
}

export const trashTask = mutation({
  args: { taskId: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, args) => trashTaskCore(ctx, await requireUserId(ctx), args),
});

export async function restoreTaskCore(
  ctx: MutationCtx,
  userId: string,
  args: { taskId: Id<"tasks"> },
): Promise<null> {
  const task = await ownedTask(ctx, userId, args.taskId, { includeTrashed: true });
  await restoreTaskRow(new TaskWriter(ctx), task);
  return null;
}

export const restoreTask = mutation({
  args: { taskId: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, args) => restoreTaskCore(ctx, await requireUserId(ctx), args),
});

// --- Assistant (internal: userId supplied by the verified confirmer) -------------

export const createTaskForUser = internalMutation({
  args: { userId: v.string(), ...createTaskArgs.fields },
  returns: v.id("tasks"),
  handler: async (ctx, { userId, ...args }) => createTaskCore(ctx, userId, args),
});

export const updateTaskForUser = internalMutation({
  args: { userId: v.string(), ...updateTaskArgs.fields },
  returns: v.null(),
  handler: async (ctx, { userId, ...args }) => updateTaskCore(ctx, userId, args),
});

export const setTaskStatusForUser = internalMutation({
  args: { userId: v.string(), ...setTaskStatusArgs.fields },
  returns: v.union(v.id("tasks"), v.null()),
  handler: async (ctx, { userId, ...args }) => setTaskStatusCore(ctx, userId, args),
});

export const trashTaskForUser = internalMutation({
  args: { userId: v.string(), taskId: v.id("tasks") },
  returns: v.null(),
  handler: async (ctx, { userId, ...args }) => trashTaskCore(ctx, userId, args),
});
