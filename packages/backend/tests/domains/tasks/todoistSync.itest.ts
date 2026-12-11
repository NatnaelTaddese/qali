/**
 * The sync engine driving the real Todoist client against an in-memory
 * Todoist. The plugin is registered with auth "none" so no Better Auth grant
 * is needed; everything else (mapping, commands, echoes) is production code.
 */

import { allDayDueMs } from "@qali/domain/tasks";
import { convexTest } from "convex-test";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";

import { internal } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import { registerConnection } from "../../../convex/domains/tasks/connections";
import {
  createTaskCore,
  setTaskStatusCore,
  updateTaskCore,
} from "../../../convex/domains/tasks/mutations";
import { registerTaskProviderForTesting } from "../../../convex/integrations/tasks/registry";
import {
  TODOIST_CAPABILITIES,
  createTodoistClient,
} from "../../../convex/integrations/todoist/plugin";
import schema from "../../../convex/schema";
import { modules } from "../../testModules";
import { FakeTodoist } from "../../integrations/todoist/fakeTodoist";

const USER = "user_todoist";
let server = new FakeTodoist();
registerTaskProviderForTesting({
  id: "todoist-test",
  name: "Todoist (test)",
  capabilities: TODOIST_CAPABILITIES,
  auth: { kind: "none" },
  createClient: () => createTodoistClient(server.token, server.fetch),
});

const newTest = () => convexTest(schema, modules);
type T = ReturnType<typeof newTest>;

beforeEach(() => {
  server = new FakeTodoist();
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-09-28T12:00:00Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

async function connect() {
  const t = newTest();
  const { connectionId } = await t.run((ctx) =>
    registerConnection(ctx, { userId: USER, provider: "todoist-test", providerAccountId: "u1" }),
  );
  await settle(t);
  return { t, connectionId };
}

async function settle(t: T) {
  await t.finishAllScheduledFunctions(vi.runAllTimers);
}

async function pull(t: T, connectionId: Id<"taskConnections">) {
  await t.action(internal.domains.tasks.syncActions.pullConnection, { connectionId });
  await settle(t);
}

const rowFor = (t: T, remoteId: string) =>
  t.run((ctx) =>
    ctx.db
      .query("tasks")
      .withIndex("by_userId_and_remoteId", (q) => q.eq("userId", USER).eq("remoteId", remoteId))
      .unique(),
  );

const listFor = (t: T, remoteId: string) =>
  t.run((ctx) =>
    ctx.db
      .query("taskLists")
      .filter((q) => q.eq(q.field("remoteId"), remoteId))
      .unique(),
  );

describe("todoist sync", () => {
  test("imports projects, tasks, nested subtasks and repeats", async () => {
    const work = server.addProject("Work", { color: "green" });
    const parent = server.addItem(work, "Launch", { priority: 4, labels: ["Q4"] });
    const child = server.addItem(work, "Draft", { parent_id: parent });
    server.addItem(work, "Outline", { parent_id: child });
    server.addItem(work, "Stand-up", {
      due: { date: "2026-09-28T09:00:00", timezone: null, string: "every weekday at 9am", is_recurring: true, lang: "en" },
    });
    const { t } = await connect();

    const list = (await listFor(t, work))!;
    expect(list).toMatchObject({ name: "Work", color: "4", writable: true });
    const launch = (await rowFor(t, parent))!;
    expect(launch).toMatchObject({ title: "Launch", priority: 3, tags: ["q4"], subtaskCount: 2 });
    const standUp = (await t.run((ctx) =>
      ctx.db.query("tasks").filter((q) => q.eq(q.field("title"), "Stand-up")).unique(),
    ))!;
    expect(standUp).toMatchObject({
      recurrence: ["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"],
      dueAllDay: false,
      timeZone: "America/New_York",
      dueMs: Date.parse("2026-09-28T13:00:00Z"),
    });
    expect(await t.run((ctx) => ctx.db.query("taskOutbox").collect())).toHaveLength(0);
  });

  test("a task made in Qali is created in Todoist, then edited by command", async () => {
    const work = server.addProject("Work");
    const { t } = await connect();
    const list = (await listFor(t, work))!;
    const id = await t.run((ctx) =>
      createTaskCore(ctx, USER, {
        title: "Write brief",
        listId: list._id,
        priority: 2,
        due: { ms: allDayDueMs("2026-09-30"), allDay: true },
      }),
    );
    await settle(t);
    const row = (await t.run((ctx) => ctx.db.get(id)))!;
    const remote = server.items.get(row.remoteId!)!;
    expect(remote).toMatchObject({ content: "Write brief", priority: 3, project_id: work });
    expect(remote.due!.date).toBe("2026-09-30");

    await t.run((ctx) => updateTaskCore(ctx, USER, { taskId: id, title: "Write the brief" }));
    await t.run((ctx) => updateTaskCore(ctx, USER, { taskId: id, notes: "two pages" }));
    await settle(t);
    expect(server.items.get(row.remoteId!)).toMatchObject({
      content: "Write the brief",
      description: "two pages",
    });
    // The two edits went out as one item_update.
    expect(server.commands.filter((c) => c.type === "item_update")).toHaveLength(1);
  });

  test("changing a repeating task's date keeps its repeat in Todoist", async () => {
    const id = server.addItem(server.inboxId(), "Water", {
      due: { date: "2026-09-28", timezone: null, string: "every day", is_recurring: true, lang: "en" },
    });
    const { t } = await connect();
    const row = (await rowFor(t, id))!;
    await t.run((ctx) =>
      updateTaskCore(ctx, USER, { taskId: row._id, due: { ms: allDayDueMs("2026-10-02"), allDay: true } }),
    );
    await settle(t);
    expect(server.items.get(id)!.due).toMatchObject({
      date: "2026-10-02",
      is_recurring: true,
      string: "every day starting 2026-10-02",
    });
  });

  test("completing a repeating task lets Todoist advance it", async () => {
    const id = server.addItem(server.inboxId(), "Water", {
      due: { date: "2026-09-28", timezone: null, string: "every day", is_recurring: true, lang: "en" },
    });
    const { t } = await connect();
    const row = (await rowFor(t, id))!;
    await t.run((ctx) => setTaskStatusCore(ctx, USER, { taskId: row._id, completed: true }));
    await settle(t);
    expect(server.commands.map((c) => c.type)).toEqual(["item_close"]);
    expect(server.items.get(id)!.due!.date).toBe("2026-09-29");
    expect((await t.run((ctx) => ctx.db.get(row._id)))!).toMatchObject({
      status: "open",
      dueMs: allDayDueMs("2026-09-29"),
    });
  });

  test("deltas bring edits, completions and deletes; archived projects leave", async () => {
    const work = server.addProject("Work");
    const keep = server.addItem(work, "keep");
    const done = server.addItem(work, "done");
    const gone = server.addItem(work, "gone");
    const side = server.addProject("Side");
    server.addItem(side, "side task");
    const { t, connectionId } = await connect();

    server.touch(keep, { content: "kept" });
    server.touch(done, { checked: true, completed_at: "2026-09-28T11:00:00Z" });
    server.touch(gone, { is_deleted: true });
    server.touchProject(side, { is_archived: true });
    await pull(t, connectionId);

    expect((await rowFor(t, keep))!.title).toBe("kept");
    expect((await rowFor(t, done))!).toMatchObject({
      status: "completed",
      completedAt: Date.parse("2026-09-28T11:00:00Z"),
    });
    const goneRow = await t.run((ctx) =>
      ctx.db.query("tasks").filter((q) => q.eq(q.field("title"), "gone")).unique(),
    );
    expect(goneRow!.deletedAt).toBeDefined();
    expect(await listFor(t, side)).toBeNull();
    // The work list is untouched by a delta that doesn't mention it.
    expect((await listFor(t, work))!.deletedAt).toBeUndefined();
    expect(await t.run((ctx) => ctx.db.query("taskOutbox").collect())).toHaveLength(0);
  });

  test("a rejected sync token falls back to a full pass that keeps completed history", async () => {
    const work = server.addProject("Work");
    const done = server.addItem(work, "done");
    const vanish = server.addItem(work, "vanish");
    const { t, connectionId } = await connect();
    server.touch(done, { checked: true, completed_at: "2026-09-28T11:00:00Z" });
    await pull(t, connectionId);
    // Todoist forgets `vanish` without a tombstone and rejects our token.
    server.items.delete(vanish);
    server.rejectSyncToken = true;
    await pull(t, connectionId);

    const vanished = await t.run((ctx) =>
      ctx.db.query("tasks").filter((q) => q.eq(q.field("title"), "vanish")).unique(),
    );
    expect(vanished!.deletedAt).toBeDefined();
    // Completed tasks are missing from every full sync, but stay.
    const kept = (await rowFor(t, done))!;
    expect(kept.status).toBe("completed");
    expect(kept.deletedAt).toBeUndefined();
  });

  test("moving a parent between projects moves its subtasks once", async () => {
    const a = server.addProject("A");
    const b = server.addProject("B");
    const parent = server.addItem(a, "parent");
    const child = server.addItem(a, "child", { parent_id: parent });
    const { t } = await connect();
    const parentRow = (await rowFor(t, parent))!;
    const listB = (await listFor(t, b))!;
    await t.run((ctx) => updateTaskCore(ctx, USER, { taskId: parentRow._id, listId: listB._id }));
    await settle(t);
    expect(server.commands.filter((c) => c.type === "item_move").map((c) => c.args.id)).toEqual([parent]);
    expect(server.items.get(child)).toMatchObject({ project_id: b, parent_id: parent });
    expect((await rowFor(t, child))!.listId).toBe(listB._id);
  });
});
