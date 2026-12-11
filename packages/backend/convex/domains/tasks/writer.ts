/**
 * The write chokepoint. Every change to a `tasks` row, from any caller (the
 * UI, the assistant, the pull, a maintenance job), goes through one
 * `TaskWriter`, which keeps the derived state in step in the same
 * transaction:
 *
 *  - the parent's subtask counters, adjusted by delta (never by recounting),
 *  - the tag index (`taskTagEntries` / `taskTagStats`), touched only when a
 *    task's tags or open-ness change,
 *  - the provider outbox, for user writes to a synced list.
 *
 * Writes from the pull carry `origin: "sync"` and never reach the outbox,
 * which is what stops a pulled change from being pushed straight back.
 *
 * One writer per mutation: it caches the lists it looks up, so a batch over
 * one list reads that list once.
 */

import {
  MIRRORED_TASK_FIELDS,
  changedFields,
  type TaskCapabilities,
} from "@qali/domain/tasks";

import type { Id } from "../../_generated/dataModel";
import type { MutationCtx } from "../../_generated/server";
import { capabilitiesForProvider } from "../../integrations/tasks/registry";
import { assertTaskConsistent, type TaskDoc, type TaskListDoc, type TaskRow } from "./model";
import { enqueueOutbox } from "./outbox";

export type WriteOrigin = "user" | "sync" | "system";

export interface WriteOptions {
  /** Stamp `updatedAt` (default true for user writes). */
  readonly touch?: boolean;
  /** Skip the parent's counters (a cascade that moves the parent too). */
  readonly skipCounters?: boolean;
  /** Push these fields instead of the computed diff: a recurring completion
   * advances the due date locally but is sent as `completed`, so the
   * provider records the completion and advances by its own rules. */
  readonly pushAs?: readonly string[];
}

interface ListInfo {
  readonly list: TaskListDoc | null;
  readonly provider: string | undefined;
  readonly caps: TaskCapabilities;
}

export class TaskWriter {
  private readonly lists = new Map<Id<"taskLists">, ListInfo>();

  constructor(
    readonly ctx: MutationCtx,
    readonly origin: WriteOrigin = "user",
  ) {}

  async listInfo(listId: Id<"taskLists">): Promise<ListInfo> {
    const cached = this.lists.get(listId);
    if (cached) return cached;
    const list = await this.ctx.db.get(listId);
    let provider: string | undefined;
    if (list?.connectionId) {
      provider = (await this.ctx.db.get(list.connectionId))?.provider ?? "";
    }
    const info = { list, provider, caps: capabilitiesForProvider(provider) };
    this.lists.set(listId, info);
    return info;
  }

  /** Forget a cached list after changing it. */
  invalidateList(listId: Id<"taskLists">): void {
    this.lists.delete(listId);
  }

  async insert(row: TaskRow): Promise<TaskDoc> {
    assertTaskConsistent(row);
    const id = await this.ctx.db.insert("tasks", row);
    const after = (await this.ctx.db.get(id))!;
    await this.afterWrite(null, after, {});
    return after;
  }

  /** Patch a row; `undefined` values in `patch` clear those fields. */
  async patch(
    before: TaskDoc,
    patch: Partial<TaskRow>,
    options: WriteOptions = {},
  ): Promise<TaskDoc> {
    const merged = { ...before, ...patch };
    assertTaskConsistent(merged);
    const touch = options.touch ?? this.origin === "user";
    await this.ctx.db.patch(before._id, touch ? { ...patch, updatedAt: Date.now() } : patch);
    const after = (await this.ctx.db.get(before._id))!;
    await this.afterWrite(before, after, options);
    return after;
  }

  async remove(before: TaskDoc, options: WriteOptions = {}): Promise<void> {
    await this.ctx.db.delete(before._id);
    await this.afterWrite(before, null, options);
  }

  /** Recount one parent's subtasks from scratch: once, after a cascade that
   * wrote its subtasks with `skipCounters`. Bounded by MAX_SUBTASKS. */
  async recountSubtasks(parentId: Id<"tasks">): Promise<void> {
    const parent = await this.ctx.db.get(parentId);
    if (!parent) return;
    const subtasks = await this.ctx.db
      .query("tasks")
      .withIndex("by_parentTaskId_and_deletedAt_and_sortKey", (q) =>
        q.eq("parentTaskId", parentId).eq("deletedAt", undefined),
      )
      .take(200);
    const count = subtasks.length;
    const done = subtasks.filter((s) => s.status === "completed").length;
    if (parent.subtaskCount !== (count || undefined) || parent.subtaskDoneCount !== (count ? done : undefined)) {
      await this.ctx.db.patch(parentId, {
        subtaskCount: count || undefined,
        subtaskDoneCount: count ? done : undefined,
      });
    }
  }

  // --- derived state ---------------------------------------------------------

  private async afterWrite(
    before: TaskDoc | null,
    after: TaskDoc | null,
    options: WriteOptions,
  ): Promise<void> {
    if (!options.skipCounters) await this.adjustCounters(before, after);
    await this.syncTags(before, after);
    if (this.origin !== "sync") await this.queuePush(before, after, options.pushAs);
  }

  private async adjustCounters(before: TaskDoc | null, after: TaskDoc | null): Promise<void> {
    const deltas = new Map<Id<"tasks">, { count: number; done: number }>();
    const add = (row: TaskDoc | null, sign: 1 | -1) => {
      if (!row?.parentTaskId || row.deletedAt !== undefined) return;
      const d = deltas.get(row.parentTaskId) ?? { count: 0, done: 0 };
      d.count += sign;
      if (row.status === "completed") d.done += sign;
      deltas.set(row.parentTaskId, d);
    };
    add(before, -1);
    add(after, 1);
    for (const [parentId, d] of deltas) {
      if (d.count === 0 && d.done === 0) continue;
      const parent = await this.ctx.db.get(parentId);
      if (!parent) continue;
      const count = Math.max(0, (parent.subtaskCount ?? 0) + d.count);
      const done = Math.min(count, Math.max(0, (parent.subtaskDoneCount ?? 0) + d.done));
      await this.ctx.db.patch(parentId, {
        subtaskCount: count || undefined,
        subtaskDoneCount: count ? done : undefined,
      });
    }
  }

  private async syncTags(before: TaskDoc | null, after: TaskDoc | null): Promise<void> {
    const isOpen = (row: TaskDoc | null) =>
      !!row && row.status === "open" && row.deletedAt === undefined;
    const tagsBefore = before?.tags ?? [];
    const tagsAfter = after?.tags ?? [];
    const openBefore = isOpen(before);
    const openAfter = isOpen(after);
    if (
      openBefore === openAfter &&
      tagsBefore.length === tagsAfter.length &&
      tagsBefore.every((t, i) => t === tagsAfter[i])
    ) {
      return;
    }
    const taskId = (after ?? before)!._id;
    const userId = (after ?? before)!.userId;

    // Entries: one per (task, tag), carrying the open flag.
    const entries = await this.ctx.db
      .query("taskTagEntries")
      .withIndex("by_taskId", (q) => q.eq("taskId", taskId))
      .take(50);
    const want = new Set(tagsAfter);
    for (const entry of entries) {
      if (!want.has(entry.tag)) {
        await this.ctx.db.delete(entry._id);
      } else {
        want.delete(entry.tag);
        if (entry.open !== openAfter) await this.ctx.db.patch(entry._id, { open: openAfter });
      }
    }
    for (const tag of want) {
      await this.ctx.db.insert("taskTagEntries", { userId, tag, taskId, open: openAfter });
    }

    // Stats: only tags whose open contribution moved.
    const delta = new Map<string, number>();
    if (openBefore) for (const tag of tagsBefore) delta.set(tag, (delta.get(tag) ?? 0) - 1);
    if (openAfter) for (const tag of tagsAfter) delta.set(tag, (delta.get(tag) ?? 0) + 1);
    for (const [tag, d] of delta) {
      if (d === 0) continue;
      const stat = await this.ctx.db
        .query("taskTagStats")
        .withIndex("by_userId_and_tag", (q) => q.eq("userId", userId).eq("tag", tag))
        .unique();
      const next = Math.max(0, (stat?.openCount ?? 0) + d);
      if (stat && next === 0) await this.ctx.db.delete(stat._id);
      else if (stat) await this.ctx.db.patch(stat._id, { openCount: next });
      else if (next > 0) await this.ctx.db.insert("taskTagStats", { userId, tag, openCount: next });
    }
  }

  private async queuePush(
    before: TaskDoc | null,
    after: TaskDoc | null,
    pushAs?: readonly string[],
  ): Promise<void> {
    const row = (after ?? before)!;
    // History records of recurring completions are Qali's own.
    if (row.occurrenceOf) return;

    const from = before ? await this.listInfo(before.listId) : null;
    const to = after ? await this.listInfo(after.listId) : null;
    if (!from?.list?.connectionId && !to?.list?.connectionId) return;

    // On a checklist provider a subtask travels inside its parent's payload:
    // the change becomes a "checklist" update of the parent on that side.
    let fromConn = from?.list?.connectionId;
    let toConn = to?.list?.connectionId;
    if (await this.queueChecklist(from, before)) fromConn = undefined;
    if (await this.queueChecklist(to, after)) toConn = undefined;
    if (!fromConn && !toConn) return;

    const gone = (r: TaskDoc | null) => !r || r.deletedAt !== undefined;
    const deleteRemote = async () => {
      if (!fromConn || !before) return;
      await enqueueOutbox(
        this.ctx,
        {
          userId: before.userId,
          connectionId: fromConn,
          kind: "task",
          taskId: before._id,
          op: "delete",
          dirty: [],
          remoteId: before.remoteId,
          remoteListId: from?.list?.remoteId,
        },
        { known: before.remoteId !== undefined },
      );
    };
    const upsertRemote = async (dirty: readonly string[]) => {
      if (!toConn || !after) return;
      await enqueueOutbox(
        this.ctx,
        { userId: after.userId, connectionId: toConn, kind: "task", taskId: after._id, op: "upsert", dirty },
        { known: after.remoteId !== undefined },
      );
    };

    if (!gone(before) && gone(after)) return await deleteRemote();
    if (gone(after)) return;
    if (gone(before)) return await upsertRemote(MIRRORED_TASK_FIELDS);
    if (fromConn !== toConn) {
      // Crossing connections (or local <-> synced) is a delete there and a
      // create here; the provider id doesn't travel.
      await deleteRemote();
      if (after!.remoteId !== undefined) {
        await this.ctx.db.patch(after!._id, { remoteId: undefined, remoteVersion: undefined });
      }
      return await upsertRemote(MIRRORED_TASK_FIELDS);
    }
    const dirty = pushAs ?? changedFields(before, after, MIRRORED_TASK_FIELDS);
    if (dirty.length > 0) await upsertRemote(dirty);
  }

  /** True when `r` is a subtask on a checklist provider (and so handled
   * here, as its parent's update). */
  private async queueChecklist(info: ListInfo | null, r: TaskDoc | null): Promise<boolean> {
    const connectionId = info?.list?.connectionId;
    if (!r?.parentTaskId || info?.caps.subtasks !== "checklist" || !connectionId) return false;
    const parent = await this.ctx.db.get(r.parentTaskId);
    // A parent that is gone or has moved to another list takes its checklist
    // with it; nothing to send on this side.
    if (!parent || parent.deletedAt !== undefined || parent.listId !== r.listId) return true;
    await enqueueOutbox(
      this.ctx,
      {
        userId: parent.userId,
        connectionId,
        kind: "task",
        taskId: parent._id,
        op: "upsert",
        dirty: ["checklist"],
      },
      { known: parent.remoteId !== undefined },
    );
    return true;
  }
}
