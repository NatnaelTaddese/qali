import { defineTable } from "convex/server";
import { v } from "convex/values";

/**
 * Tables owned by the tasks domain, composed into schema.ts.
 *
 * Scaling rules every index here follows:
 *  - Trashed rows live in their own index range (`deletedAt` sits right after
 *    the owner key), so no bounded read ever spends its budget on them.
 *  - High-churn state (sync cursors, leases, the outbox) is kept off the
 *    rows the UI subscribes to, so background sync never re-runs a list view.
 *  - Aggregates the UI shows (subtask progress, tag counts) are maintained on
 *    write, never computed by scanning.
 */

const taskStatus = v.union(v.literal("open"), v.literal("completed"));
const priority = v.union(v.literal(0), v.literal(1), v.literal(2), v.literal(3));

export const linkedEventValidator = v.object({
  connectionId: v.id("calendarConnections"),
  localCalendarId: v.id("calendars"),
  providerEventId: v.string(),
});

export const taskListFields = {
  userId: v.string(),
  // Absent: one of Qali's own lists. Set: mirrored from that connection.
  connectionId: v.optional(v.id("taskConnections")),
  // The provider's list id (synced lists only).
  remoteId: v.optional(v.string()),
  name: v.string(),
  color: v.string(),
  sortKey: v.string(),
  // Exactly one per user: Qali's own Inbox, created lazily.
  isInbox: v.boolean(),
  // False for a provider list the account can't edit.
  writable: v.boolean(),
  // Full-pass bookkeeping: the pull generation that last saw this list.
  remoteSeenGeneration: v.optional(v.number()),
  // Set when deleted; a job then drains its tasks and removes the row.
  deletedAt: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
};

export const taskFields = {
  userId: v.string(),
  listId: v.id("taskLists"),
  // One level of subtasks; a subtask always shares its parent's list.
  parentTaskId: v.optional(v.id("tasks")),

  // --- mirrored (MIRRORED_TASK_FIELDS) ---
  title: v.string(),
  // Sanitized basic HTML on Qali lists, plain text on providers without
  // rich notes.
  notes: v.optional(v.string()),
  status: taskStatus,
  completedAt: v.optional(v.number()),
  priority,
  tags: v.array(v.string()),
  // Timed: the instant. All-day: UTC midnight of the date.
  dueMs: v.optional(v.number()),
  dueAllDay: v.optional(v.boolean()),
  // The IANA zone the due date and repeat were set in.
  timeZone: v.optional(v.string()),
  recurrence: v.optional(v.array(v.string())),
  recurrenceMode: v.optional(v.union(v.literal("fromDue"), v.literal("fromCompletion"))),
  // Absent = the default for its kind; [] = explicitly none.
  reminders: v.optional(v.array(v.object({ minutes: v.number() }))),

  // --- overlay (Qali only) ---
  sortKey: v.string(),
  scheduledStartMs: v.optional(v.number()),
  scheduledEndMs: v.optional(v.number()),
  linkedEvent: v.optional(linkedEventValidator),
  // `${localCalendarId}:${providerEventId}`, indexed for the event → task join.
  linkedEventKey: v.optional(v.string()),
  // A completed occurrence of a recurring task (a history record). Local
  // only: never pushed, never pulled.
  occurrenceOf: v.optional(v.id("tasks")),
  // Maintained incrementally by the write path: live subtasks / done ones.
  subtaskCount: v.optional(v.number()),
  subtaskDoneCount: v.optional(v.number()),

  // --- sync identity (synced lists only) ---
  remoteId: v.optional(v.string()),
  // The provider list the remote copy lives in; differs from the local
  // list's remote id until a move has been pushed.
  remoteListId: v.optional(v.string()),
  remoteVersion: v.optional(v.string()),
  remoteSeenGeneration: v.optional(v.number()),

  deletedAt: v.optional(v.number()),
  createdAt: v.number(),
  updatedAt: v.number(),
};

export const taskTables = {
  taskConnections: defineTable({
    userId: v.string(),
    // A plugin id from integrations/tasks/registry.ts. A string, not a
    // union, so adding a plugin never needs a schema change.
    provider: v.string(),
    providerAccountId: v.optional(v.string()),
    displayName: v.optional(v.string()),
    // How the credential broker finds the token (the Better Auth account id).
    credentialRef: v.optional(v.string()),
    status: v.union(v.literal("active"), v.literal("paused"), v.literal("error")),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_userId", ["userId"])
    .index("by_userId_and_provider", ["userId", "provider"])
    // Webhooks name the provider's account, not the Qali user.
    .index("by_provider_and_providerAccountId", ["provider", "providerAccountId"]),

  // Sync bookkeeping per connection, kept apart from the connection row so a
  // pull's cursor and lease writes never invalidate the settings UI.
  taskConnectionSync: defineTable({
    connectionId: v.id("taskConnections"),
    userId: v.string(),
    cursor: v.optional(v.string()),
    // Bumped at the start of each full pass; rows not stamped with it by the
    // end of the pass are gone on the provider.
    generation: v.number(),
    // The pass in flight: its attempt id, lease, and whether it is full.
    attemptId: v.optional(v.string()),
    leaseExpiresAt: v.optional(v.number()),
    fullPass: v.optional(v.boolean()),
    lastSyncAt: v.optional(v.number()),
    nextSyncDueAt: v.number(),
    authFailureCount: v.optional(v.number()),
    lastError: v.optional(v.string()),
    // A webhook-triggered pull is scheduled for this time (cleared when a
    // pull starts), so a burst of deliveries becomes one pull.
    webhookPullAt: v.optional(v.number()),
    // The last webhook delivery for this connection; while recent, the
    // background pull drops to the plugin's backup interval.
    webhookSeenAt: v.optional(v.number()),
  })
    .index("by_connectionId", ["connectionId"])
    .index("by_userId", ["userId"])
    .index("by_nextSyncDueAt", ["nextSyncDueAt"]),

  taskLists: defineTable(taskListFields)
    .index("by_userId_and_sortKey", ["userId", "sortKey"])
    .index("by_connectionId_and_remoteId", ["connectionId", "remoteId"])
    .index("by_deletedAt", ["deletedAt"]),

  tasks: defineTable(taskFields)
    // A list's top-level rows (parentTaskId undefined) in manual order. (The
    // two list indexes drop the "_and_" joiners to fit the 64-char limit.)
    .index("by_listId_deletedAt_parentTaskId_status_sortKey", [
      "listId",
      "deletedAt",
      "parentTaskId",
      "status",
      "sortKey",
    ])
    // A list's recently completed top-level rows.
    .index("by_listId_deletedAt_parentTaskId_status_completedAt", [
      "listId",
      "deletedAt",
      "parentTaskId",
      "status",
      "completedAt",
    ])
    // One parent's subtasks in manual order.
    .index("by_parentTaskId_and_deletedAt_and_sortKey", [
      "parentTaskId",
      "deletedAt",
      "sortKey",
    ])
    // Today / Upcoming / overdue and the calendar's due chips; with
    // `deletedAt > 0` it is also the user's trash.
    .index("by_userId_and_deletedAt_and_status_and_dueMs", [
      "userId",
      "deletedAt",
      "status",
      "dueMs",
    ])
    // Recently completed across lists.
    .index("by_userId_and_deletedAt_and_status_and_completedAt", [
      "userId",
      "deletedAt",
      "status",
      "completedAt",
    ])
    // The calendar's time blocks.
    .index("by_userId_and_deletedAt_and_scheduledStartMs", [
      "userId",
      "deletedAt",
      "scheduledStartMs",
    ])
    .index("by_userId_and_linkedEventKey", ["userId", "linkedEventKey"])
    // Pull upserts (provider ids are unique per provider, so the pull checks
    // the row's connection too) and list drains.
    .index("by_userId_and_remoteId", ["userId", "remoteId"])
    .index("by_listId_and_remoteId", ["listId", "remoteId"])
    // Retention: the trash purge and the completed-history prune.
    .index("by_deletedAt", ["deletedAt"])
    .index("by_status_and_completedAt", ["status", "completedAt"])
    .searchIndex("search_title", {
      searchField: "title",
      filterFields: ["userId", "status", "deletedAt"],
    }),

  // Tag → task join, so a tag view is an index read rather than a scan.
  // `open` = the task is open and not trashed.
  taskTagEntries: defineTable({
    userId: v.string(),
    tag: v.string(),
    taskId: v.id("tasks"),
    open: v.boolean(),
  })
    .index("by_userId_and_tag_and_open", ["userId", "tag", "open"])
    .index("by_taskId", ["taskId"]),

  // How many open tasks carry each tag: the tag picker and sidebar.
  taskTagStats: defineTable({
    userId: v.string(),
    tag: v.string(),
    openCount: v.number(),
  }).index("by_userId_and_tag", ["userId", "tag"]),

  // Pending provider writes, coalesced: at most one row per task or list.
  // The push action reads the row's *current* state when it runs, so ten
  // edits to a title become one update.
  taskOutbox: defineTable({
    userId: v.string(),
    connectionId: v.id("taskConnections"),
    kind: v.union(v.literal("task"), v.literal("list")),
    taskId: v.optional(v.id("tasks")),
    listId: v.optional(v.id("taskLists")),
    op: v.union(v.literal("upsert"), v.literal("delete")),
    // Mirrored fields changed since the last successful push.
    dirty: v.array(v.string()),
    // Deletes and cross-list moves: where the provider copy lives, captured
    // before the local row changed.
    remoteId: v.optional(v.string()),
    remoteListId: v.optional(v.string()),
    // Bumped by every coalesced change; settling a push whose generation is
    // stale leaves the row pending for another round.
    generation: v.number(),
    status: v.union(v.literal("pending"), v.literal("inflight"), v.literal("failed")),
    attempts: v.number(),
    nextAttemptAt: v.number(),
    leaseExpiresAt: v.optional(v.number()),
    lastError: v.optional(v.string()),
    createdAt: v.number(),
    updatedAt: v.number(),
  })
    .index("by_connectionId_and_status_and_nextAttemptAt", [
      "connectionId",
      "status",
      "nextAttemptAt",
    ])
    .index("by_taskId", ["taskId"])
    .index("by_listId", ["listId"])
    .index("by_userId", ["userId"]),
};
