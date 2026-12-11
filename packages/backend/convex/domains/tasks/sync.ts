/**
 * Transactional side of task sync, at `internal.domains.tasks.sync.*`. The
 * actions in syncActions.ts do the network calls and nothing else; every
 * read-decide-write step lives here, in one mutation each.
 *
 * Pull: beginPull claims a lease (and decides full vs delta), each page is
 * applied by applyPullChunk under that lease, finishPull commits the cursor.
 * A full pass bumps the generation; sweepUnseen then trashes what the
 * provider no longer has.
 *
 * Push: claimOutbox leases a batch of outbox rows and returns ready-to-send
 * requests (already fitted to the plugin's capabilities); settleOutbox
 * records each result; finishPush re-schedules when work remains.
 */

import { v, type Infer } from "convex/values";

import { internal } from "../../_generated/api";
import type { Doc, Id } from "../../_generated/dataModel";
import { internalMutation, internalQuery, type MutationCtx } from "../../_generated/server";
import { taskWriteFromRow } from "../../integrations/tasks/mappers";
import { capabilitiesForProvider, getTaskProvider } from "../../integrations/tasks/registry";
import type { ProviderTaskWrite } from "../../integrations/tasks/types";
import {
  providerTaskListValidator,
  providerTaskValidator,
} from "../../integrations/tasks/validators";
import { trashTask } from "./operations";
import {
  applyRemoteLists,
  applyRemoteTask,
  assignChecklistIds,
} from "./remoteApply";
import { TaskWriter } from "./writer";

const LEASE_MS = 2 * 60_000;
const DEFAULT_PULL_INTERVAL_MS = 10 * 60_000;
/** How long a webhook waits before pulling, so a burst becomes one pull. */
export const WEBHOOK_PULL_DELAY_MS = 5_000;
/** Webhooks count as working for a connection this long after the last one;
 * past it, pulls go back to the plugin's normal interval. */
export const WEBHOOK_TRUST_MS = 7 * 24 * 60 * 60_000;
const PUSH_BATCH = 25;
const MAX_PUSH_ATTEMPTS = 8;
const AUTH_FAILURES_BEFORE_ERROR = 3;

function backoffMs(attempts: number, retryAfterMs?: number): number {
  return Math.max(retryAfterMs ?? 0, Math.min(30 * 60_000, 5_000 * 2 ** attempts));
}

async function syncState(ctx: MutationCtx, connectionId: Id<"taskConnections">) {
  return await ctx.db
    .query("taskConnectionSync")
    .withIndex("by_connectionId", (q) => q.eq("connectionId", connectionId))
    .unique();
}

const errorKind = v.union(
  v.literal("authentication"),
  v.literal("permission"),
  v.literal("validation"),
  v.literal("not-found"),
  v.literal("conflict"),
  v.literal("cursor-expired"),
  v.literal("rate-limited"),
  v.literal("transient"),
  v.literal("ambiguous"),
  v.literal("unknown"),
);
export type SyncErrorKind = Infer<typeof errorKind>;

async function markAuthFailure(
  ctx: MutationCtx,
  connection: Doc<"taskConnections">,
  message: string,
): Promise<void> {
  const state = await syncState(ctx, connection._id);
  const failures = (state?.authFailureCount ?? 0) + 1;
  if (state) await ctx.db.patch(state._id, { authFailureCount: failures, lastError: message });
  if (failures >= AUTH_FAILURES_BEFORE_ERROR && connection.status === "active") {
    await ctx.db.patch(connection._id, {
      status: "error",
      lastError: message,
      updatedAt: Date.now(),
    });
  }
}

// --- Scheduling -------------------------------------------------------------------

/** Cron: start a pull for every connection that is due. */
export const enqueueTaskSyncs = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const now = Date.now();
    const due = await ctx.db
      .query("taskConnectionSync")
      .withIndex("by_nextSyncDueAt", (q) => q.lte("nextSyncDueAt", now))
      .take(100);
    for (const state of due) {
      // Pushed back so a pull that dies without reporting is retried later
      // rather than on every tick.
      await ctx.db.patch(state._id, { nextSyncDueAt: now + DEFAULT_PULL_INTERVAL_MS });
      const connection = await ctx.db.get(state.connectionId);
      if (connection?.status !== "active") continue;
      if ((state.leaseExpiresAt ?? 0) > now) continue;
      await ctx.scheduler.runAfter(0, internal.domains.tasks.syncActions.pullConnection, {
        connectionId: state.connectionId,
      });
    }
    return null;
  },
});

/**
 * A provider's webhook says this account changed something: schedule one
 * pull for each of its active connections a few seconds out. Deliveries in
 * the meantime join that pull. Unknown accounts are ignored.
 */
export const noteRemoteChange = internalMutation({
  args: { provider: v.string(), providerAccountId: v.string() },
  returns: v.number(),
  handler: async (ctx, args) => {
    const now = Date.now();
    const connections = await ctx.db
      .query("taskConnections")
      .withIndex("by_provider_and_providerAccountId", (q) =>
        q.eq("provider", args.provider).eq("providerAccountId", args.providerAccountId),
      )
      .take(10);
    let scheduled = 0;
    for (const connection of connections) {
      if (connection.status !== "active") continue;
      const state = await syncState(ctx, connection._id);
      if (!state) continue;
      if (state.webhookPullAt !== undefined && state.webhookPullAt > now) {
        await ctx.db.patch(state._id, { webhookSeenAt: now });
        continue;
      }
      await ctx.db.patch(state._id, { webhookSeenAt: now, webhookPullAt: now + WEBHOOK_PULL_DELAY_MS });
      await ctx.scheduler.runAfter(
        WEBHOOK_PULL_DELAY_MS,
        internal.domains.tasks.syncActions.pullConnection,
        { connectionId: connection._id },
      );
      scheduled += 1;
    }
    return scheduled;
  },
});

export const getConnection = internalQuery({
  args: { connectionId: v.id("taskConnections") },
  handler: async (ctx, args): Promise<Doc<"taskConnections"> | null> =>
    await ctx.db.get(args.connectionId),
});

// --- Pull ---------------------------------------------------------------------------

export const beginPull = internalMutation({
  args: {
    connectionId: v.id("taskConnections"),
    attemptId: v.string(),
    forceFull: v.optional(v.boolean()),
  },
  returns: v.union(
    v.null(),
    v.object({ cursor: v.union(v.string(), v.null()), generation: v.number(), fullPass: v.boolean() }),
  ),
  handler: async (ctx, args) => {
    const connection = await ctx.db.get(args.connectionId);
    const state = await syncState(ctx, args.connectionId);
    if (!connection || connection.status !== "active" || !state) return null;
    const now = Date.now();
    if ((state.leaseExpiresAt ?? 0) > now && state.attemptId !== args.attemptId) return null;
    const fullPass = !state.cursor || args.forceFull === true;
    const generation = fullPass ? state.generation + 1 : state.generation;
    await ctx.db.patch(state._id, {
      attemptId: args.attemptId,
      leaseExpiresAt: now + LEASE_MS,
      fullPass,
      generation,
      ...(fullPass ? { cursor: undefined } : {}),
      // This pull covers whatever a webhook was waiting to fetch.
      webhookPullAt: undefined,
    });
    return { cursor: fullPass ? null : (state.cursor ?? null), generation, fullPass };
  },
});

/** Apply one chunk of a pulled page. Returns false when this attempt lost
 * its lease (another pull took over); the action then stops. */
export const applyPullChunk = internalMutation({
  args: {
    connectionId: v.id("taskConnections"),
    attemptId: v.string(),
    generation: v.number(),
    lists: v.optional(v.array(providerTaskListValidator)),
    listsAreDelta: v.optional(v.boolean()),
    tasks: v.array(providerTaskValidator),
  },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const state = await syncState(ctx, args.connectionId);
    const connection = await ctx.db.get(args.connectionId);
    if (!state || !connection || state.attemptId !== args.attemptId) return false;
    await ctx.db.patch(state._id, { leaseExpiresAt: Date.now() + LEASE_MS });

    if (args.lists) {
      await applyRemoteLists(ctx, connection.userId, connection._id, args.lists, {
        delta: args.listsAreDelta ?? false,
      });
    }
    const caps = capabilitiesForProvider(connection.provider);
    const w = new TaskWriter(ctx, "sync");
    // Parents before their native subtasks, so a child finds its parent.
    const ordered = [...args.tasks].sort(
      (a, b) => Number(a.parentId !== undefined) - Number(b.parentId !== undefined),
    );
    for (const task of ordered) {
      await applyRemoteTask(w, {
        userId: connection.userId,
        connectionId: connection._id,
        caps,
        task,
        generation: state.fullPass ? args.generation : undefined,
      });
    }
    return true;
  },
});

export const finishPull = internalMutation({
  args: {
    connectionId: v.id("taskConnections"),
    attemptId: v.string(),
    cursor: v.union(v.string(), v.null()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await syncState(ctx, args.connectionId);
    const connection = await ctx.db.get(args.connectionId);
    if (!state || !connection || state.attemptId !== args.attemptId) return null;
    const now = Date.now();
    const plugin = getTaskProvider(connection.provider);
    const webhooksWork =
      state.webhookSeenAt !== undefined && now - state.webhookSeenAt < WEBHOOK_TRUST_MS;
    const interval =
      (webhooksWork && plugin?.webhookBackupIntervalMinutes
        ? plugin.webhookBackupIntervalMinutes
        : (plugin?.pullIntervalMinutes ?? 0)) * 60_000 || DEFAULT_PULL_INTERVAL_MS;
    await ctx.db.patch(state._id, {
      cursor: args.cursor ?? undefined,
      attemptId: undefined,
      leaseExpiresAt: undefined,
      fullPass: undefined,
      lastSyncAt: now,
      nextSyncDueAt: now + interval,
      authFailureCount: undefined,
      lastError: undefined,
    });
    if (state.webhookPullAt !== undefined) {
      // A webhook arrived during this pull and its own pull found the lease
      // taken: pull once more so the change isn't left for the backup poll.
      await ctx.scheduler.runAfter(0, internal.domains.tasks.syncActions.pullConnection, {
        connectionId: args.connectionId,
      });
    }
    if (state.fullPass) {
      await ctx.scheduler.runAfter(0, internal.domains.tasks.sync.sweepUnseen, {
        connectionId: args.connectionId,
        generation: state.generation,
      });
    }
    return null;
  },
});

export const failPull = internalMutation({
  args: {
    connectionId: v.id("taskConnections"),
    attemptId: v.string(),
    kind: errorKind,
    message: v.string(),
    retryAfterMs: v.optional(v.number()),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await syncState(ctx, args.connectionId);
    const connection = await ctx.db.get(args.connectionId);
    if (!state || !connection || state.attemptId !== args.attemptId) return null;
    const now = Date.now();
    await ctx.db.patch(state._id, {
      attemptId: undefined,
      leaseExpiresAt: undefined,
      fullPass: undefined,
      lastError: args.message,
      nextSyncDueAt: now + backoffMs(2, args.retryAfterMs),
    });
    if (args.kind === "authentication") await markAuthFailure(ctx, connection, args.message);
    return null;
  },
});

/** After a full pass: trash every synced task of the connection the pass
 * didn't see (the provider deleted it while we weren't looking), unless a
 * local change to it is still waiting to be pushed. One list page per run. */
export const sweepUnseen = internalMutation({
  args: {
    connectionId: v.id("taskConnections"),
    generation: v.number(),
    listId: v.optional(v.id("taskLists")),
    cursor: v.optional(v.union(v.string(), v.null())),
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const state = await syncState(ctx, args.connectionId);
    // A newer full pass supersedes this sweep.
    if (!state || state.generation !== args.generation) return null;
    const lists = (
      await ctx.db
        .query("taskLists")
        .withIndex("by_connectionId_and_remoteId", (q) => q.eq("connectionId", args.connectionId))
        .take(400)
    )
      .filter((list) => list.deletedAt === undefined && list.remoteId !== undefined)
      .sort((a, b) => (a._id < b._id ? -1 : 1));
    const index = args.listId ? lists.findIndex((list) => list._id === args.listId) : 0;
    const list = lists[index];
    if (!list) return null;

    const page = await ctx.db
      .query("tasks")
      .withIndex("by_listId_and_remoteId", (q) => q.eq("listId", list._id).gt("remoteId", ""))
      .paginate({ cursor: args.cursor ?? null, numItems: 200 });
    const w = new TaskWriter(ctx, "sync");
    const now = Date.now();
    for (const row of page.page) {
      if (row.deletedAt !== undefined || row.remoteSeenGeneration === args.generation) continue;
      // Completed history is never swept: several providers (Todoist,
      // TickTick) leave completed tasks out of a full pass.
      if (row.status === "completed") continue;
      // Checklist items are trashed with their parent, not on their own.
      if (row.parentTaskId) {
        const parent = await ctx.db.get(row.parentTaskId);
        if (parent?.remoteSeenGeneration !== args.generation) continue;
      }
      const queued = await ctx.db
        .query("taskOutbox")
        .withIndex("by_taskId", (q) => q.eq("taskId", row._id))
        .first();
      if (queued) continue;
      const fresh = await ctx.db.get(row._id);
      if (fresh && fresh.deletedAt === undefined) {
        await trashTask(w, fresh, now);
        await ctx.db.patch(fresh._id, { remoteId: undefined, remoteVersion: undefined, remoteListId: undefined });
      }
    }
    const next = page.isDone
      ? { listId: lists[index + 1]?._id, cursor: null }
      : { listId: list._id, cursor: page.continueCursor };
    if (next.listId) {
      await ctx.scheduler.runAfter(0, internal.domains.tasks.sync.sweepUnseen, {
        connectionId: args.connectionId,
        generation: args.generation,
        ...next,
      });
    }
    return null;
  },
});

// --- Push ---------------------------------------------------------------------------

const dueValidator = v.object({ ms: v.number(), allDay: v.boolean() });
const writeValidator = v.object({
  title: v.optional(v.string()),
  notes: v.optional(v.union(v.string(), v.null())),
  completed: v.optional(v.boolean()),
  priority: v.optional(v.union(v.literal(0), v.literal(1), v.literal(2), v.literal(3))),
  tags: v.optional(v.array(v.string())),
  due: v.optional(v.union(dueValidator, v.null())),
  timeZone: v.optional(v.string()),
  recurrence: v.optional(v.union(v.array(v.string()), v.null())),
  recurrenceMode: v.optional(v.union(v.literal("fromDue"), v.literal("fromCompletion"))),
  reminders: v.optional(v.union(v.array(v.object({ minutes: v.number() })), v.null())),
  checklist: v.optional(
    v.array(v.object({ id: v.optional(v.string()), title: v.string(), completed: v.boolean() })),
  ),
});

/** A plugin write as a Convex value: readonly arrays copied, undefined
 * fields dropped. */
function writeArg(write: ProviderTaskWrite): Infer<typeof writeValidator> {
  return JSON.parse(JSON.stringify(write)) as Infer<typeof writeValidator>;
}

const pushRequestValidator = v.union(
  v.object({ kind: v.literal("createList"), name: v.string(), color: v.string() }),
  v.object({
    kind: v.literal("updateList"),
    listId: v.string(),
    name: v.optional(v.string()),
    color: v.optional(v.string()),
  }),
  v.object({ kind: v.literal("deleteList"), listId: v.string() }),
  v.object({
    kind: v.literal("createTask"),
    listId: v.string(),
    parentId: v.optional(v.string()),
    task: writeValidator,
  }),
  v.object({
    kind: v.literal("updateTask"),
    taskId: v.string(),
    listId: v.string(),
    moveToListId: v.optional(v.string()),
    patch: writeValidator,
  }),
  v.object({ kind: v.literal("deleteTask"), taskId: v.string(), listId: v.string() }),
);
export type PushRequest = Infer<typeof pushRequestValidator>;

const claimItemValidator = v.object({
  outboxId: v.id("taskOutbox"),
  generation: v.number(),
  idempotencyKey: v.string(),
  request: pushRequestValidator,
});
export type ClaimItem = Infer<typeof claimItemValidator>;

/** Put a row back in the queue after `delayMs` without counting an attempt
 * against it beyond `attempts`. */
async function deferRow(
  ctx: MutationCtx,
  row: Doc<"taskOutbox">,
  delayMs: number,
  patch: Partial<Doc<"taskOutbox">> = {},
): Promise<void> {
  const attempts = row.attempts + 1;
  await ctx.db.patch(row._id, {
    status: attempts > MAX_PUSH_ATTEMPTS * 3 ? "failed" : "pending",
    attempts,
    nextAttemptAt: Date.now() + delayMs,
    leaseExpiresAt: undefined,
    updatedAt: Date.now(),
    ...patch,
  });
}

/** Build the provider request for a row, or decide there is nothing to send
 * (row deleted) or that it must wait (a dependency isn't on the provider
 * yet). */
async function requestFor(
  ctx: MutationCtx,
  row: Doc<"taskOutbox">,
  provider: string,
): Promise<{ request: PushRequest } | "drop" | "wait"> {
  const caps = capabilitiesForProvider(provider);
  if (row.kind === "list") {
    const list = row.listId ? await ctx.db.get(row.listId) : null;
    if (row.op === "delete") {
      const remoteId = row.remoteId ?? list?.remoteId;
      return remoteId ? { request: { kind: "deleteList", listId: remoteId } } : "drop";
    }
    if (!list || list.deletedAt !== undefined) return "drop";
    if (!list.remoteId) return { request: { kind: "createList", name: list.name, color: list.color } };
    return {
      request: {
        kind: "updateList",
        listId: list.remoteId,
        name: row.dirty.includes("name") ? list.name : undefined,
        color: row.dirty.includes("color") ? list.color : undefined,
      },
    };
  }

  const task = row.taskId ? await ctx.db.get(row.taskId) : null;
  if (row.op === "delete") {
    const remoteId = row.remoteId ?? task?.remoteId;
    const listId = row.remoteListId ?? task?.remoteListId;
    return remoteId && listId ? { request: { kind: "deleteTask", taskId: remoteId, listId } } : "drop";
  }
  if (!task || task.deletedAt !== undefined) return "drop";
  const list = await ctx.db.get(task.listId);
  if (!list?.connectionId || list.connectionId !== row.connectionId) return "drop";
  if (!list.remoteId) return "wait";
  const subtasks =
    caps.subtasks === "checklist"
      ? await ctx.db
          .query("tasks")
          .withIndex("by_parentTaskId_and_deletedAt_and_sortKey", (q) =>
            q.eq("parentTaskId", task._id).eq("deletedAt", undefined),
          )
          .take(200)
      : [];
  if (!task.remoteId) {
    let parentId: string | undefined;
    if (task.parentTaskId) {
      if (caps.subtasks !== "native") return "drop";
      parentId = (await ctx.db.get(task.parentTaskId))?.remoteId;
      if (!parentId) return "wait";
    }
    return {
      request: {
        kind: "createTask",
        listId: list.remoteId,
        parentId,
        task: writeArg(taskWriteFromRow(task, "all", caps, subtasks)),
      },
    };
  }
  const fromList = task.remoteListId ?? list.remoteId;
  return {
    request: {
      kind: "updateTask",
      taskId: task.remoteId,
      listId: fromList,
      // Native subtasks travel with their parent's move (a provider moves a
      // task's children with it); moving one on its own would detach it.
      moveToListId: fromList !== list.remoteId && !task.parentTaskId ? list.remoteId : undefined,
      patch: writeArg(taskWriteFromRow(task, row.dirty, caps, subtasks)),
    },
  };
}

export const claimOutbox = internalMutation({
  args: { connectionId: v.id("taskConnections") },
  returns: v.object({ active: v.boolean(), items: v.array(claimItemValidator) }),
  handler: async (ctx, args) => {
    const connection = await ctx.db.get(args.connectionId);
    if (!connection || connection.status !== "active") return { active: false, items: [] };
    const now = Date.now();
    const pending = await ctx.db
      .query("taskOutbox")
      .withIndex("by_connectionId_and_status_and_nextAttemptAt", (q) =>
        q.eq("connectionId", args.connectionId).eq("status", "pending").lte("nextAttemptAt", now),
      )
      .take(PUSH_BATCH);
    // Rows whose push died mid-flight (the lease ran out) are retried.
    const stranded = (
      await ctx.db
        .query("taskOutbox")
        .withIndex("by_connectionId_and_status_and_nextAttemptAt", (q) =>
          q.eq("connectionId", args.connectionId).eq("status", "inflight"),
        )
        .take(PUSH_BATCH)
    ).filter((row) => (row.leaseExpiresAt ?? 0) <= now);

    // Lists before tasks, so a task's list exists on the provider first.
    const rows = [...pending, ...stranded]
      .slice(0, PUSH_BATCH)
      .sort((a, b) => Number(a.kind === "task") - Number(b.kind === "task"));
    const items: ClaimItem[] = [];
    for (const row of rows) {
      const decision = await requestFor(ctx, row, connection.provider);
      if (decision === "drop") {
        await ctx.db.delete(row._id);
        if (row.kind === "list" && row.op === "delete" && row.listId) {
          // The list never reached the provider; finish removing it here.
          await ctx.scheduler.runAfter(0, internal.domains.tasks.mutations.drainDeletedList, {
            listId: row.listId,
            mode: "delete",
          });
        }
        continue;
      }
      if (decision === "wait") {
        await deferRow(ctx, row, 3_000);
        continue;
      }
      await ctx.db.patch(row._id, { status: "inflight", leaseExpiresAt: now + LEASE_MS });
      items.push({
        outboxId: row._id,
        generation: row.generation,
        // One logical create keeps one key across retries; any other write
        // is keyed by the change it carries, so a provider that skips a
        // repeated key (Todoist) still applies the next edit.
        idempotencyKey:
          decision.request.kind === "createTask" || decision.request.kind === "createList"
            ? `${row._id}:create`
            : `${row._id}:${row.generation}`,
        request: decision.request,
      });
    }
    return { active: true, items };
  },
});

const outcomeValidator = v.union(
  v.object({
    ok: v.literal(true),
    task: v.optional(providerTaskValidator),
    list: v.optional(providerTaskListValidator),
  }),
  v.object({
    ok: v.literal(false),
    kind: errorKind,
    message: v.string(),
    retryAfterMs: v.optional(v.number()),
  }),
);

export const settleOutbox = internalMutation({
  args: {
    outboxId: v.id("taskOutbox"),
    generation: v.number(),
    request: pushRequestValidator,
    outcome: outcomeValidator,
  },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db.get(args.outboxId);
    if (!row) return null;
    const connection = await ctx.db.get(row.connectionId);
    if (!connection) {
      await ctx.db.delete(row._id);
      return null;
    }
    const { request, outcome } = args;
    const stale = row.generation !== args.generation;
    const now = Date.now();

    if (!outcome.ok) {
      const missing = outcome.kind === "not-found";
      if (missing && (request.kind === "deleteTask" || request.kind === "deleteList")) {
        // Already gone on the provider: that is what we wanted.
      } else if (missing && request.kind === "updateTask" && row.taskId) {
        // The provider lost the task: create it again from the local row.
        const task = await ctx.db.get(row.taskId);
        if (task) await ctx.db.patch(task._id, { remoteId: undefined, remoteVersion: undefined, remoteListId: undefined });
        await ctx.db.patch(row._id, { status: "pending", nextAttemptAt: now, leaseExpiresAt: undefined, updatedAt: now });
        return null;
      } else if (outcome.kind === "authentication") {
        await markAuthFailure(ctx, connection, outcome.message);
        await ctx.db.patch(row._id, {
          status: "pending",
          nextAttemptAt: now + backoffMs(row.attempts),
          leaseExpiresAt: undefined,
          lastError: outcome.message,
        });
        return null;
      } else if (
        outcome.kind === "transient" ||
        outcome.kind === "rate-limited" ||
        outcome.kind === "ambiguous" ||
        outcome.kind === "unknown"
      ) {
        await deferRow(ctx, row, backoffMs(row.attempts, outcome.retryAfterMs), {
          status: row.attempts + 1 >= MAX_PUSH_ATTEMPTS ? "failed" : "pending",
          lastError: outcome.message,
        });
        return null;
      } else {
        // validation / permission / conflict: retrying won't help.
        await ctx.db.patch(row._id, {
          status: "failed",
          leaseExpiresAt: undefined,
          lastError: outcome.message,
          updatedAt: now,
        });
        return null;
      }
    }

    // Success (or an equivalent "already gone").
    const w = new TaskWriter(ctx, "sync");
    switch (request.kind) {
      case "createList":
      case "updateList": {
        if (outcome.ok && outcome.list && row.listId) {
          const list = await ctx.db.get(row.listId);
          if (list) await ctx.db.patch(list._id, { remoteId: outcome.list.id, writable: outcome.list.writable });
        }
        break;
      }
      case "deleteList": {
        await ctx.db.delete(row._id);
        if (row.listId) {
          const list = await ctx.db.get(row.listId);
          if (list?.deletedAt !== undefined) {
            await ctx.scheduler.runAfter(0, internal.domains.tasks.mutations.drainDeletedList, {
              listId: list!._id,
              mode: "delete",
            });
          }
        }
        return null;
      }
      case "deleteTask": {
        const task = row.taskId ? await ctx.db.get(row.taskId) : null;
        if (task && task.remoteId === request.taskId) {
          await ctx.db.patch(task._id, { remoteId: undefined, remoteVersion: undefined, remoteListId: undefined });
        }
        break;
      }
      case "createTask":
      case "updateTask": {
        const task = row.taskId ? await ctx.db.get(row.taskId) : null;
        const remote = outcome.ok ? outcome.task : undefined;
        if (!remote) break;
        if (!task || task.deletedAt !== undefined) {
          // Removed locally while the create was in flight: delete the copy.
          await ctx.db.patch(row._id, {
            op: "delete",
            dirty: [],
            remoteId: remote.id,
            remoteListId: remote.listId,
            status: "pending",
            nextAttemptAt: now,
            leaseExpiresAt: undefined,
            generation: row.generation + 1,
          });
          return null;
        }
        const caps = capabilitiesForProvider(connection.provider);
        if (stale) {
          // Newer local edits are queued: take only the identity now.
          await ctx.db.patch(task._id, {
            remoteId: remote.id,
            remoteListId: remote.listId,
            remoteVersion: remote.version,
          });
        } else {
          // New checklist items first get the ids the provider assigned, so
          // applying its echo matches them instead of adding duplicates.
          if (caps.subtasks === "checklist" && remote.checklist) {
            await assignChecklistIds(w, task, remote.checklist);
          }
          // The provider's copy is authoritative for what it computed (a
          // recurring task's next due date, normalized fields).
          await applyRemoteTask(w, {
            userId: task.userId,
            connectionId: connection._id,
            caps,
            task: remote,
            row: task,
            authoritative: true,
          });
        }
        break;
      }
    }

    if (stale) {
      await ctx.db.patch(row._id, {
        status: "pending",
        nextAttemptAt: now,
        leaseExpiresAt: undefined,
        attempts: 0,
        updatedAt: now,
      });
    } else {
      await ctx.db.delete(row._id);
    }
    return null;
  },
});

/** End of a push run: schedule the next one for whatever is left. */
export const finishPush = internalMutation({
  args: { connectionId: v.id("taskConnections") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const connection = await ctx.db.get(args.connectionId);
    if (connection?.status !== "active") return null;
    const next = await ctx.db
      .query("taskOutbox")
      .withIndex("by_connectionId_and_status_and_nextAttemptAt", (q) =>
        q.eq("connectionId", args.connectionId).eq("status", "pending"),
      )
      .first();
    if (next) {
      await ctx.scheduler.runAt(
        Math.max(Date.now(), next.nextAttemptAt),
        internal.domains.tasks.syncActions.pushConnection,
        { connectionId: args.connectionId },
      );
    }
    return null;
  },
});
