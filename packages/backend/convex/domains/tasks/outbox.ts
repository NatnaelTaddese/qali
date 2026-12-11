/**
 * The provider outbox: pending writes to a connected to-do app.
 *
 * Rows are coalesced (one per task or list and connection), so a burst of
 * edits becomes one push, and the push reads the row's state at push time
 * rather than replaying edits. The push action is scheduled only when a
 * connection goes from idle to busy; while a push is pending or running it
 * picks up whatever arrives after it, and its last step re-schedules itself
 * if work remains. That keeps scheduling off the hot path of every edit.
 */

import type { Doc, Id } from "../../_generated/dataModel";
import { internal } from "../../_generated/api";
import type { MutationCtx } from "../../_generated/server";

type OutboxDoc = Doc<"taskOutbox">;

export interface OutboxChange {
  readonly userId: string;
  readonly connectionId: Id<"taskConnections">;
  readonly kind: "task" | "list";
  readonly taskId?: Id<"tasks">;
  readonly listId?: Id<"taskLists">;
  readonly op: "upsert" | "delete";
  readonly dirty: readonly string[];
  /** Deletes: where the provider copy lives. */
  readonly remoteId?: string;
  readonly remoteListId?: string;
}

async function existingRow(
  ctx: MutationCtx,
  change: OutboxChange,
): Promise<OutboxDoc | null> {
  const rows =
    change.kind === "task"
      ? await ctx.db
          .query("taskOutbox")
          .withIndex("by_taskId", (q) => q.eq("taskId", change.taskId))
          .take(10)
      : await ctx.db
          .query("taskOutbox")
          .withIndex("by_listId", (q) => q.eq("listId", change.listId))
          .take(10);
  return (
    rows.find((row) => row.kind === change.kind && row.connectionId === change.connectionId) ??
    null
  );
}

function union(a: readonly string[], b: readonly string[]): string[] {
  return [...new Set([...a, ...b])];
}

/**
 * Record a change for the push. `known` says whether the provider already has
 * a copy (the row carries a remote id); a delete of something never pushed
 * simply cancels the pending create.
 */
export async function enqueueOutbox(
  ctx: MutationCtx,
  change: OutboxChange,
  options: { known: boolean },
): Promise<void> {
  const now = Date.now();
  const existing = await existingRow(ctx, change);

  if (existing) {
    if (change.op === "delete" && existing.op === "upsert" && !options.known) {
      // Never reached the provider (or its create is still in flight; the
      // settle step deletes the copy it made when it finds the row gone).
      if (existing.status !== "inflight") {
        await ctx.db.delete(existing._id);
        return;
      }
    }
    const op = change.op;
    await ctx.db.patch(existing._id, {
      op,
      dirty: op === "delete" ? [] : existing.op === "delete" ? [...change.dirty] : union(existing.dirty, change.dirty),
      remoteId: change.remoteId ?? existing.remoteId,
      remoteListId: change.remoteListId ?? existing.remoteListId,
      generation: existing.generation + 1,
      // A failed row gets a fresh start from a new edit; an inflight one
      // stays claimed and is re-queued when its push settles.
      ...(existing.status === "inflight"
        ? {}
        : { status: "pending" as const, nextAttemptAt: now, attempts: 0, lastError: undefined }),
      updatedAt: now,
    });
    if (existing.status === "failed") await kickPush(ctx, change.connectionId, existing._id);
    return;
  }

  const id = await ctx.db.insert("taskOutbox", {
    userId: change.userId,
    connectionId: change.connectionId,
    kind: change.kind,
    taskId: change.taskId,
    listId: change.listId,
    op: change.op,
    dirty: [...change.dirty],
    remoteId: change.remoteId,
    remoteListId: change.remoteListId,
    generation: 0,
    status: "pending",
    attempts: 0,
    nextAttemptAt: now,
    createdAt: now,
    updatedAt: now,
  });
  await kickPush(ctx, change.connectionId, id);
}

/** Schedule a push unless one is already about to run for this connection:
 * a push in flight (it re-checks for new rows before it ends) or another row
 * due now (its push is already scheduled). A row waiting out a backoff does
 * not count, so a fresh edit never waits behind someone else's retry. */
async function kickPush(
  ctx: MutationCtx,
  connectionId: Id<"taskConnections">,
  self: Id<"taskOutbox">,
): Promise<void> {
  const now = Date.now();
  const inflight = await ctx.db
    .query("taskOutbox")
    .withIndex("by_connectionId_and_status_and_nextAttemptAt", (q) =>
      q.eq("connectionId", connectionId).eq("status", "inflight"),
    )
    .first();
  if (inflight && (inflight.leaseExpiresAt ?? 0) > now) return;
  const due = await ctx.db
    .query("taskOutbox")
    .withIndex("by_connectionId_and_status_and_nextAttemptAt", (q) =>
      q.eq("connectionId", connectionId).eq("status", "pending").lte("nextAttemptAt", now),
    )
    .take(2);
  if (due.some((row) => row._id !== self)) return;
  await ctx.scheduler.runAfter(0, internal.domains.tasks.syncActions.pushConnection, {
    connectionId,
  });
}

/** Drop a task's queued work (its connection is going away). */
export async function dropOutboxForTask(ctx: MutationCtx, taskId: Id<"tasks">): Promise<void> {
  const rows = await ctx.db
    .query("taskOutbox")
    .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
    .take(10);
  for (const row of rows) await ctx.db.delete(row._id);
}
