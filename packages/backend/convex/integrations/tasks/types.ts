/**
 * The task provider plugin contract.
 *
 * A plugin connects one outside to-do app (TickTick, Todoist, …) to Qali. It
 * is a plain object: an id, what the provider can hold, how its credential is
 * found, and a factory for a client that speaks the provider's API. Adding a
 * provider is one module that implements this file plus one line in
 * `registry.ts`; no table, query or mutation changes.
 *
 * How a connected list behaves (local-first):
 *  - The `tasks` table is always what the UI reads and writes. A checkbox
 *    never waits on a provider.
 *  - Writes: every user change to a synced task leaves a coalesced row in
 *    `taskOutbox`; the push action drains it through `createTask` /
 *    `updateTask` / `deleteTask` (and the list calls), so a burst of edits
 *    becomes one provider write.
 *  - Reads: the pull action pages through `pull` with an opaque cursor. The
 *    cursor is committed only after every page has been applied; a
 *    `cursor-expired` error restarts with a full pass, after which anything
 *    the provider no longer has is moved to the trash.
 *  - Only mirrored fields cross the contract (see MIRRORED_TASK_FIELDS):
 *    manual order, time blocks and linked events are Qali's own.
 *
 * Field conventions, both directions:
 *  - `undefined` means "this provider doesn't say": Qali keeps its own value.
 *    `null` (in a patch or `due`) means "cleared". A plugin must send an
 *    explicit value for every field its capabilities say it holds.
 *  - Due: `{ ms, allDay }` exactly as in @qali/domain/tasks (all-day = UTC
 *    midnight of the date).
 *  - Priority: 0 none … 3 high. Reminders: minutes before the anchor.
 *  - Recurrence: RRULE lines in the subset `parseTaskRule` accepts. A rule
 *    the provider can't express that way is sent as `undefined` (read-only
 *    to Qali), never approximated.
 *  - Completing a recurring task: the provider advances the same task's due
 *    date (Todoist, TickTick both work this way) and returns it open.
 *
 * Errors: throw `ProviderError` (integrations/calendar/errors.ts) with the
 * matching kind. `authentication` pauses the connection until the user
 * reconnects; `rate-limited` / `transient` retry with backoff; `not-found`
 * on an update or delete means the provider already lost the task.
 */

import type {
  TaskCapabilities,
  TaskDue,
  TaskPriority,
  TaskRecurrenceMode,
} from "@qali/domain/tasks";

import type { PageCursor, SyncCursor } from "../calendar/types";

export type { PageCursor, SyncCursor };

export interface ProviderTaskList {
  readonly id: string;
  readonly name: string;
  /** One of TASK_LIST_COLORS when the plugin can map it. */
  readonly color?: string;
  /** False for shared or read-only projects: Qali then refuses edits. */
  readonly writable: boolean;
  /** The provider's own inbox, mapped onto nothing special in Qali. */
  readonly inbox?: boolean;
  /** Delta pages only: the list was deleted or archived on the provider. */
  readonly deleted?: boolean;
}

/** A checklist item (SubtaskModel "checklist"). */
export interface ProviderChecklistItem {
  readonly id: string;
  readonly title: string;
  readonly completed: boolean;
}

/** A normalized provider task. */
export interface ProviderTask {
  readonly id: string;
  readonly listId: string;
  /** Native subtasks only: the parent task's provider id. */
  readonly parentId?: string;
  readonly title: string;
  readonly notes?: string | null;
  readonly completed: boolean;
  readonly completedAtMs?: number;
  readonly priority?: TaskPriority;
  readonly tags?: readonly string[];
  readonly due?: TaskDue | null;
  readonly timeZone?: string;
  readonly recurrence?: readonly string[] | null;
  readonly recurrenceMode?: TaskRecurrenceMode;
  readonly reminders?: readonly { readonly minutes: number }[] | null;
  /** Checklist subtasks only: the full, ordered set. */
  readonly checklist?: readonly ProviderChecklistItem[];
  /** An opaque version (etag, modified time) for conflict checks. */
  readonly version?: string;
  /** The provider removed it: a tombstone in a delta page. */
  readonly deleted?: boolean;
}

/** What Qali sends: the mirrored fields, already fitted to the plugin's
 * capabilities (fields it can't hold are left out, never rejected by it). */
export interface ProviderTaskWrite {
  readonly title?: string;
  readonly notes?: string | null;
  readonly completed?: boolean;
  readonly priority?: TaskPriority;
  readonly tags?: readonly string[];
  readonly due?: TaskDue | null;
  readonly timeZone?: string;
  readonly recurrence?: readonly string[] | null;
  readonly recurrenceMode?: TaskRecurrenceMode;
  readonly reminders?: readonly { readonly minutes: number }[] | null;
  /** Checklist subtasks only: the parent's complete, ordered set. Items Qali
   * created carry no id yet. */
  readonly checklist?: readonly { readonly id?: string; readonly title: string; readonly completed: boolean }[];
}

export interface TaskPullPage {
  /** On the first page of a pass, the account's lists. By default the
   * complete set: a list missing from it was deleted on the provider. With
   * `listsAreDelta`, only the lists that changed since the cursor (removals
   * flagged `deleted`), for providers whose deltas cover lists too. Absent
   * on later pages. */
  readonly lists?: readonly ProviderTaskList[];
  readonly listsAreDelta?: boolean;
  readonly tasks: readonly ProviderTask[];
  readonly nextPageCursor: PageCursor | null;
  /** Set on the last page: where the next delta pass starts. */
  readonly commitCursor: SyncCursor | null;
}

export interface TaskProviderClient {
  /**
   * One page of changes since `cursor` (null = everything). A provider whose
   * API is per-list pages through its lists inside `pageCursor`. Pages should
   * stay small (≤ 200 tasks): each is applied in its own transaction.
   */
  pull(args: {
    readonly cursor: SyncCursor | null;
    readonly pageCursor: PageCursor | null;
  }): Promise<TaskPullPage>;

  createList(args: {
    readonly name: string;
    readonly color?: string;
    readonly idempotencyKey: string;
  }): Promise<ProviderTaskList>;
  updateList(args: {
    readonly listId: string;
    readonly name?: string;
    readonly color?: string;
  }): Promise<ProviderTaskList>;
  deleteList(args: { readonly listId: string }): Promise<void>;

  createTask(args: {
    readonly listId: string;
    readonly parentId?: string;
    readonly task: ProviderTaskWrite;
    /** Stable across retries of one logical create; a plugin passes it to
     * the provider's dedup mechanism when there is one. Every write call
     * gets one: the same for retries of one change, new for each later
     * change, so a provider that skips a repeated key never drops an edit. */
    readonly idempotencyKey: string;
  }): Promise<ProviderTask>;
  /** Patch a task. `moveToListId` moves it between the account's lists;
   * `completed` maps to the provider's close / reopen call. Returns the
   * provider's copy, or null when the provider no longer serves it (a
   * completed task some APIs only list in their history): the next pull
   * then brings its state. */
  updateTask(args: {
    readonly taskId: string;
    readonly listId: string;
    readonly moveToListId?: string;
    readonly patch: ProviderTaskWrite;
    readonly idempotencyKey: string;
  }): Promise<ProviderTask | null>;
  deleteTask(args: { readonly taskId: string; readonly listId: string }): Promise<void>;
}

/** How a plugin's credential is found at use time. No token is ever stored
 * in an app table. */
export type TaskProviderAuth =
  /** An OAuth grant linked through Better Auth (genericOAuth), resolved by the
   * connection's `credentialRef` (the Better Auth account id). */
  | { readonly kind: "betterAuth"; readonly providerId: string }
  /** No credential (test doubles, public read-only feeds). */
  | { readonly kind: "none" };

export interface TaskProviderPlugin {
  /** Stable id stored on connections: lowercase, never reused. */
  readonly id: string;
  readonly name: string;
  readonly capabilities: TaskCapabilities;
  readonly auth: TaskProviderAuth;
  /** Minutes between background pulls when nothing else asks for one. */
  readonly pullIntervalMinutes?: number;
  /** Minutes between pulls once the provider's webhooks are known to reach
   * this connection: a backup that catches dropped deliveries. */
  readonly webhookBackupIntervalMinutes?: number;
  createClient(credential: { readonly accessToken?: string }): TaskProviderClient;
}
