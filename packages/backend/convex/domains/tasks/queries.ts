/** Read side of the tasks domain, at `api.domains.tasks.queries.*`.
 *
 * Queries never read the wall clock (a cached result would go stale as the
 * day turns): callers pass the window they are looking at. Every read is an
 * index range with a cap, and trashed rows sit in their own range so they
 * never use up a cap. A list being deleted is filtered by id, from the one
 * bounded read of the user's lists.
 */

import type { TaskCapabilities } from "@qali/domain/tasks";
import { v } from "convex/values";

import type { Doc, Id } from "../../_generated/dataModel";
import { internalQuery, query, type QueryCtx } from "../../_generated/server";
import { authComponent } from "../../auth";
import { capabilitiesForProvider } from "../../integrations/tasks/registry";
import { liveLists, linkedEventKey, subtasksOf } from "./model";
import { taskFields, taskListFields } from "./tables";

const DAY_MS = 86_400_000;
const OPEN_LIMIT = 500;
const OVERDUE_LIMIT = 200;
const WINDOW_LIMIT = 500;
const COMPLETED_LIMIT = 100;
const TAG_LIMIT = 300;
const SEARCH_LIMIT = 20;
/** Calendar and plan windows: the widest a client asks for (month view). */
const MAX_WINDOW_MS = 62 * DAY_MS;

const taskDoc = v.object({ _id: v.id("tasks"), _creationTime: v.number(), ...taskFields });

const capabilitiesValidator = v.object({
  dueTime: v.boolean(),
  priority: v.boolean(),
  tags: v.boolean(),
  subtasks: v.union(v.literal("native"), v.literal("checklist"), v.literal("none")),
  recurrence: v.boolean(),
  maxReminders: v.number(),
  richNotes: v.boolean(),
  manageLists: v.boolean(),
});

const listView = v.object({
  _id: v.id("taskLists"),
  _creationTime: v.number(),
  ...taskListFields,
  /** The plugin id for a synced list; absent for Qali's own. */
  provider: v.optional(v.string()),
  capabilities: capabilitiesValidator,
});

async function currentUserId(ctx: QueryCtx): Promise<string | null> {
  const user = await authComponent.safeGetAuthUser(ctx);
  return user?._id ?? null;
}

type TaskDoc = Doc<"tasks">;

/** Drop duplicates (a row can match two ranges) and rows of a list that is
 * being deleted. */
function visible(rows: TaskDoc[], lists: Set<Id<"taskLists">>): TaskDoc[] {
  const seen = new Set<Id<"tasks">>();
  return rows.filter((row) => {
    if (seen.has(row._id) || !lists.has(row.listId)) return false;
    seen.add(row._id);
    return true;
  });
}

async function liveListIds(ctx: QueryCtx, userId: string): Promise<Set<Id<"taskLists">>> {
  return new Set((await liveLists(ctx, userId)).map((list) => list._id));
}

// --- Lists ---------------------------------------------------------------------

export async function listListsForUser(ctx: QueryCtx, userId: string) {
  const lists = await liveLists(ctx, userId);
  const providers = new Map<Id<"taskConnections">, string>();
  const out = [];
  for (const list of lists) {
    let provider: string | undefined;
    if (list.connectionId) {
      provider = providers.get(list.connectionId);
      if (provider === undefined) {
        provider = (await ctx.db.get(list.connectionId))?.provider ?? "";
        providers.set(list.connectionId, provider);
      }
    }
    const caps: TaskCapabilities = capabilitiesForProvider(provider);
    out.push({ ...list, provider, capabilities: caps });
  }
  return out;
}

/** The user's lists in menu order, each with what it can hold. The Inbox may
 * not exist yet: it is created on the first write. */
export const listLists = query({
  args: {},
  returns: v.array(listView),
  handler: async (ctx) => {
    const userId = await currentUserId(ctx);
    return userId ? await listListsForUser(ctx, userId) : [];
  },
});

// --- Task scopes -----------------------------------------------------------------

export const scopeValidator = v.union(
  // A list's open top-level tasks plus its recently completed ones. `inbox`
  // is accepted before the Inbox row exists.
  v.object({ kind: v.literal("list"), listId: v.union(v.id("taskLists"), v.literal("inbox")) }),
  // Today / Upcoming: open tasks due in [fromMs, toMs), the most recent
  // overdue ones, blocks in the window, and what was completed in it.
  v.object({ kind: v.literal("plan"), fromMs: v.number(), toMs: v.number() }),
  v.object({ kind: v.literal("tag"), tag: v.string() }),
  v.object({ kind: v.literal("completed") }),
  v.object({ kind: v.literal("trash") }),
);

export type TaskScope =
  | { kind: "list"; listId: Id<"taskLists"> | "inbox" }
  | { kind: "plan"; fromMs: number; toMs: number }
  | { kind: "tag"; tag: string }
  | { kind: "completed" }
  | { kind: "trash" };

export async function listTasksForUser(
  ctx: QueryCtx,
  userId: string,
  scope: TaskScope,
): Promise<TaskDoc[]> {
  const lists = await liveLists(ctx, userId);
  const live = new Set(lists.map((list) => list._id));

  switch (scope.kind) {
    case "list": {
      const listId =
        scope.listId === "inbox" ? lists.find((list) => list.isInbox)?._id : scope.listId;
      if (!listId || !live.has(listId)) return [];
      const open = await ctx.db
        .query("tasks")
        .withIndex("by_listId_deletedAt_parentTaskId_status_sortKey", (q) =>
          q
            .eq("listId", listId)
            .eq("deletedAt", undefined)
            .eq("parentTaskId", undefined)
            .eq("status", "open"),
        )
        .take(OPEN_LIMIT);
      const done = await ctx.db
        .query("tasks")
        .withIndex("by_listId_deletedAt_parentTaskId_status_completedAt", (q) =>
          q
            .eq("listId", listId)
            .eq("deletedAt", undefined)
            .eq("parentTaskId", undefined)
            .eq("status", "completed"),
        )
        .order("desc")
        .take(COMPLETED_LIMIT);
      return [...open, ...done];
    }
    case "plan": {
      if (scope.toMs <= scope.fromMs || scope.toMs - scope.fromMs > MAX_WINDOW_MS) {
        throw new Error("Invalid window");
      }
      // All-day due dates are UTC midnights: pad a day each side so every
      // zone's view of the edge days is covered. The client groups exactly.
      const dueOpen = (from: number, to: number, order: "asc" | "desc", limit: number) =>
        ctx.db
          .query("tasks")
          .withIndex("by_userId_and_deletedAt_and_status_and_dueMs", (q) =>
            q
              .eq("userId", userId)
              .eq("deletedAt", undefined)
              .eq("status", "open")
              .gte("dueMs", from)
              .lt("dueMs", to),
          )
          .order(order)
          .take(limit);
      // The window first, so a long overdue backlog can never push today's
      // tasks out; then the most recent overdue ones.
      const inWindow = await dueOpen(scope.fromMs - DAY_MS, scope.toMs + DAY_MS, "asc", WINDOW_LIMIT);
      const overdue = await dueOpen(0, scope.fromMs - DAY_MS, "desc", OVERDUE_LIMIT);
      const blocks = await ctx.db
        .query("tasks")
        .withIndex("by_userId_and_deletedAt_and_scheduledStartMs", (q) =>
          q
            .eq("userId", userId)
            .eq("deletedAt", undefined)
            .gte("scheduledStartMs", scope.fromMs - DAY_MS)
            .lt("scheduledStartMs", scope.toMs),
        )
        .take(WINDOW_LIMIT);
      const done = await ctx.db
        .query("tasks")
        .withIndex("by_userId_and_deletedAt_and_status_and_completedAt", (q) =>
          q
            .eq("userId", userId)
            .eq("deletedAt", undefined)
            .eq("status", "completed")
            .gte("completedAt", scope.fromMs - DAY_MS)
            .lt("completedAt", scope.toMs + DAY_MS),
        )
        .order("desc")
        .take(WINDOW_LIMIT);
      return visible([...inWindow, ...overdue, ...blocks, ...done], live);
    }
    case "tag": {
      const entries = await ctx.db
        .query("taskTagEntries")
        .withIndex("by_userId_and_tag_and_open", (q) =>
          q.eq("userId", userId).eq("tag", scope.tag.toLowerCase()).eq("open", true),
        )
        .take(TAG_LIMIT);
      const rows: TaskDoc[] = [];
      for (const entry of entries) {
        const task = await ctx.db.get(entry.taskId);
        if (task && task.deletedAt === undefined && task.status === "open") rows.push(task);
      }
      return visible(rows, live);
    }
    case "completed": {
      const done = await ctx.db
        .query("tasks")
        .withIndex("by_userId_and_deletedAt_and_status_and_completedAt", (q) =>
          q.eq("userId", userId).eq("deletedAt", undefined).eq("status", "completed"),
        )
        .order("desc")
        .take(COMPLETED_LIMIT);
      return visible(done, live);
    }
    case "trash": {
      // Newest first; subtasks trashed with their parent come back with it,
      // so only the rows a user trashed directly are listed.
      const trashed = await ctx.db
        .query("tasks")
        .withIndex("by_userId_and_deletedAt_and_status_and_dueMs", (q) =>
          q.eq("userId", userId).gt("deletedAt", 0),
        )
        .order("desc")
        .take(WINDOW_LIMIT);
      const out: TaskDoc[] = [];
      for (const row of trashed) {
        if (row.parentTaskId) {
          const parent = await ctx.db.get(row.parentTaskId);
          if (parent?.deletedAt === row.deletedAt) continue;
        }
        out.push(row);
      }
      return visible(out, live).slice(0, COMPLETED_LIMIT);
    }
  }
}

export const listTasks = query({
  args: { scope: scopeValidator },
  returns: v.array(taskDoc),
  handler: async (ctx, args) => {
    const userId = await currentUserId(ctx);
    return userId ? await listTasksForUser(ctx, userId, args.scope) : [];
  },
});

/** Tags on open tasks with how many carry each, most used first. Read from
 * the maintained counters, never by scanning tasks. */
export const listTags = query({
  args: {},
  returns: v.array(v.object({ tag: v.string(), count: v.number() })),
  handler: async (ctx) => {
    const userId = await currentUserId(ctx);
    if (!userId) return [];
    const stats = await ctx.db
      .query("taskTagStats")
      .withIndex("by_userId_and_tag", (q) => q.eq("userId", userId))
      .take(500);
    return stats
      .filter((s) => s.openCount > 0)
      .map((s) => ({ tag: s.tag, count: s.openCount }))
      .sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
  },
});

// --- One task ----------------------------------------------------------------------

const taskDetail = v.union(
  v.null(),
  v.object({
    task: taskDoc,
    subtasks: v.array(taskDoc),
    parentTitle: v.optional(v.string()),
  }),
);

export async function getTaskForUser(ctx: QueryCtx, userId: string, taskId: Id<"tasks">) {
  const task = await ctx.db.get(taskId);
  if (!task || task.userId !== userId || task.deletedAt !== undefined) return null;
  const list = await ctx.db.get(task.listId);
  if (!list || list.deletedAt !== undefined) return null;
  const subtasks = task.parentTaskId ? [] : await subtasksOf(ctx, task._id);
  const parent = task.parentTaskId ? await ctx.db.get(task.parentTaskId) : null;
  return { task, subtasks, parentTitle: parent?.title };
}

/** A task with its subtasks, or null when it is gone (trashed, not yours). */
export const getTask = query({
  args: { taskId: v.id("tasks") },
  returns: taskDetail,
  handler: async (ctx, args) => {
    const userId = await currentUserId(ctx);
    return userId ? await getTaskForUser(ctx, userId, args.taskId) : null;
  },
});

/** A `/?task=<id>` deep link: the id when it names a live task of yours.
 * Takes a plain string, so a mangled URL can't fail validation. */
export const resolveTaskDeepLink = query({
  args: { id: v.string() },
  returns: v.union(v.null(), v.id("tasks")),
  handler: async (ctx, args) => {
    const userId = await currentUserId(ctx);
    const taskId = ctx.db.normalizeId("tasks", args.id);
    if (!userId || !taskId) return null;
    return (await getTaskForUser(ctx, userId, taskId)) ? taskId : null;
  },
});

// --- Calendar ---------------------------------------------------------------------

/** Tasks to draw on the calendar for [startMs, endMs): due chips (open and
 * completed, so a checked chip stays put) and time blocks. */
export const listTasksForCalendar = query({
  args: { startMs: v.number(), endMs: v.number() },
  returns: v.array(taskDoc),
  handler: async (ctx, args) => {
    const userId = await currentUserId(ctx);
    if (!userId) return [];
    if (args.endMs <= args.startMs || args.endMs - args.startMs > MAX_WINDOW_MS) {
      throw new Error("Invalid range");
    }
    const live = await liveListIds(ctx, userId);
    const due = (status: "open" | "completed") =>
      ctx.db
        .query("tasks")
        .withIndex("by_userId_and_deletedAt_and_status_and_dueMs", (q) =>
          q
            .eq("userId", userId)
            .eq("deletedAt", undefined)
            .eq("status", status)
            .gte("dueMs", args.startMs - DAY_MS)
            .lt("dueMs", args.endMs + DAY_MS),
        )
        .take(WINDOW_LIMIT);
    const blocks = await ctx.db
      .query("tasks")
      .withIndex("by_userId_and_deletedAt_and_scheduledStartMs", (q) =>
        q
          .eq("userId", userId)
          .eq("deletedAt", undefined)
          .gte("scheduledStartMs", args.startMs - DAY_MS)
          .lt("scheduledStartMs", args.endMs),
      )
      .take(WINDOW_LIMIT);
    return visible([...(await due("open")), ...(await due("completed")), ...blocks], live);
  },
});

/** The task a calendar event was created from, if any. */
export const taskForEvent = query({
  args: { localCalendarId: v.id("calendars"), providerEventId: v.string() },
  returns: v.union(v.null(), taskDoc),
  handler: async (ctx, args) => {
    const userId = await currentUserId(ctx);
    if (!userId) return null;
    const task = await ctx.db
      .query("tasks")
      .withIndex("by_userId_and_linkedEventKey", (q) =>
        q
          .eq("userId", userId)
          .eq("linkedEventKey", linkedEventKey(args.localCalendarId, args.providerEventId)),
      )
      .first();
    return task && task.deletedAt === undefined ? task : null;
  },
});

// --- Search ---------------------------------------------------------------------------

export const searchTasks = query({
  args: { query: v.string(), includeCompleted: v.optional(v.boolean()) },
  returns: v.array(taskDoc),
  handler: async (ctx, args) => {
    const userId = await currentUserId(ctx);
    const text = args.query.trim();
    if (!userId || !text) return [];
    const live = await liveListIds(ctx, userId);
    const search = (status: "open" | "completed") =>
      ctx.db
        .query("tasks")
        .withSearchIndex("search_title", (q) =>
          q
            .search("title", text)
            .eq("userId", userId)
            .eq("status", status)
            .eq("deletedAt", undefined),
        )
        .take(SEARCH_LIMIT);
    const open = await search("open");
    const done = args.includeCompleted ? await search("completed") : [];
    return visible([...open, ...done], live).slice(0, SEARCH_LIMIT);
  },
});

// --- Internal (assistant, actions) -----------------------------------------------------

export const listTasksInternal = internalQuery({
  args: { userId: v.string(), scope: scopeValidator },
  returns: v.array(taskDoc),
  handler: (ctx, args) => listTasksForUser(ctx, args.userId, args.scope),
});

export const getTaskInternal = internalQuery({
  args: { userId: v.string(), taskId: v.id("tasks") },
  returns: taskDetail,
  handler: (ctx, args) => getTaskForUser(ctx, args.userId, args.taskId),
});
