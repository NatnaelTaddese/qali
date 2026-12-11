import { allDayDueMs } from "@qali/domain/tasks";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { internal } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { registerConnection } from "../../../convex/domains/tasks/connections";
import {
  createTaskCore,
  moveTaskCore,
  setTaskStatusCore,
  trashTaskCore,
  updateTaskCore,
} from "../../../convex/domains/tasks/mutations";
import { ProviderError } from "../../../convex/integrations/calendar/errors";
import { registerTaskProviderForTesting } from "../../../convex/integrations/tasks/registry";
import schema from "../../../convex/schema";
import { modules } from "../../testModules";
import { FakeTaskServer, fakePlugin } from "./fakeProvider";

const USER = "user_sync";
let server = new FakeTaskServer();
registerTaskProviderForTesting(fakePlugin("fake", () => server, "native"));
registerTaskProviderForTesting(fakePlugin("fakelist", () => server, "checklist"));

beforeEach(() => {
  server = new FakeTaskServer();
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

const newTest = () => convexTest(schema, modules);
type T = ReturnType<typeof newTest>;

async function connect(provider = "fake") {
  const t = newTest();
  const { connectionId } = await t.run((ctx) =>
    registerConnection(ctx, { userId: USER, provider, providerAccountId: "acct" }),
  );
  return { t, connectionId };
}

async function settle(t: T) {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

async function pull(t: T, connectionId: Id<"taskConnections">) {
  await t.action(internal.domains.tasks.syncActions.pullConnection, { connectionId });
}

async function rowFor(t: T, remoteId: string) {
  return await t.run((ctx) =>
    ctx.db
      .query("tasks")
      .withIndex("by_userId_and_remoteId", (q) => q.eq("userId", USER).eq("remoteId", remoteId))
      .unique(),
  );
}

async function listFor(t: T, remoteId: string) {
  return (await t.run((ctx) =>
    ctx.db
      .query("taskLists")
      .filter((q) => q.eq(q.field("remoteId"), remoteId))
      .unique(),
  ))!;
}

async function outbox(t: T) {
  return await t.run((ctx) => ctx.db.query("taskOutbox").collect());
}

describe("task sync", () => {
  test("the first pull imports lists, tasks and native subtasks across pages", async () => {
    const work = server.addList("Work");
    const parent = server.put({ listId: work, title: "Launch", completed: false, priority: 3 });
    server.put({ listId: work, parentId: parent.id, title: "Write notes", completed: false });
    server.put({ listId: work, title: "Done thing", completed: true, completedAtMs: 1 });
    const { t } = await connect();
    await settle(t);

    const list = await listFor(t, work);
    expect(list.name).toBe("Work");
    const launch = (await rowFor(t, parent.id))!;
    expect(launch).toMatchObject({ title: "Launch", priority: 3, listId: list._id, subtaskCount: 1 });
    const sub = (await t.run((ctx) =>
      ctx.db.query("tasks").filter((q) => q.eq(q.field("title"), "Write notes")).unique(),
    ))!;
    expect(sub.parentTaskId).toBe(launch._id);
    // A pull never queues pushes.
    expect(await outbox(t)).toHaveLength(0);
    expect(server.calledWith("pull").length).toBeGreaterThan(1);
  });

  test("edits coalesce into one push; manual order never leaves Qali", async () => {
    const work = server.addList("Work");
    const a = server.put({ listId: work, title: "a", completed: false });
    const b = server.put({ listId: work, title: "b", completed: false });
    const { t } = await connect();
    await settle(t);
    const rowA = (await rowFor(t, a.id))!;
    const rowB = (await rowFor(t, b.id))!;

    await t.run((ctx) => updateTaskCore(ctx, USER, { taskId: rowA._id, title: "a1" }));
    await t.run((ctx) => updateTaskCore(ctx, USER, { taskId: rowA._id, title: "a2", priority: 2 }));
    await t.run((ctx) =>
      moveTaskCore(ctx, USER, { taskId: rowB._id, prevTaskId: null, nextTaskId: rowA._id }),
    );
    const queued = await outbox(t);
    expect(queued).toHaveLength(1);
    expect(new Set(queued[0]!.dirty)).toEqual(new Set(["title", "priority"]));

    await settle(t);
    const updates = server.calledWith("updateTask") as { patch: Record<string, unknown> }[];
    expect(updates).toHaveLength(1);
    expect(updates[0]!.patch).toEqual({ title: "a2", priority: 2 });
    expect(server.tasks.get(a.id)!.title).toBe("a2");
    expect(await outbox(t)).toHaveLength(0);
  });

  test("a new task and its subtask are created in order, then linked", async () => {
    const work = server.addList("Work");
    const { t } = await connect();
    await settle(t);
    const list = await listFor(t, work);
    const parent = await t.run((ctx) => createTaskCore(ctx, USER, { title: "p", listId: list._id }));
    await t.run((ctx) => createTaskCore(ctx, USER, { title: "c", parentTaskId: parent }));
    await settle(t);

    const creates = server.calledWith("createTask") as { parentId?: string; task: { title: string } }[];
    expect(creates.map((c) => c.task.title)).toEqual(["p", "c"]);
    const p = (await t.run((ctx) => ctx.db.get(parent)))!;
    expect(p.remoteId).toBeDefined();
    expect(creates[1]!.parentId).toBe(p.remoteId);
  });

  test("a provider change is applied without being pushed back", async () => {
    const work = server.addList("Work");
    const a = server.put({ listId: work, title: "a", completed: false });
    const { t, connectionId } = await connect();
    await settle(t);
    server.change(a.id, { title: "renamed upstream", notes: "from the app" });
    await pull(t, connectionId);
    expect((await rowFor(t, a.id))!).toMatchObject({ title: "renamed upstream", notes: "from the app" });
    expect(await outbox(t)).toHaveLength(0);
  });

  test("a field edited locally and not yet pushed wins over the pull", async () => {
    const work = server.addList("Work");
    const a = server.put({ listId: work, title: "a", completed: false });
    const { t, connectionId } = await connect();
    await settle(t);
    const row = (await rowFor(t, a.id))!;
    // Local edit queued (pushes not run yet), then the provider changes both.
    await t.run((ctx) => updateTaskCore(ctx, USER, { taskId: row._id, title: "mine" }));
    server.change(a.id, { title: "theirs", notes: "their note" });
    await pull(t, connectionId);
    expect((await rowFor(t, a.id))!).toMatchObject({ title: "mine", notes: "their note" });
    await settle(t);
    expect(server.tasks.get(a.id)!.title).toBe("mine");
  });

  test("trash pushes a delete; a provider tombstone trashes locally", async () => {
    const work = server.addList("Work");
    const a = server.put({ listId: work, title: "a", completed: false });
    const b = server.put({ listId: work, title: "b", completed: false });
    const { t, connectionId } = await connect();
    await settle(t);
    const rowA = (await rowFor(t, a.id))!;
    await t.run((ctx) => trashTaskCore(ctx, USER, { taskId: rowA._id }));
    await settle(t);
    expect(server.tasks.get(a.id)!.deleted).toBe(true);
    expect((await t.run((ctx) => ctx.db.get(rowA._id)))!.remoteId).toBeUndefined();

    const rowB = (await rowFor(t, b.id))!;
    server.change(b.id, { deleted: true });
    await pull(t, connectionId);
    expect((await t.run((ctx) => ctx.db.get(rowB._id)))!.deletedAt).toBeDefined();
    expect(await outbox(t)).toHaveLength(0);
  });

  test("completing a repeating task sends a completion and takes the provider's next date", async () => {
    const work = server.addList("Work");
    const day = allDayDueMs("2026-09-28");
    const a = server.put({
      listId: work,
      title: "stand-up",
      completed: false,
      due: { ms: day, allDay: true },
      recurrence: ["RRULE:FREQ=DAILY"],
      timeZone: "UTC",
    });
    vi.setSystemTime(new Date("2026-09-28T12:00:00Z"));
    const { t } = await connect();
    await settle(t);
    const row = (await rowFor(t, a.id))!;
    const record = await t.run((ctx) => setTaskStatusCore(ctx, USER, { taskId: row._id, completed: true }));
    await settle(t);

    const updates = server.calledWith("updateTask") as { patch: Record<string, unknown> }[];
    expect(updates.map((u) => u.patch)).toEqual([{ completed: true }]);
    const live = (await t.run((ctx) => ctx.db.get(row._id)))!;
    expect(live).toMatchObject({ status: "open", dueMs: day + 86_400_000 });
    // The history record is Qali's own and never reached the provider.
    expect((await t.run((ctx) => ctx.db.get(record!)))!.remoteId).toBeUndefined();
    expect(server.calledWith("createTask")).toHaveLength(0);
  });

  test("an expired cursor triggers a full pass that sweeps out silent deletes", async () => {
    const work = server.addList("Work");
    const a = server.put({ listId: work, title: "a", completed: false });
    const b = server.put({ listId: work, title: "b", completed: false });
    const { t, connectionId } = await connect();
    await settle(t);
    const rowA = (await rowFor(t, a.id))!;
    // The provider forgets `a` entirely: no tombstone will ever arrive.
    server.tasks.delete(a.id);
    server.change(b.id, { title: "b2" });
    server.expireCursor = true;
    await pull(t, connectionId);
    await settle(t);
    expect((await t.run((ctx) => ctx.db.get(rowA._id)))!.deletedAt).toBeDefined();
    expect((await rowFor(t, b.id))!.title).toBe("b2");
  });

  test("repeated authentication failures take the connection out of sync", async () => {
    server.addList("Work");
    const { t, connectionId } = await connect();
    await settle(t);
    for (let i = 0; i < 3; i += 1) {
      server.failNext = new ProviderError("authentication", "token revoked");
      await pull(t, connectionId);
      // Let the lease lapse so the next pull may start.
      vi.advanceTimersByTime(60 * 60_000);
    }
    const connection = (await t.run((ctx) => ctx.db.get(connectionId)))!;
    expect(connection.status).toBe("error");
  });

  test("a burst of webhooks schedules one pull, which picks up the change", async () => {
    const { t, connectionId } = await connect();
    await settle(t);
    const work = server.addList("Inbox");
    const fromTodoist = server.put({ listId: work, title: "From Todoist", completed: false });

    const note = () =>
      t.mutation(internal.domains.tasks.sync.noteRemoteChange, { provider: "fake", providerAccountId: "acct" });
    expect(await note()).toBe(1);
    expect(await note()).toBe(0);
    expect(await note()).toBe(0);
    // Another account, or another provider, is not this connection.
    expect(
      await t.mutation(internal.domains.tasks.sync.noteRemoteChange, { provider: "fake", providerAccountId: "other" }),
    ).toBe(0);
    expect(
      await t.mutation(internal.domains.tasks.sync.noteRemoteChange, { provider: "fakelist", providerAccountId: "acct" }),
    ).toBe(0);

    await settle(t);
    expect((await rowFor(t, fromTodoist.id))?.title).toBe("From Todoist");
    const state = await t.run((ctx) =>
      ctx.db
        .query("taskConnectionSync")
        .withIndex("by_connectionId", (q) => q.eq("connectionId", connectionId))
        .unique(),
    );
    expect(state?.webhookPullAt).toBeUndefined();
    // The next delivery schedules a new pull.
    expect(await note()).toBe(1);
  });

  test("once webhooks arrive, the background pull drops to the backup interval", async () => {
    const { t, connectionId } = await connect();
    await settle(t);
    const nextDue = async () =>
      (await t.run((ctx) =>
        ctx.db
          .query("taskConnectionSync")
          .withIndex("by_connectionId", (q) => q.eq("connectionId", connectionId))
          .unique(),
      ))!.nextSyncDueAt - Date.now();
    expect(await nextDue()).toBeLessThan(11 * 60_000);

    await t.mutation(internal.domains.tasks.sync.noteRemoteChange, { provider: "fake", providerAccountId: "acct" });
    await settle(t);
    expect(await nextDue()).toBeGreaterThan(2 * 60 * 60_000);

    // A week without deliveries: webhooks may be broken, so poll normally.
    vi.setSystemTime(Date.now() + 8 * 24 * 60 * 60_000);
    await pull(t, connectionId);
    expect(await nextDue()).toBeLessThan(11 * 60_000);
  });

  test("checklist providers get subtasks inside the parent's update", async () => {
    const work = server.addList("Work");
    const a = server.put({ listId: work, title: "pack", completed: false, checklist: [] });
    const { t } = await connect("fakelist");
    await settle(t);
    const row = (await rowFor(t, a.id))!;
    await t.run((ctx) => createTaskCore(ctx, USER, { title: "socks", parentTaskId: row._id }));
    await t.run((ctx) => createTaskCore(ctx, USER, { title: "shoes", parentTaskId: row._id }));
    await settle(t);

    expect(server.calledWith("createTask")).toHaveLength(0);
    const items = server.tasks.get(a.id)!.checklist!;
    expect(items.map((i) => i.title)).toEqual(["socks", "shoes"]);
    const subs = await t.run((ctx) =>
      ctx.db
        .query("tasks")
        .withIndex("by_parentTaskId_and_deletedAt_and_sortKey", (q) =>
          q.eq("parentTaskId", row._id).eq("deletedAt", undefined),
        )
        .collect(),
    );
    expect(subs.map((s) => s.remoteId)).toEqual(items.map((i) => i.id));
  });

  test("disconnecting removes everything the connection synced", async () => {
    const work = server.addList("Work");
    server.put({ listId: work, title: "a", completed: false, tags: ["x"] });
    const { t, connectionId } = await connect();
    await settle(t);
    await t.run((ctx) => createTaskCore(ctx, USER, { title: "mine" }));
    await t.mutation(internal.domains.tasks.connections.beginDisconnect, { userId: USER, connectionId });
    await settle(t);
    const left = await t.run(async (ctx) => ({
      connections: (await ctx.db.query("taskConnections").collect()).length,
      lists: (await ctx.db.query("taskLists").collect()).map((l) => l.name),
      tasks: (await ctx.db.query("tasks").collect()).map((r) => r.title),
      tags: (await ctx.db.query("taskTagStats").collect()).length,
    }));
    expect(left).toEqual({ connections: 0, lists: ["Inbox"], tasks: ["mine"], tags: 0 });
  });
});
