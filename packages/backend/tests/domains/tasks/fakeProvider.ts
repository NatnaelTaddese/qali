/**
 * An in-memory to-do app behind the plugin contract, for sync tests. Deltas
 * are a sequence number: every change bumps it, and a cursor is the last
 * number a pull saw. Deleted tasks stay as tombstones so deltas can report
 * them (unless a test drops one outright to simulate a missed tombstone).
 */

import { LOCAL_TASK_CAPABILITIES, type SubtaskModel } from "@qali/domain/tasks";

import { ProviderError } from "../../../convex/integrations/calendar/errors";
import type {
  PageCursor,
  ProviderTask,
  ProviderTaskList,
  ProviderTaskWrite,
  SyncCursor,
  TaskProviderClient,
  TaskProviderPlugin,
} from "../../../convex/integrations/tasks/types";

type Stored = { -readonly [K in keyof ProviderTask]: ProviderTask[K] } & { seq: number };

export class FakeTaskServer {
  lists = new Map<string, ProviderTaskList>();
  tasks = new Map<string, Stored>();
  seq = 0;
  private nextId = 1;
  calls: { method: string; args: unknown }[] = [];
  pageSize = 2;
  /** Thrown by the next call of any kind. */
  failNext: ProviderError | null = null;
  /** The next delta pull reports an expired cursor. */
  expireCursor = false;

  id(prefix: string): string {
    return `${prefix}${this.nextId++}`;
  }

  addList(name: string, writable = true): string {
    const id = this.id("L");
    this.lists.set(id, { id, name, writable });
    return id;
  }

  put(task: Omit<ProviderTask, "id"> & { id?: string }): Stored {
    const stored: Stored = { ...task, id: task.id ?? this.id("T"), seq: ++this.seq };
    this.tasks.set(stored.id, stored);
    return stored;
  }

  change(id: string, patch: Partial<ProviderTask>): Stored {
    const stored = this.tasks.get(id)!;
    Object.assign(stored, patch, { seq: ++this.seq });
    return stored;
  }

  private check(method: string, args: unknown): void {
    this.calls.push({ method, args });
    if (this.failNext) {
      const error = this.failNext;
      this.failNext = null;
      throw error;
    }
  }

  private apply(stored: Stored, write: ProviderTaskWrite): void {
    for (const [key, value] of Object.entries(write)) {
      if (value === undefined) continue;
      if (key === "checklist") {
        stored.checklist = (value as { id?: string; title: string; completed: boolean }[]).map(
          (item) => ({ id: item.id ?? this.id("C"), title: item.title, completed: item.completed }),
        );
      } else {
        (stored as Record<string, unknown>)[key] = value;
      }
    }
    // Completing a repeating task advances it a day and keeps it open, the
    // way Todoist and TickTick do.
    if (write.completed === true && stored.recurrence && stored.due) {
      stored.completed = false;
      stored.due = { ...stored.due, ms: stored.due.ms + 86_400_000 };
    }
    stored.seq = ++this.seq;
  }

  client(): TaskProviderClient {
    return {
      pull: async ({ cursor, pageCursor }) => {
        this.check("pull", { cursor, pageCursor });
        if (cursor && this.expireCursor) {
          this.expireCursor = false;
          throw new ProviderError("cursor-expired", "sync token expired");
        }
        const since = cursor ? Number(cursor) : 0;
        const changed = [...this.tasks.values()]
          .filter((t) => t.seq > since && (since > 0 || !t.deleted))
          .sort((a, b) => a.seq - b.seq);
        const offset = pageCursor ? Number(pageCursor) : 0;
        const slice = changed.slice(offset, offset + this.pageSize);
        const more = offset + this.pageSize < changed.length;
        return {
          lists: offset === 0 ? [...this.lists.values()] : undefined,
          tasks: slice.map(({ seq: _seq, ...task }) => task),
          nextPageCursor: more ? (String(offset + this.pageSize) as PageCursor) : null,
          commitCursor: more ? null : (String(this.seq) as SyncCursor),
        };
      },
      createList: async (args) => {
        this.check("createList", args);
        const id = this.id("L");
        const list = { id, name: args.name, writable: true };
        this.lists.set(id, list);
        return list;
      },
      updateList: async (args) => {
        this.check("updateList", args);
        const list = this.lists.get(args.listId);
        if (!list) throw new ProviderError("not-found", "no list");
        const next = { ...list, ...(args.name ? { name: args.name } : {}) };
        this.lists.set(list.id, next);
        return next;
      },
      deleteList: async (args) => {
        this.check("deleteList", args);
        this.lists.delete(args.listId);
      },
      createTask: async (args) => {
        this.check("createTask", args);
        const stored: Stored = {
          id: this.id("T"),
          listId: args.listId,
          parentId: args.parentId,
          title: "",
          completed: false,
          seq: 0,
        };
        this.apply(stored, args.task);
        this.tasks.set(stored.id, stored);
        const { seq: _seq, ...task } = stored;
        return task;
      },
      updateTask: async (args) => {
        this.check("updateTask", args);
        const stored = this.tasks.get(args.taskId);
        if (!stored || stored.deleted) throw new ProviderError("not-found", "no task");
        if (args.moveToListId) stored.listId = args.moveToListId;
        this.apply(stored, args.patch);
        const { seq: _seq, ...task } = stored;
        return task;
      },
      deleteTask: async (args) => {
        this.check("deleteTask", args);
        const stored = this.tasks.get(args.taskId);
        if (!stored || stored.deleted) throw new ProviderError("not-found", "no task");
        stored.deleted = true;
        stored.seq = ++this.seq;
      },
    };
  }

  calledWith(method: string): unknown[] {
    return this.calls.filter((c) => c.method === method).map((c) => c.args);
  }
}

export function fakePlugin(
  id: string,
  server: () => FakeTaskServer,
  subtasks: SubtaskModel = "native",
): TaskProviderPlugin {
  return {
    id,
    name: `Fake ${id}`,
    capabilities: { ...LOCAL_TASK_CAPABILITIES, subtasks, richNotes: false, maxReminders: 2 },
    auth: { kind: "none" },
    pullIntervalMinutes: 10,
    webhookBackupIntervalMinutes: 180,
    createClient: () => server().client(),
  };
}
