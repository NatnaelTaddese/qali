/** Retention for the tasks domain, at `internal.domains.tasks.maintenance.*`.
 * Both jobs walk a retention index in batches and re-schedule themselves
 * while there is more. */

import { COMPLETED_TASK_RETENTION_MS, TASK_TRASH_RETENTION_MS } from "@qali/domain/tasks";
import { v } from "convex/values";

import { internal } from "../../_generated/api";
import { internalMutation } from "../../_generated/server";
import { destroyTask } from "./operations";
import { TaskWriter } from "./writer";

const BATCH = 100;

/** Empty the trash of anything older than the retention window. */
export const purgeTrashedTasks = internalMutation({
  args: {},
  returns: v.null(),
  handler: async (ctx) => {
    const cutoff = Date.now() - TASK_TRASH_RETENTION_MS;
    const rows = await ctx.db
      .query("tasks")
      .withIndex("by_deletedAt", (q) => q.gt("deletedAt", 0).lt("deletedAt", cutoff))
      .take(BATCH);
    const w = new TaskWriter(ctx, "system");
    for (const row of rows) {
      // A parent takes its subtasks with it; one may already be gone.
      const fresh = await ctx.db.get(row._id);
      if (fresh) await destroyTask(w, fresh);
    }
    if (rows.length === BATCH) {
      await ctx.scheduler.runAfter(0, internal.domains.tasks.maintenance.purgeTrashedTasks, {});
    }
    return null;
  },
});

/** Drop completed tasks of Qali's own lists past the history window.
 * Synced tasks are left to their provider, which keeps its own history. */
export const pruneCompletedTasks = internalMutation({
  args: { cursor: v.optional(v.union(v.string(), v.null())) },
  returns: v.null(),
  handler: async (ctx, args) => {
    const cutoff = Date.now() - COMPLETED_TASK_RETENTION_MS;
    // Paginated, not re-taken: skipped rows stay in the range.
    const page = await ctx.db
      .query("tasks")
      .withIndex("by_status_and_completedAt", (q) =>
        q.eq("status", "completed").gt("completedAt", 0).lt("completedAt", cutoff),
      )
      .paginate({ cursor: args.cursor ?? null, numItems: BATCH });
    const rows = page.page;
    const w = new TaskWriter(ctx, "system");
    for (const row of rows) {
      const fresh = await ctx.db.get(row._id);
      if (!fresh || fresh.remoteId !== undefined) continue;
      // A completed parent with open subtasks is still in use.
      if (fresh.parentTaskId) {
        const parent = await ctx.db.get(fresh.parentTaskId);
        if (parent && parent.status === "open") continue;
      }
      await destroyTask(w, fresh);
    }
    if (!page.isDone) {
      await ctx.scheduler.runAfter(0, internal.domains.tasks.maintenance.pruneCompletedTasks, {
        cursor: page.continueCursor,
      });
    }
    return null;
  },
});
