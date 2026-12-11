/**
 * Applying provider data to local rows: shared by the pull (every page) and
 * the push (a provider's response to a write). All writes go through a
 * `TaskWriter` with origin "sync", so nothing here is pushed back.
 *
 * Conflict rule: a field the user changed locally and that is still waiting
 * in the outbox keeps the local value; every other field takes the
 * provider's. The pending push then sends the local value up.
 */

import { isTaskListColor, keyBetween, type TaskCapabilities } from "@qali/domain/tasks";

import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { rowFieldsFromProviderTask } from "../../integrations/tasks/mappers";
import type {
  ProviderTaskArg,
  ProviderTaskListArg,
} from "../../integrations/tasks/validators";
import { COMPLETE_OCCURRENCE, moveTaskToList, trashTask } from "./operations";
import type { TaskDoc, TaskListDoc, TaskRow } from "./model";
import type { TaskWriter } from "./writer";

/** The local fields each outbox dirty marker protects. */
const PROTECTS: Record<string, readonly (keyof TaskRow)[]> = {
  title: ["title"],
  notes: ["notes"],
  status: ["status", "completedAt"],
  completedAt: ["completedAt"],
  priority: ["priority"],
  tags: ["tags"],
  dueMs: ["dueMs", "dueAllDay"],
  dueAllDay: ["dueMs", "dueAllDay"],
  timeZone: ["timeZone"],
  recurrence: ["recurrence", "recurrenceMode"],
  recurrenceMode: ["recurrenceMode"],
  reminders: ["reminders"],
  listId: ["listId"],
  parentTaskId: ["parentTaskId"],
  // A recurring completion advanced the row locally; until the provider has
  // seen it, its copy is one occurrence behind.
  [COMPLETE_OCCURRENCE]: ["status", "completedAt", "dueMs", "dueAllDay", "recurrence"],
};

export async function pendingDirty(
  ctx: MutationCtx,
  taskId: Id<"tasks">,
  connectionId: Id<"taskConnections">,
): Promise<Set<string> | null> {
  const rows = await ctx.db
    .query("taskOutbox")
    .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
    .take(10);
  const row = rows.find((r) => r.connectionId === connectionId);
  if (!row) return null;
  return new Set(row.op === "delete" ? ["*"] : row.dirty);
}

function withoutProtected(
  fields: Partial<TaskRow>,
  dirty: Set<string> | null,
): Partial<TaskRow> {
  if (!dirty) return fields;
  const out: Partial<TaskRow> = { ...fields };
  for (const marker of dirty) {
    for (const key of PROTECTS[marker] ?? []) delete out[key];
  }
  return out;
}

/** Make a merged row satisfy the invariants instead of failing the page. */
function sanitize(before: TaskRow | null, patch: Partial<TaskRow>): Partial<TaskRow> {
  const merged = { ...(before ?? {}), ...patch } as TaskRow;
  if ((merged.dueMs === undefined) !== (merged.dueAllDay === undefined)) {
    patch.dueAllDay = merged.dueMs === undefined ? undefined : false;
  }
  if (merged.recurrence && (merged.dueMs === undefined || merged.parentTaskId)) {
    patch.recurrence = undefined;
    patch.recurrenceMode = undefined;
  }
  return patch;
}

/** The connection's live list for a provider list id. */
export async function listForRemote(
  ctx: MutationCtx,
  connectionId: Id<"taskConnections">,
  remoteListId: string,
): Promise<TaskListDoc | null> {
  const list = await ctx.db
    .query("taskLists")
    .withIndex("by_connectionId_and_remoteId", (q) =>
      q.eq("connectionId", connectionId).eq("remoteId", remoteListId),
    )
    .first();
  return list && list.deletedAt === undefined ? list : null;
}

/** The local row of a provider task on this connection, trashed or not. */
export async function rowForRemote(
  w: TaskWriter,
  userId: string,
  connectionId: Id<"taskConnections">,
  remoteId: string,
): Promise<TaskDoc | null> {
  const rows = await w.ctx.db
    .query("tasks")
    .withIndex("by_userId_and_remoteId", (q) => q.eq("userId", userId).eq("remoteId", remoteId))
    .take(5);
  for (const row of rows) {
    if ((await w.listInfo(row.listId)).list?.connectionId === connectionId) return row;
  }
  return null;
}

/** Reconcile the connection's lists against the provider's complete set. */
export async function applyRemoteLists(
  ctx: MutationCtx,
  userId: string,
  connectionId: Id<"taskConnections">,
  lists: readonly ProviderTaskListArg[],
  options: { readonly delta: boolean } = { delta: false },
): Promise<void> {
  const existing = await ctx.db
    .query("taskLists")
    .withIndex("by_connectionId_and_remoteId", (q) => q.eq("connectionId", connectionId))
    .take(400);
  const byRemote = new Map(existing.filter((l) => l.remoteId).map((l) => [l.remoteId!, l]));
  const seen = new Set<string>();
  const now = Date.now();
  const ordered = await ctx.db
    .query("taskLists")
    .withIndex("by_userId_and_sortKey", (q) => q.eq("userId", userId))
    .order("desc")
    .first();
  let lastKey = ordered?.sortKey ?? null;

  const removeList = async (local: TaskListDoc) => {
    await ctx.db.patch(local._id, { deletedAt: now, updatedAt: now });
    await ctx.scheduler.runAfter(0, internal.domains.tasks.mutations.drainDeletedList, {
      listId: local._id,
      mode: "delete",
    });
  };

  for (const remote of lists) {
    seen.add(remote.id);
    const local = byRemote.get(remote.id);
    if (remote.deleted) {
      if (local && local.deletedAt === undefined) await removeList(local);
      continue;
    }
    if (local) {
      if (local.deletedAt !== undefined) continue;
      const pending = await ctx.db
        .query("taskOutbox")
        .withIndex("by_listId", (q) => q.eq("listId", local._id))
        .first();
      const patch: Partial<TaskListDoc> = {};
      if (local.writable !== remote.writable) patch.writable = remote.writable;
      if (!pending?.dirty.includes("name") && local.name !== remote.name) patch.name = remote.name;
      if (Object.keys(patch).length > 0) await ctx.db.patch(local._id, { ...patch, updatedAt: now });
      continue;
    }
    lastKey = keyBetween(lastKey, null);
    await ctx.db.insert("taskLists", {
      userId,
      connectionId,
      remoteId: remote.id,
      name: remote.name.replace(/\s+/g, " ").trim().slice(0, 80) || "Untitled",
      color: remote.color && isTaskListColor(remote.color) ? remote.color : "neutral",
      sortKey: lastKey,
      isInbox: false,
      writable: remote.writable,
      createdAt: now,
      updatedAt: now,
    });
  }

  // A delta names only what changed; absence means nothing.
  if (options.delta) return;
  for (const local of existing) {
    // A list Qali created that the provider hasn't confirmed yet has no
    // remote id; it is not "missing" from the provider's set.
    if (!local.remoteId || local.deletedAt !== undefined || seen.has(local.remoteId)) continue;
    await removeList(local);
  }
}

/**
 * Upsert one provider task. Returns the local row (null when it was skipped:
 * an unknown list, or a tombstone for something Qali never had).
 */
export async function applyRemoteTask(
  w: TaskWriter,
  args: {
    readonly userId: string;
    readonly connectionId: Id<"taskConnections">;
    readonly caps: TaskCapabilities;
    readonly task: ProviderTaskArg;
    readonly generation?: number;
    /** A push settling: the local row this provider task belongs to. */
    readonly row?: TaskDoc;
    /** Ignore the outbox (a push whose generation is current applies the
     * provider's echo wholesale). */
    readonly authoritative?: boolean;
  },
): Promise<TaskDoc | null> {
  const { ctx } = w;
  const { task, connectionId, caps } = args;
  const existing = args.row ?? (await rowForRemote(w, args.userId, connectionId, task.id));

  if (task.deleted) {
    if (existing && existing.deletedAt === undefined) {
      await trashTask(w, existing, Date.now());
      await ctx.db.patch(existing._id, { remoteId: undefined, remoteVersion: undefined, remoteListId: undefined });
    }
    return null;
  }
  // Trashed locally with its delete still queued: the local delete wins.
  if (existing && existing.deletedAt !== undefined) return existing;

  const list = await listForRemote(ctx, connectionId, task.listId);
  if (!list) return existing;

  const dirty = args.authoritative || !existing ? null : await pendingDirty(ctx, existing._id, connectionId);
  if (dirty?.has("*")) return existing;
  const fields = withoutProtected(rowFieldsFromProviderTask(task, caps), dirty);

  // Native subtasks: the parent is another provider task on this connection.
  let parentTaskId: Id<"tasks"> | undefined;
  if (task.parentId && caps.subtasks === "native") {
    const parent = await rowForRemote(w, args.userId, connectionId, task.parentId);
    if (parent && !parent.parentTaskId && parent.deletedAt === undefined) parentTaskId = parent._id;
  }

  const identity = {
    remoteId: task.id,
    remoteListId: task.listId,
    remoteVersion: task.version,
    ...(args.generation !== undefined ? { remoteSeenGeneration: args.generation } : {}),
  };

  let row: TaskDoc;
  if (!existing) {
    const now = Date.now();
    const last = await ctx.db
      .query("tasks")
      .withIndex("by_listId_deletedAt_parentTaskId_status_sortKey", (q) =>
        q.eq("listId", list._id).eq("deletedAt", undefined).eq("parentTaskId", parentTaskId).eq("status", "open"),
      )
      .order("desc")
      .first();
    const base: TaskRow = {
      userId: args.userId,
      listId: list._id,
      parentTaskId,
      title: fields.title ?? "(No title)",
      status: fields.status ?? "open",
      priority: 0,
      tags: [],
      sortKey: keyBetween(last?.sortKey ?? null, null),
      createdAt: now,
      updatedAt: now,
      ...identity,
    };
    const full = { ...base, ...fields };
    row = await w.insert({ ...full, ...sanitize(null, full) });
  } else {
    if (existing.listId !== list._id && !dirty?.has("listId") && !existing.parentTaskId) {
      await moveTaskToList(w, existing, list);
    }
    const current = (await ctx.db.get(existing._id))!;
    const patch: Partial<TaskRow> = { ...fields, ...identity };
    if (!dirty?.has("parentTaskId") && caps.subtasks === "native" && current.parentTaskId !== parentTaskId) {
      patch.parentTaskId = parentTaskId;
    }
    const changed = (Object.keys(patch) as (keyof TaskRow)[]).filter(
      (key) => JSON.stringify(current[key]) !== JSON.stringify(patch[key]),
    );
    row = changed.length === 0 ? current : await w.patch(current, sanitize(current, patch));
  }

  if (caps.subtasks === "checklist" && task.checklist && !row.parentTaskId) {
    await applyChecklist(w, row, task.checklist, args.generation, dirty);
  }
  return row;
}

async function applyChecklist(
  w: TaskWriter,
  parent: TaskDoc,
  items: readonly { id: string; title: string; completed: boolean }[],
  generation: number | undefined,
  dirty: Set<string> | null,
): Promise<void> {
  if (dirty?.has("checklist")) return;
  const { ctx } = w;
  const subs = await ctx.db
    .query("tasks")
    .withIndex("by_parentTaskId_and_deletedAt_and_sortKey", (q) =>
      q.eq("parentTaskId", parent._id).eq("deletedAt", undefined),
    )
    .take(200);
  const byRemote = new Map(subs.filter((s) => s.remoteId).map((s) => [s.remoteId!, s]));
  const seen = new Set<string>();
  let lastKey: string | null = null;
  const now = Date.now();
  for (const item of items) {
    seen.add(item.id);
    const title = item.title.replace(/\s+/g, " ").trim().slice(0, 500) || "(No title)";
    const status = item.completed ? ("completed" as const) : ("open" as const);
    const sub = byRemote.get(item.id);
    if (sub) {
      lastKey = sub.sortKey;
      if (sub.title !== title || sub.status !== status || (generation !== undefined && sub.remoteSeenGeneration !== generation)) {
        await w.patch(sub, {
          title,
          status,
          completedAt: item.completed ? (sub.completedAt ?? now) : undefined,
          ...(generation !== undefined ? { remoteSeenGeneration: generation } : {}),
        });
      }
      continue;
    }
    lastKey = keyBetween(lastKey ?? subs[subs.length - 1]?.sortKey ?? null, null);
    await w.insert({
      userId: parent.userId,
      listId: parent.listId,
      parentTaskId: parent._id,
      title,
      status,
      completedAt: item.completed ? now : undefined,
      priority: 0,
      tags: [],
      sortKey: lastKey,
      remoteId: item.id,
      remoteSeenGeneration: generation,
      createdAt: now,
      updatedAt: now,
    });
  }
  for (const sub of subs) {
    if (sub.remoteId && !seen.has(sub.remoteId)) await w.remove(sub);
  }
}

/** After Qali created a checklist on the provider, give the new local items
 * the ids the provider assigned (matched in order among the unassigned). */
export async function assignChecklistIds(
  w: TaskWriter,
  parent: TaskDoc,
  items: readonly { id: string; title: string }[],
): Promise<void> {
  const subs = await w.ctx.db
    .query("tasks")
    .withIndex("by_parentTaskId_and_deletedAt_and_sortKey", (q) =>
      q.eq("parentTaskId", parent._id).eq("deletedAt", undefined),
    )
    .take(200);
  const known = new Set(subs.map((s) => s.remoteId).filter(Boolean));
  const fresh = items.filter((item) => !known.has(item.id));
  const unassigned = subs.filter((s) => !s.remoteId);
  for (let i = 0; i < Math.min(fresh.length, unassigned.length); i += 1) {
    await w.ctx.db.patch(unassigned[i]!._id, { remoteId: fresh[i]!.id });
  }
}
