import { allDayDueMs } from "@qali/domain/tasks";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";

import { internal } from "../../../convex/_generated/api";
import type { Id } from "../../../convex/_generated/dataModel";
import {
  createListCore,
  createTaskCore,
  deleteListCore,
  moveTaskCore,
  restoreTaskCore,
  setTaskStatusCore,
  trashTaskCore,
  updateTaskCore,
} from "../../../convex/domains/tasks/mutations";
import { listTasksForUser } from "../../../convex/domains/tasks/queries";
import schema from "../../../convex/schema";
import { modules } from "../../testModules";

const USER = "user_tasks";

function setup() {
  return convexTest(schema, modules);
}

afterEach(() => {
  vi.useRealTimers();
});

describe("local tasks", () => {
  test("creates into a lazily made Inbox, newest on top", async () => {
    const t = setup();
    const a = await t.run((ctx) => createTaskCore(ctx, USER, { title: "first" }));
    const b = await t.run((ctx) => createTaskCore(ctx, USER, { title: "second" }));
    const rows = await t.run((ctx) =>
      listTasksForUser(ctx, USER, { kind: "list", listId: "inbox" }),
    );
    expect(rows.map((r) => r._id)).toEqual([b, a]);
    const lists = await t.run((ctx) =>
      ctx.db
        .query("taskLists")
        .withIndex("by_userId_and_sortKey", (q) => q.eq("userId", USER))
        .collect(),
    );
    expect(lists.filter((l) => l.isInbox)).toHaveLength(1);
  });

  test("subtask counters move by delta through complete, trash and restore", async () => {
    const t = setup();
    const parent = await t.run((ctx) => createTaskCore(ctx, USER, { title: "trip" }));
    const subs: Id<"tasks">[] = [];
    for (const title of ["passport", "tickets", "bag"]) {
      subs.push(await t.run((ctx) => createTaskCore(ctx, USER, { title, parentTaskId: parent })));
    }
    const counts = () =>
      t.run(async (ctx) => {
        const row = (await ctx.db.get(parent))!;
        return [row.subtaskCount, row.subtaskDoneCount];
      });
    expect(await counts()).toEqual([3, 0]);
    await t.run((ctx) => setTaskStatusCore(ctx, USER, { taskId: subs[0]!, completed: true }));
    expect(await counts()).toEqual([3, 1]);
    await t.run((ctx) => trashTaskCore(ctx, USER, { taskId: subs[1]! }));
    expect(await counts()).toEqual([2, 1]);
    await t.run((ctx) => restoreTaskCore(ctx, USER, { taskId: subs[1]! }));
    expect(await counts()).toEqual([3, 1]);

    // Trashing the parent takes its subtasks along; restoring brings back
    // exactly those, with the counters intact.
    await t.run((ctx) => trashTaskCore(ctx, USER, { taskId: parent }));
    const trash = await t.run((ctx) => listTasksForUser(ctx, USER, { kind: "trash" }));
    expect(trash.map((r) => r._id)).toEqual([parent]);
    await t.run((ctx) => restoreTaskCore(ctx, USER, { taskId: parent }));
    expect(await counts()).toEqual([3, 1]);
    const live = await t.run((ctx) =>
      ctx.db
        .query("tasks")
        .withIndex("by_parentTaskId_and_deletedAt_and_sortKey", (q) =>
          q.eq("parentTaskId", parent).eq("deletedAt", undefined),
        )
        .collect(),
    );
    expect(live).toHaveLength(3);
  });

  test("trashed rows never use up a list's read budget", async () => {
    const t = setup();
    const keep = await t.run((ctx) => createTaskCore(ctx, USER, { title: "keep" }));
    for (let i = 0; i < 5; i += 1) {
      const id = await t.run((ctx) => createTaskCore(ctx, USER, { title: `gone ${i}` }));
      await t.run((ctx) => trashTaskCore(ctx, USER, { taskId: id }));
    }
    const rows = await t.run((ctx) =>
      listTasksForUser(ctx, USER, { kind: "list", listId: "inbox" }),
    );
    expect(rows.map((r) => r._id)).toEqual([keep]);
  });

  test("the tag index follows tags and open-ness", async () => {
    const t = setup();
    const a = await t.run((ctx) => createTaskCore(ctx, USER, { title: "a", tags: ["#Work", "home"] }));
    await t.run((ctx) => createTaskCore(ctx, USER, { title: "b", tags: ["work"] }));
    const stats = () =>
      t.run(async (ctx) =>
        Object.fromEntries(
          (
            await ctx.db
              .query("taskTagStats")
              .withIndex("by_userId_and_tag", (q) => q.eq("userId", USER))
              .collect()
          ).map((s) => [s.tag, s.openCount]),
        ),
      );
    expect(await stats()).toEqual({ work: 2, home: 1 });
    await t.run((ctx) => setTaskStatusCore(ctx, USER, { taskId: a, completed: true }));
    expect(await stats()).toEqual({ work: 1 });
    await t.run((ctx) => setTaskStatusCore(ctx, USER, { taskId: a, completed: false }));
    await t.run((ctx) => updateTaskCore(ctx, USER, { taskId: a, tags: ["home"] }));
    expect(await stats()).toEqual({ work: 1, home: 1 });
    const tagged = await t.run((ctx) => listTasksForUser(ctx, USER, { kind: "tag", tag: "home" }));
    expect(tagged.map((r) => r._id)).toEqual([a]);
  });

  test("a recurring task advances in place and leaves a history record", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-09-28T12:00:00Z"));
    const t = setup();
    const id = await t.run((ctx) =>
      createTaskCore(ctx, USER, {
        title: "water plants",
        due: { ms: allDayDueMs("2026-09-28"), allDay: true },
        recurrence: ["RRULE:FREQ=DAILY"],
        timeZone: "UTC",
      }),
    );
    const sub = await t.run((ctx) => createTaskCore(ctx, USER, { title: "fern", parentTaskId: id }));
    await t.run((ctx) => setTaskStatusCore(ctx, USER, { taskId: sub, completed: true }));

    vi.setSystemTime(new Date("2026-09-28T13:00:00Z"));
    const record = await t.run((ctx) => setTaskStatusCore(ctx, USER, { taskId: id, completed: true }));
    expect(record).not.toBeNull();
    const [live, history, fern] = await t.run(async (ctx) => [
      (await ctx.db.get(id))!,
      (await ctx.db.get(record!))!,
      (await ctx.db.get(sub))!,
    ]);
    expect(live.status).toBe("open");
    expect(live.dueMs).toBe(allDayDueMs("2026-09-29"));
    expect(history).toMatchObject({ status: "completed", occurrenceOf: id, dueMs: allDayDueMs("2026-09-28") });
    expect(fern.status).toBe("open");

    // Reopening the record right away steps the live task back.
    await t.run((ctx) => setTaskStatusCore(ctx, USER, { taskId: record!, completed: false }));
    const back = await t.run(async (ctx) => [(await ctx.db.get(id))!, await ctx.db.get(record!)] as const);
    expect(back[0].dueMs).toBe(allDayDueMs("2026-09-28"));
    expect(back[1]).toBeNull();
  });

  test("the plan view keeps today's tasks even behind a long overdue backlog", async () => {
    const t = setup();
    const today = allDayDueMs("2026-09-28");
    const due = await t.run((ctx) =>
      createTaskCore(ctx, USER, { title: "today", due: { ms: today, allDay: true } }),
    );
    for (let i = 1; i <= 5; i += 1) {
      await t.run((ctx) =>
        createTaskCore(ctx, USER, {
          title: `old ${i}`,
          due: { ms: allDayDueMs("2025-01-01") + i * 86_400_000, allDay: true },
        }),
      );
    }
    const rows = await t.run((ctx) =>
      listTasksForUser(ctx, USER, { kind: "plan", fromMs: today, toMs: today + 86_400_000 }),
    );
    expect(rows.map((r) => r._id)).toContain(due);
    expect(rows).toHaveLength(6);
  });

  test("moving between lists carries subtasks; reorder stays in place", async () => {
    const t = setup();
    const work = await t.run((ctx) => createListCore(ctx, USER, { name: "Work" }));
    const a = await t.run((ctx) => createTaskCore(ctx, USER, { title: "a" }));
    const b = await t.run((ctx) => createTaskCore(ctx, USER, { title: "b" }));
    const sub = await t.run((ctx) => createTaskCore(ctx, USER, { title: "a.1", parentTaskId: a }));
    // Inbox is [b, a]; drop a above b.
    await t.run((ctx) => moveTaskCore(ctx, USER, { taskId: a, prevTaskId: null, nextTaskId: b }));
    const inbox = await t.run((ctx) => listTasksForUser(ctx, USER, { kind: "list", listId: "inbox" }));
    expect(inbox.map((r) => r._id)).toEqual([a, b]);

    await t.run((ctx) => updateTaskCore(ctx, USER, { taskId: a, listId: work }));
    const moved = await t.run(async (ctx) => (await ctx.db.get(sub))!.listId);
    expect(moved).toBe(work);
  });

  test("a reorder can order a task against another list's tasks", async () => {
    const t = setup();
    const work = await t.run((ctx) => createListCore(ctx, USER, { name: "Work" }));
    const inboxTask = await t.run((ctx) => createTaskCore(ctx, USER, { title: "inbox" }));
    const first = await t.run((ctx) => createTaskCore(ctx, USER, { title: "first", listId: work }));
    const second = await t.run((ctx) => createTaskCore(ctx, USER, { title: "second", listId: work }));
    const key = (id: typeof first) => t.run(async (ctx) => (await ctx.db.get(id))!.sortKey);
    // A mixed view shows [second, first]; the Inbox task is dropped between them.
    await t.run((ctx) =>
      moveTaskCore(ctx, USER, { taskId: inboxTask, prevTaskId: second, nextTaskId: first }),
    );
    const [k, lo, hi] = [await key(inboxTask), await key(second), await key(first)];
    expect(lo < k && k < hi).toBe(true);
    expect(await t.run(async (ctx) => (await ctx.db.get(inboxTask))!.listId)).not.toBe(work);

  });

  test("deleting a list drains its tasks into the Inbox in batches", async () => {
    vi.useFakeTimers();
    const t = setup();
    const list = await t.run((ctx) => createListCore(ctx, USER, { name: "Errands" }));
    const ids: Id<"tasks">[] = [];
    for (let i = 0; i < 12; i += 1) {
      ids.push(await t.run((ctx) => createTaskCore(ctx, USER, { title: `t${i}`, listId: list })));
    }
    await t.run((ctx) => createTaskCore(ctx, USER, { title: "sub", parentTaskId: ids[0]! }));
    await t.run((ctx) => trashTaskCore(ctx, USER, { taskId: ids[1]! }));
    await t.run((ctx) => deleteListCore(ctx, USER, { listId: list, tasks: "moveToInbox" }));
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    const inbox = await t.run((ctx) => listTasksForUser(ctx, USER, { kind: "list", listId: "inbox" }));
    expect(inbox).toHaveLength(11);
    const gone = await t.run(async (ctx) => [await ctx.db.get(list), await ctx.db.get(ids[1]!)]);
    expect(gone).toEqual([null, null]);
  });

  test("refuses fields the list can't hold and inconsistent rows", async () => {
    const t = setup();
    await expect(
      t.run((ctx) => createTaskCore(ctx, USER, { title: "x", recurrence: ["RRULE:FREQ=DAILY"] })),
    ).rejects.toThrow("needs a due date");
    await expect(
      t.run((ctx) => createTaskCore(ctx, USER, { title: "x", priority: 7 })),
    ).rejects.toThrow("Invalid priority");
  });

  test("the purge drains every task table for a deleted account", async () => {
    vi.useFakeTimers();
    const t = setup();
    const a = await t.run((ctx) => createTaskCore(ctx, USER, { title: "a", tags: ["x"] }));
    await t.run((ctx) => createTaskCore(ctx, USER, { title: "a.1", parentTaskId: a }));
    await t.mutation(internal.jobs.maintenance.purgeUserData, { userId: USER });
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    const left = await t.run(async (ctx) => ({
      tasks: (await ctx.db.query("tasks").collect()).length,
      lists: (await ctx.db.query("taskLists").collect()).length,
      tags: (await ctx.db.query("taskTagEntries").collect()).length,
      stats: (await ctx.db.query("taskTagStats").collect()).length,
    }));
    expect(left).toEqual({ tasks: 0, lists: 0, tags: 0, stats: 0 });
  });
});
