/**
 * The network half of task sync, at `internal.domains.tasks.syncActions.*`.
 * These actions only talk to the plugin and hand results to the mutations in
 * sync.ts; they hold no state and decide nothing that needs a transaction.
 */

import { v } from "convex/values";

import { internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import { internalAction, type ActionCtx } from "../../_generated/server";
import { ProviderError } from "../../integrations/calendar/errors";
import { taskCredentialFor } from "../../integrations/tasks/credentials";
import { getTaskProvider } from "../../integrations/tasks/registry";
import type {
  PageCursor,
  ProviderTask,
  ProviderTaskList,
  SyncCursor,
  TaskProviderClient,
} from "../../integrations/tasks/types";
import {
  toProviderTaskArg,
  toProviderTaskListArg,
} from "../../integrations/tasks/validators";
import type { ClaimItem, PushRequest, SyncErrorKind } from "./sync";

/** Tasks per applyPullChunk transaction. */
const APPLY_CHUNK = 100;
/** Pages per pull run; a longer backlog continues in a fresh run. */
const MAX_PAGES = 50;
const MAX_PUSH_ROUNDS = 10;

function describe(error: unknown): {
  kind: SyncErrorKind;
  message: string;
  retryAfterMs?: number;
} {
  if (error instanceof ProviderError) {
    return { kind: error.kind, message: error.message, retryAfterMs: error.retryAfterMs };
  }
  return { kind: "unknown", message: error instanceof Error ? error.message : String(error) };
}

async function clientFor(
  ctx: ActionCtx,
  connection: Doc<"taskConnections">,
): Promise<TaskProviderClient> {
  const plugin = getTaskProvider(connection.provider);
  if (!plugin) throw new ProviderError("validation", `No plugin for ${connection.provider}`);
  return plugin.createClient(await taskCredentialFor(ctx, plugin, connection));
}

// --- Pull ---------------------------------------------------------------------------

export const pullConnection = internalAction({
  args: { connectionId: v.id("taskConnections") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const attemptId = crypto.randomUUID();
    let start = await ctx.runMutation(internal.domains.tasks.sync.beginPull, {
      connectionId: args.connectionId,
      attemptId,
    });
    if (!start) return null;
    const connection = await ctx.runQuery(internal.domains.tasks.sync.getConnection, {
      connectionId: args.connectionId,
    });
    if (!connection) return null;

    try {
      const client = await clientFor(ctx, connection);
      // Opaque to Qali: stored and replayed, never inspected.
      let cursor = start.cursor as SyncCursor | null;
      let pageCursor: PageCursor | null = null;
      let restarted = false;
      for (let pages = 0; ; pages += 1) {
        if (pages >= MAX_PAGES) {
          // Leave the cursor uncommitted; the next run resumes the pass.
          await ctx.scheduler.runAfter(0, internal.domains.tasks.syncActions.pullConnection, args);
          return null;
        }
        let page;
        try {
          page = await client.pull({ cursor, pageCursor });
        } catch (error) {
          if (error instanceof ProviderError && error.kind === "cursor-expired" && !restarted) {
            // The provider forgot our place: one full pass, which also
            // sweeps out whatever was deleted meanwhile.
            restarted = true;
            start = await ctx.runMutation(internal.domains.tasks.sync.beginPull, {
              connectionId: args.connectionId,
              attemptId,
              forceFull: true,
            });
            if (!start) return null;
            cursor = null;
            pageCursor = null;
            continue;
          }
          throw error;
        }
        const lists = page.lists?.map((list: ProviderTaskList) => toProviderTaskListArg(list));
        const tasks = page.tasks.map((task: ProviderTask) => toProviderTaskArg(task));
        for (let i = 0; i === 0 || i < tasks.length; i += APPLY_CHUNK) {
          const kept: boolean = await ctx.runMutation(internal.domains.tasks.sync.applyPullChunk, {
            connectionId: args.connectionId,
            attemptId,
            generation: start.generation,
            lists: i === 0 ? lists : undefined,
            listsAreDelta: i === 0 && lists ? page.listsAreDelta : undefined,
            tasks: tasks.slice(i, i + APPLY_CHUNK),
          });
          if (!kept) return null;
        }
        if (page.nextPageCursor) {
          pageCursor = page.nextPageCursor;
          continue;
        }
        await ctx.runMutation(internal.domains.tasks.sync.finishPull, {
          connectionId: args.connectionId,
          attemptId,
          cursor: page.commitCursor ?? null,
        });
        return null;
      }
    } catch (error) {
      await ctx.runMutation(internal.domains.tasks.sync.failPull, {
        connectionId: args.connectionId,
        attemptId,
        ...describe(error),
      });
      return null;
    }
  },
});

// --- Push ---------------------------------------------------------------------------

async function perform(
  client: TaskProviderClient,
  item: ClaimItem,
): Promise<{ task?: ProviderTask; list?: ProviderTaskList }> {
  const request: PushRequest = item.request;
  switch (request.kind) {
    case "createList":
      return {
        list: await client.createList({
          name: request.name,
          color: request.color,
          idempotencyKey: item.idempotencyKey,
        }),
      };
    case "updateList":
      return {
        list: await client.updateList({
          listId: request.listId,
          name: request.name,
          color: request.color,
        }),
      };
    case "deleteList":
      await client.deleteList({ listId: request.listId });
      return {};
    case "createTask":
      return {
        task: await client.createTask({
          listId: request.listId,
          parentId: request.parentId,
          task: request.task,
          idempotencyKey: item.idempotencyKey,
        }),
      };
    case "updateTask":
      return {
        task:
          (await client.updateTask({
            taskId: request.taskId,
            listId: request.listId,
            moveToListId: request.moveToListId,
            patch: request.patch,
            idempotencyKey: item.idempotencyKey,
          })) ?? undefined,
      };
    case "deleteTask":
      await client.deleteTask({ taskId: request.taskId, listId: request.listId });
      return {};
  }
}

export const pushConnection = internalAction({
  args: { connectionId: v.id("taskConnections") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    let client: TaskProviderClient | null = null;
    try {
      for (let round = 0; round < MAX_PUSH_ROUNDS; round += 1) {
        const claim = await ctx.runMutation(internal.domains.tasks.sync.claimOutbox, {
          connectionId: args.connectionId,
        });
        if (!claim.active || claim.items.length === 0) break;
        if (!client) {
          const connection = await ctx.runQuery(internal.domains.tasks.sync.getConnection, {
            connectionId: args.connectionId,
          });
          if (!connection) return null;
          try {
            client = await clientFor(ctx, connection);
          } catch (error) {
            // No credential: every claimed row goes back with the error.
            for (const item of claim.items) {
              await ctx.runMutation(internal.domains.tasks.sync.settleOutbox, {
                outboxId: item.outboxId,
                generation: item.generation,
                request: item.request,
                outcome: { ok: false, ...describe(error) },
              });
            }
            break;
          }
        }
        let authFailed = false;
        for (const item of claim.items) {
          let outcome;
          try {
            const result = await perform(client, item);
            outcome = {
              ok: true as const,
              task: result.task ? toProviderTaskArg(result.task) : undefined,
              list: result.list ? toProviderTaskListArg(result.list) : undefined,
            };
          } catch (error) {
            const described = describe(error);
            authFailed ||= described.kind === "authentication";
            outcome = { ok: false as const, ...described };
          }
          await ctx.runMutation(internal.domains.tasks.sync.settleOutbox, {
            outboxId: item.outboxId,
            generation: item.generation,
            request: item.request,
            outcome,
          });
        }
        if (authFailed) break;
      }
    } finally {
      await ctx.runMutation(internal.domains.tasks.sync.finishPush, {
        connectionId: args.connectionId,
      });
    }
    return null;
  },
});
