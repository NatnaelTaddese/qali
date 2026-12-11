/**
 * The Todoist task provider.
 *
 * Reads go through Todoist's /sync endpoint: a sync token is the cursor, a
 * full sync ("*") returns every active project and task in one response, and
 * an incremental one returns only what changed (deleted tasks and projects
 * flagged `is_deleted`). The response is paged out to the engine from memory,
 * so each page still applies in its own transaction.
 *
 * Writes are /sync commands: each carries a uuid derived from the engine's
 * idempotency key, so a retried write runs once. The task is then read back
 * (GET /tasks/:id) as the echo, which is how Qali learns the next date of a
 * repeating task Todoist just advanced.
 *
 * Mapping notes:
 *  - Projects are lists; sections are ignored (a task keeps its section when
 *    edited, and loses it when moved to another project). Archived projects
 *    count as deleted.
 *  - Subtasks are native; Todoist's deeper levels hang off the top-level task.
 *  - Labels are tags. Qali normalizes tag names (lowercase, dashes), so a
 *    tag edit made in Qali writes the normalized names back.
 *  - Reminders are a separate (paid) Todoist resource and are not synced.
 *  - Descriptions are plain text (Todoist renders Markdown in them).
 */

import type { TaskCapabilities } from "@qali/domain/tasks";

import { ProviderError } from "../calendar/errors";
import type {
  PageCursor,
  ProviderTask,
  ProviderTaskList,
  ProviderTaskWrite,
  SyncCursor,
  TaskProviderClient,
  TaskProviderPlugin,
  TaskPullPage,
} from "../tasks/types";
import {
  commandUuid,
  TodoistApi,
  type TodoistCommand,
  type TodoistItem,
  type TodoistSyncResponse,
} from "./api";
import {
  UnsupportedRepeatError,
  colorToTodoist,
  itemArgsFromWrite,
  listFromProject,
  orderAndFlatten,
  taskFromItem,
} from "./mapping";

export const TODOIST_PROVIDER_ID = "todoist";

export const TODOIST_CAPABILITIES: TaskCapabilities = {
  dueTime: true,
  priority: true,
  tags: true,
  subtasks: "native",
  recurrence: true,
  maxReminders: 0,
  richNotes: false,
  manageLists: true,
};

const PAGE_SIZE = 200;
const RESOURCES = ["projects", "items", "user"] as const;

export function createTodoistClient(
  accessToken: string,
  fetchImpl?: typeof fetch,
): TaskProviderClient {
  const api = new TodoistApi(accessToken, fetchImpl);
  let accountZone: string | null = null;
  /** The response being paged out, keyed by the cursor it was read from. */
  let pending: {
    from: string;
    response: TodoistSyncResponse;
    ordered: { item: TodoistItem; parentId?: string }[];
  } | null = null;

  async function zone(response?: TodoistSyncResponse): Promise<string> {
    const fromSync = response?.user?.tz_info?.timezone;
    if (fromSync) accountZone = fromSync;
    if (!accountZone) {
      try {
        accountZone = (await api.getUser()).tz_info?.timezone || "UTC";
      } catch {
        accountZone = "UTC";
      }
    }
    return accountZone;
  }

  async function read(from: string): Promise<NonNullable<typeof pending>> {
    if (pending && pending.from === from) return pending;
    let response: TodoistSyncResponse;
    try {
      response = await api.sync({ syncToken: from, resourceTypes: RESOURCES });
    } catch (error) {
      // A rejected delta token is the one 400 a read-only sync can earn:
      // start over with a full pass rather than failing every pull.
      if (from !== "*" && error instanceof ProviderError && error.kind === "validation") {
        throw new ProviderError("cursor-expired", error.message, { cause: error });
      }
      throw error;
    }
    await zone(response);
    pending = { from, response, ordered: orderAndFlatten(response.items ?? []) };
    return pending;
  }

  /** Read one task back after a write. */
  async function echo(id: string): Promise<ProviderTask | null> {
    const item = await api.getTask(id);
    if (!item) return null;
    return taskFromItem(item, await zone(), item.parent_id ?? undefined);
  }

  async function run(commands: TodoistCommand[]): Promise<TodoistSyncResponse> {
    return await api.sync({ commands });
  }

  function itemArgs(write: ProviderTaskWrite): Record<string, unknown> {
    try {
      return itemArgsFromWrite(write);
    } catch (error) {
      if (error instanceof UnsupportedRepeatError) {
        throw new ProviderError("validation", error.message);
      }
      throw error;
    }
  }

  return {
    async pull({ cursor, pageCursor }): Promise<TaskPullPage> {
      const from = cursor ?? "*";
      const batch = await read(from);
      const offset = pageCursor ? Number(pageCursor) : 0;
      const slice = batch.ordered.slice(offset, offset + PAGE_SIZE);
      const tz = await zone();
      const more = offset + PAGE_SIZE < batch.ordered.length;
      const full = from === "*" || batch.response.full_sync === true;
      const lists =
        offset === 0
          ? (batch.response.projects ?? [])
              .map(listFromProject)
              // A full sync is the complete set: leave archived ones out so
              // they count as gone.
              .filter((list: ProviderTaskList) => !(full && list.deleted))
          : undefined;
      // Completed tasks only ever arrive as changes; a full pass lists the
      // active ones.
      const tasks = slice.map(({ item, parentId }) => taskFromItem(item, tz, parentId));
      if (!more) pending = null;
      return {
        lists,
        listsAreDelta: offset === 0 ? !full : undefined,
        tasks,
        nextPageCursor: more ? (String(offset + PAGE_SIZE) as PageCursor) : null,
        commitCursor: more ? null : ((batch.response.sync_token ?? null) as SyncCursor | null),
      };
    },

    async createList({ name, color, idempotencyKey }) {
      const uuid = await commandUuid(idempotencyKey);
      const tempId = await commandUuid(idempotencyKey, "temp");
      const response = await run([
        {
          type: "project_add",
          uuid,
          temp_id: tempId,
          args: { name, ...(colorToTodoist(color) ? { color: colorToTodoist(color) } : {}) },
        },
      ]);
      const id = response.temp_id_mapping?.[tempId];
      if (!id) {
        // A replayed uuid is skipped without a mapping: the project exists
        // but its id is unknown, so a retry could only duplicate it.
        throw new ProviderError("ambiguous", "Todoist did not return the new project's id");
      }
      return { id, name, color, writable: true };
    },

    async updateList({ listId, name, color }) {
      const args: Record<string, unknown> = { id: listId };
      if (name !== undefined) args.name = name;
      const todoistColor = colorToTodoist(color);
      if (todoistColor) args.color = todoistColor;
      await run([{ type: "project_update", uuid: crypto.randomUUID(), args }]);
      return { id: listId, name: name ?? "", color, writable: true };
    },

    async deleteList({ listId }) {
      await run([{ type: "project_delete", uuid: crypto.randomUUID(), args: { id: listId } }]);
    },

    async createTask({ listId, parentId, task, idempotencyKey }) {
      const tempId = await commandUuid(idempotencyKey, "temp");
      const commands: TodoistCommand[] = [
        {
          type: "item_add",
          uuid: await commandUuid(idempotencyKey),
          temp_id: tempId,
          args: {
            content: task.title ?? "",
            project_id: listId,
            ...(parentId ? { parent_id: parentId } : {}),
            ...itemArgs(task),
          },
        },
      ];
      if (task.completed) {
        commands.push({
          type: "item_close",
          uuid: await commandUuid(idempotencyKey, "close"),
          args: { id: tempId },
        });
      }
      const response = await run(commands);
      const id = response.temp_id_mapping?.[tempId];
      if (!id) {
        throw new ProviderError("ambiguous", "Todoist did not return the new task's id");
      }
      return (
        (await echo(id)) ?? {
          id,
          listId,
          parentId,
          title: task.title ?? "",
          completed: task.completed === true,
        }
      );
    },

    async updateTask({ taskId, moveToListId, patch, idempotencyKey }) {
      const commands: TodoistCommand[] = [];
      if (moveToListId) {
        commands.push({
          type: "item_move",
          uuid: await commandUuid(idempotencyKey, "move"),
          args: { id: taskId, project_id: moveToListId },
        });
      }
      const fields = itemArgs(patch);
      if (Object.keys(fields).length > 0) {
        commands.push({
          type: "item_update",
          uuid: await commandUuid(idempotencyKey, "update"),
          args: { id: taskId, ...fields },
        });
      }
      if (patch.completed !== undefined) {
        // item_close completes a plain task and advances a repeating one,
        // which is exactly what Qali's "complete this occurrence" means.
        commands.push({
          type: patch.completed ? "item_close" : "item_uncomplete",
          uuid: await commandUuid(idempotencyKey, patch.completed ? "close" : "reopen"),
          args: { id: taskId },
        });
      }
      if (commands.length > 0) await run(commands);
      return await echo(taskId);
    },

    async deleteTask({ taskId }) {
      await run([{ type: "item_delete", uuid: crypto.randomUUID(), args: { id: taskId } }]);
    },
  };
}

export const todoistPlugin: TaskProviderPlugin = {
  id: TODOIST_PROVIDER_ID,
  name: "Todoist",
  capabilities: TODOIST_CAPABILITIES,
  auth: { kind: "betterAuth", providerId: TODOIST_PROVIDER_ID },
  pullIntervalMinutes: 10,
  webhookBackupIntervalMinutes: 180,
  createClient: ({ accessToken }) => {
    if (!accessToken) throw new ProviderError("authentication", "No Todoist access token");
    return createTodoistClient(accessToken);
  },
};
