/**
 * Connected to-do apps, at `api.domains.tasks.connections.*`.
 *
 * Linking works like the calendar's: the OAuth round trip (Better Auth
 * genericOAuth, configured per plugin) only writes Better Auth's account row;
 * `connectTaskAccounts`, called when the app returns from the link, turns any
 * account a plugin recognises into a `taskConnections` row and starts its
 * first pull.
 */

import { v } from "convex/values";

import { internal } from "../../_generated/api";
import type { Id } from "../../_generated/dataModel";
import {
  action,
  internalMutation,
  mutation,
  query,
  type MutationCtx,
} from "../../_generated/server";
import { authComponent, canLinkOAuthProvider, createAuth } from "../../auth";
import { listTaskProviders } from "../../integrations/tasks/registry";
import { fail } from "./model";
import { destroyTask } from "./operations";
import { TaskWriter } from "./writer";

export async function registerConnection(
  ctx: MutationCtx,
  args: {
    userId: string;
    provider: string;
    providerAccountId?: string;
    displayName?: string;
    credentialRef?: string;
  },
): Promise<{ connectionId: Id<"taskConnections">; created: boolean }> {
  const existing = (
    await ctx.db
      .query("taskConnections")
      .withIndex("by_userId_and_provider", (q) =>
        q.eq("userId", args.userId).eq("provider", args.provider),
      )
      .take(20)
  ).find((row) => row.providerAccountId === args.providerAccountId);
  const now = Date.now();
  if (existing) {
    if (existing.status !== "active") {
      // Re-linking a paused or failed account brings it back.
      await ctx.db.patch(existing._id, {
        status: "active",
        lastError: undefined,
        credentialRef: args.credentialRef ?? existing.credentialRef,
        updatedAt: now,
      });
      await requestPull(ctx, existing._id);
    }
    return { connectionId: existing._id, created: false };
  }
  const connectionId = await ctx.db.insert("taskConnections", {
    userId: args.userId,
    provider: args.provider,
    providerAccountId: args.providerAccountId,
    displayName: args.displayName,
    credentialRef: args.credentialRef,
    status: "active",
    createdAt: now,
    updatedAt: now,
  });
  await ctx.db.insert("taskConnectionSync", {
    connectionId,
    userId: args.userId,
    generation: 0,
    nextSyncDueAt: now,
  });
  await requestPull(ctx, connectionId);
  return { connectionId, created: true };
}

async function requestPull(ctx: MutationCtx, connectionId: Id<"taskConnections">): Promise<void> {
  const state = await ctx.db
    .query("taskConnectionSync")
    .withIndex("by_connectionId", (q) => q.eq("connectionId", connectionId))
    .unique();
  if (!state) return;
  await ctx.db.patch(state._id, { nextSyncDueAt: Date.now() });
  if ((state.leaseExpiresAt ?? 0) <= Date.now()) {
    await ctx.scheduler.runAfter(0, internal.domains.tasks.syncActions.pullConnection, {
      connectionId,
    });
  }
}

export const registerTaskConnection = internalMutation({
  args: {
    userId: v.string(),
    provider: v.string(),
    providerAccountId: v.optional(v.string()),
    displayName: v.optional(v.string()),
    credentialRef: v.optional(v.string()),
  },
  returns: v.object({ connectionId: v.id("taskConnections"), created: v.boolean() }),
  handler: async (ctx, args) => await registerConnection(ctx, args),
});

/** Called when the app returns from linking a to-do app account. */
export const connectTaskAccounts = action({
  args: {},
  returns: v.object({ created: v.number() }),
  handler: async (ctx): Promise<{ created: number }> => {
    const user = await authComponent.safeGetAuthUser(ctx);
    if (!user) throw new Error("Not authenticated");
    const byAuthProvider = new Map<string, string>();
    for (const plugin of listTaskProviders()) {
      if (plugin.auth.kind === "betterAuth") byAuthProvider.set(plugin.auth.providerId, plugin.id);
    }
    if (byAuthProvider.size === 0) return { created: 0 };
    const headers = await authComponent.getHeaders(ctx);
    const accounts = await createAuth(ctx).api.listUserAccounts({ headers });
    let created = 0;
    for (const account of accounts) {
      const provider = byAuthProvider.get(account.providerId);
      if (!provider) continue;
      const result: { created: boolean } = await ctx.runMutation(
        internal.domains.tasks.connections.registerTaskConnection,
        {
          userId: user._id,
          provider,
          providerAccountId: account.accountId,
          credentialRef: account.accountId,
        },
      );
      if (result.created) created += 1;
    }
    return { created };
  },
});

const connectionView = v.object({
  _id: v.id("taskConnections"),
  provider: v.string(),
  providerName: v.string(),
  displayName: v.optional(v.string()),
  status: v.union(v.literal("active"), v.literal("paused"), v.literal("error")),
  lastError: v.optional(v.string()),
  lastSyncAt: v.optional(v.number()),
});

/** The user's connected to-do apps, for settings. */
export const listConnections = query({
  args: {},
  returns: v.array(connectionView),
  handler: async (ctx) => {
    const user = await authComponent.safeGetAuthUser(ctx);
    if (!user) return [];
    const rows = await ctx.db
      .query("taskConnections")
      .withIndex("by_userId", (q) => q.eq("userId", user._id))
      .take(50);
    const names = new Map(listTaskProviders().map((p) => [p.id, p.name]));
    const out = [];
    for (const row of rows) {
      const state = await ctx.db
        .query("taskConnectionSync")
        .withIndex("by_connectionId", (q) => q.eq("connectionId", row._id))
        .unique();
      out.push({
        _id: row._id,
        provider: row.provider,
        providerName: names.get(row.provider) ?? row.provider,
        displayName: row.displayName,
        status: row.status,
        lastError: row.lastError,
        lastSyncAt: state?.lastSyncAt,
      });
    }
    return out;
  },
});

/** The plugins that can be connected, for the "connect an app" menu.
 * `connectable` is false where the deployment lacks the plugin's OAuth
 * credentials, so the app can say so rather than open a link that fails. */
export const listProviders = query({
  args: {},
  returns: v.array(v.object({ id: v.string(), name: v.string(), connectable: v.boolean() })),
  handler: async () =>
    listTaskProviders().map((p) => ({
      id: p.id,
      name: p.name,
      connectable: p.auth.kind !== "betterAuth" || canLinkOAuthProvider(p.auth.providerId),
    })),
});

/** Pull now (the "sync" button, or the app regaining focus). */
export const syncConnection = mutation({
  args: { connectionId: v.id("taskConnections") },
  returns: v.null(),
  handler: async (ctx, args) => {
    const user = await authComponent.safeGetAuthUser(ctx);
    const connection = await ctx.db.get(args.connectionId);
    if (!user || !connection || connection.userId !== user._id) fail("Account not found");
    if (connection.status === "active") await requestPull(ctx, connection._id);
    return null;
  },
});

/** Take a connection out of sync and queue the purge of what it synced.
 * Returns what the caller needs to unlink the grant, or null when the
 * connection isn't the caller's. */
export const beginDisconnect = internalMutation({
  args: { userId: v.string(), connectionId: v.id("taskConnections") },
  returns: v.union(
    v.null(),
    v.object({ provider: v.string(), credentialRef: v.optional(v.string()) }),
  ),
  handler: async (ctx, args) => {
    const connection = await ctx.db.get(args.connectionId);
    if (!connection || connection.userId !== args.userId) return null;
    await ctx.db.patch(connection._id, { status: "paused", updatedAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.domains.tasks.connections.purgeTaskConnection, {
      connectionId: connection._id,
    });
    return { provider: connection.provider, credentialRef: connection.credentialRef };
  },
});

/** Disconnect an app: its lists and tasks leave Qali (the provider keeps
 * them) and the Better Auth grant is unlinked, so `connectTaskAccounts`
 * can't bring the connection back. The purge runs in the background in
 * batches; the lists disappear at once. */
export const disconnectConnection = action({
  args: { connectionId: v.id("taskConnections") },
  returns: v.null(),
  handler: async (ctx, args): Promise<null> => {
    const user = await authComponent.safeGetAuthUser(ctx);
    if (!user) throw new Error("Not authenticated");
    const result: { provider: string; credentialRef?: string } | null = await ctx.runMutation(
      internal.domains.tasks.connections.beginDisconnect,
      { userId: user._id, connectionId: args.connectionId },
    );
    if (!result) throw new Error("Account not found");
    const plugin = listTaskProviders().find((p) => p.id === result.provider);
    if (plugin?.auth.kind === "betterAuth" && result.credentialRef) {
      try {
        await createAuth(ctx).api.unlinkAccount({
          headers: await authComponent.getHeaders(ctx),
          body: { providerId: plugin.auth.providerId, accountId: result.credentialRef },
        });
      } catch (error) {
        // The connection is already out of sync and being purged; a grant
        // left behind only means a later "connect" finds it again.
        console.warn("Task account unlink failed:", error instanceof Error ? error.message : error);
      }
    }
    return null;
  },
});

const PURGE_ROWS = 300;

/** Remove everything a connection synced, then the connection. Batched and
 * self-rescheduling; safe to re-run. */
export const purgeTaskConnection = internalMutation({
  args: { connectionId: v.id("taskConnections") },
  returns: v.object({ done: v.boolean() }),
  handler: async (ctx, args) => {
    const again = async () => {
      await ctx.scheduler.runAfter(0, internal.domains.tasks.connections.purgeTaskConnection, args);
      return { done: false };
    };
    const now = Date.now();
    // Queued pushes are moot.
    const outbox = await ctx.db
      .query("taskOutbox")
      .withIndex("by_connectionId_and_status_and_nextAttemptAt", (q) =>
        q.eq("connectionId", args.connectionId),
      )
      .take(PURGE_ROWS);
    for (const row of outbox) await ctx.db.delete(row._id);
    if (outbox.length === PURGE_ROWS) return await again();

    // Hide every list first, then drain them one by one.
    const lists = await ctx.db
      .query("taskLists")
      .withIndex("by_connectionId_and_remoteId", (q) => q.eq("connectionId", args.connectionId))
      .take(400);
    const w = new TaskWriter(ctx, "sync");
    let touched = 0;
    for (const list of lists) {
      if (list.deletedAt === undefined) await ctx.db.patch(list._id, { deletedAt: now });
    }
    for (const list of lists) {
      for (;;) {
        const rows = await ctx.db
          .query("tasks")
          .withIndex("by_listId_and_remoteId", (q) => q.eq("listId", list._id))
          .take(20);
        if (rows.length === 0) break;
        for (const row of rows) {
          touched += row.parentTaskId ? (await w.remove(row), 1) : await destroyTask(w, row);
        }
        if (touched > PURGE_ROWS) return await again();
      }
      await ctx.db.delete(list._id);
    }
    if (lists.length === 400) return await again();

    const state = await ctx.db
      .query("taskConnectionSync")
      .withIndex("by_connectionId", (q) => q.eq("connectionId", args.connectionId))
      .unique();
    if (state) await ctx.db.delete(state._id);
    const connection = await ctx.db.get(args.connectionId);
    if (connection) await ctx.db.delete(connection._id);
    return { done: true };
  },
});
