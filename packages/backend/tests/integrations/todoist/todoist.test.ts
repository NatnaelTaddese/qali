// @ts-expect-error Bun supplies its test module at runtime.
import { describe, expect, test } from "bun:test";

import { allDayDueMs } from "@qali/domain/tasks";
import { zonedToUtcMs } from "@qali/domain/availability";

import { ProviderError } from "../../../convex/integrations/calendar/errors";
import { commandUuid } from "../../../convex/integrations/todoist/api";
import {
  dueFromTodoist,
  dueToTodoist,
  orderAndFlatten,
  priorityFromTodoist,
  priorityToTodoist,
} from "../../../convex/integrations/todoist/mapping";
import { createTodoistClient } from "../../../convex/integrations/todoist/plugin";
import { todoistOAuthConfig } from "../../../convex/integrations/todoist/oauth";
import { dueStringForRepeat, repeatFromDueString } from "../../../convex/integrations/todoist/recurrence";
import type { TodoistItem } from "../../../convex/integrations/todoist/api";
import { FakeTodoist } from "./fakeTodoist";

const NY = "America/New_York";

describe("todoist repeats", () => {
  const read = (s: string) => repeatFromDueString(s);

  test("reads the phrasings with one meaning", () => {
    expect(read("every day")).toEqual({ recurrence: ["RRULE:FREQ=DAILY"], mode: "fromDue" });
    expect(read("Every 3 days at 9am")!.recurrence).toEqual(["RRULE:FREQ=DAILY;INTERVAL=3"]);
    expect(read("every other week")!.recurrence).toEqual(["RRULE:FREQ=WEEKLY;INTERVAL=2"]);
    expect(read("every mon, wed and fri")!.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO,WE,FR"]);
    expect(read("every weekday")!.recurrence).toEqual(["RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE,TH,FR"]);
    expect(read("every other monday")!.recurrence).toEqual(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO"]);
    expect(read("monthly")!.recurrence).toEqual(["RRULE:FREQ=MONTHLY"]);
    expect(read("every year starting 2026-01-05")!.recurrence).toEqual(["RRULE:FREQ=YEARLY"]);
    expect(read("every! 2 weeks")).toEqual({ recurrence: ["RRULE:FREQ=WEEKLY;INTERVAL=2"], mode: "fromCompletion" });
    expect(read("after 3 days")!.mode).toBe("fromCompletion");
  });

  test("leaves anything ambiguous to Todoist", () => {
    for (const s of [
      "every 2nd tuesday",
      "every day until May 4",
      "every day for 3 weeks",
      "every 3 hours",
      "every 2, 15, 27",
      "every last day",
      "tomorrow",
    ]) {
      expect(read(s)).toBeNull();
    }
  });

  test("writes the supported subset anchored on the due date", () => {
    expect(dueStringForRepeat(["RRULE:FREQ=DAILY"], "fromDue", "2026-09-28")).toBe(
      "every day starting 2026-09-28",
    );
    expect(
      dueStringForRepeat(["RRULE:FREQ=WEEKLY;BYDAY=MO,FR"], "fromCompletion", "2026-09-28", "09:30"),
    ).toBe("every! mon, fri at 09:30 starting 2026-09-28");
    expect(dueStringForRepeat(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TU"], "fromDue", "2026-09-29")).toBe(
      "every other tue starting 2026-09-29",
    );
    expect(dueStringForRepeat(["RRULE:FREQ=MONTHLY;INTERVAL=3;COUNT=4"], "fromDue", "2026-09-01")).toBe(
      "every 3 months starting 2026-09-01",
    );
    expect(dueStringForRepeat(["RRULE:FREQ=WEEKLY;INTERVAL=3;BYDAY=MO,TU"], "fromDue", "2026-09-28")).toBeNull();
  });

  test("what Qali writes, it reads back the same", () => {
    for (const rule of [
      ["RRULE:FREQ=DAILY;INTERVAL=2"],
      ["RRULE:FREQ=WEEKLY;BYDAY=SA,SU"],
      ["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=TH"],
      ["RRULE:FREQ=YEARLY"],
    ]) {
      const string = dueStringForRepeat(rule, "fromDue", "2026-09-28", "08:00")!;
      expect(read(string)!.recurrence).toEqual(rule);
    }
  });
});

describe("todoist mapping", () => {
  test("priority is inverted onto Qali's scale", () => {
    expect([1, 2, 3, 4].map(priorityFromTodoist)).toEqual([0, 1, 2, 3]);
    expect(priorityToTodoist(3)).toBe(4);
  });

  test("reads all-day, floating and fixed-zone due dates", () => {
    expect(dueFromTodoist({ date: "2026-09-28" }, NY)).toEqual({
      due: { ms: allDayDueMs("2026-09-28"), allDay: true },
    });
    expect(dueFromTodoist({ date: "2026-09-28T09:00:00", timezone: null }, NY)).toEqual({
      due: { ms: zonedToUtcMs("2026-09-28", 540, NY), allDay: false },
      timeZone: NY,
    });
    expect(
      dueFromTodoist({ date: "2026-09-28T05:00:00.000000Z", timezone: "Asia/Jakarta" }, NY),
    ).toEqual({ due: { ms: Date.parse("2026-09-28T05:00:00Z"), allDay: false }, timeZone: "Asia/Jakarta" });
  });

  test("writes dates, fixed-zone times and repeats", () => {
    expect(dueToTodoist({ due: { ms: allDayDueMs("2026-09-28"), allDay: true } })).toEqual({
      date: "2026-09-28",
    });
    const nine = zonedToUtcMs("2026-09-28", 540, NY);
    expect(dueToTodoist({ due: { ms: nine, allDay: false }, timeZone: NY })).toEqual({
      date: "2026-09-28T13:00:00Z",
      timezone: NY,
    });
    expect(
      dueToTodoist({
        due: { ms: nine, allDay: false },
        timeZone: NY,
        recurrence: ["RRULE:FREQ=DAILY"],
      }),
    ).toEqual({ string: "every day at 09:00 starting 2026-09-28", lang: "en", timezone: NY });
    expect(dueToTodoist({ due: null })).toBeNull();
  });

  test("parents come first and deep subtasks hang off the top-level task", () => {
    const item = (id: string, parent?: string): TodoistItem => ({
      id,
      project_id: "p",
      parent_id: parent ?? null,
      content: id,
    });
    const out = orderAndFlatten([item("c", "b"), item("b", "a"), item("a"), item("x", "elsewhere")]);
    expect(out.map((o) => [o.item.id, o.parentId])).toEqual([
      ["a", undefined],
      ["b", "a"],
      ["x", "elsewhere"],
      ["c", "a"],
    ]);
  });

  test("command uuids are stable per key and well-formed", async () => {
    const a = await commandUuid("row:3");
    expect(a).toBe(await commandUuid("row:3"));
    expect(a).not.toBe(await commandUuid("row:4"));
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

describe("todoist client", () => {
  function setup() {
    const server = new FakeTodoist();
    const client = createTodoistClient(server.token, server.fetch);
    return { server, client };
  }

  test("a full pull pages out every active task with complete lists", async () => {
    const { server, client } = setup();
    const work = server.addProject("Work", { color: "blue" });
    for (let i = 0; i < 250; i += 1) server.addItem(work, `t${i}`);
    server.addItem(work, "done", { checked: true });
    const first = await client.pull({ cursor: null, pageCursor: null });
    expect(first.listsAreDelta).toBe(false);
    expect(first.lists!.map((l) => [l.name, l.color, l.inbox ?? false])).toEqual([
      ["Inbox", "neutral", true],
      ["Work", "6", false],
    ]);
    expect(first.tasks).toHaveLength(200);
    expect(first.commitCursor).toBeNull();
    const second = await client.pull({ cursor: null, pageCursor: first.nextPageCursor });
    expect(second.lists).toBeUndefined();
    expect(second.tasks).toHaveLength(50);
    expect(second.commitCursor).not.toBeNull();
    // One /sync for the whole pass.
    expect(server.requests.filter((r) => r === "POST /sync")).toHaveLength(1);
  });

  test("a delta pull reports changes, tombstones and archived projects", async () => {
    const { server, client } = setup();
    const work = server.addProject("Work");
    const a = server.addItem(work, "a");
    const b = server.addItem(work, "b");
    const full = await client.pull({ cursor: null, pageCursor: null });
    server.touch(a, { content: "a2", priority: 4, labels: ["Deep Work"] });
    server.touch(b, { is_deleted: true });
    server.touchProject(work, { is_archived: true });
    const delta = await client.pull({ cursor: full.commitCursor, pageCursor: null });
    expect(delta.listsAreDelta).toBe(true);
    expect(delta.lists).toEqual([expect.objectContaining({ id: work, deleted: true })]);
    const byId = new Map(delta.tasks.map((t) => [t.id, t]));
    expect(byId.get(a)).toMatchObject({ title: "a2", priority: 3, tags: ["Deep Work"], due: null });
    expect(byId.get(b)).toMatchObject({ deleted: true });
  });

  test("a rejected sync token becomes cursor-expired; 401 is an auth failure", async () => {
    const { server, client } = setup();
    server.rejectSyncToken = true;
    await expect(client.pull({ cursor: "5" as never, pageCursor: null })).rejects.toMatchObject({
      kind: "cursor-expired",
    });
    const stranger = createTodoistClient("revoked", server.fetch);
    await expect(stranger.pull({ cursor: null, pageCursor: null })).rejects.toMatchObject({
      kind: "authentication",
    });
    server.failNext = { status: 429, body: { error: "slow down", error_extra: { retry_after: 7 } } };
    const limited = await client.pull({ cursor: null, pageCursor: null }).catch((e) => e);
    expect(limited).toBeInstanceOf(ProviderError);
    expect(limited.kind).toBe("rate-limited");
    expect(limited.retryAfterMs).toBe(7000);
  });

  test("create returns Todoist's copy; a retried create runs once", async () => {
    const { server, client } = setup();
    const work = server.addProject("Work");
    const args = {
      listId: work,
      task: { title: "Ship", priority: 2 as const, tags: ["x"], due: { ms: allDayDueMs("2026-09-28"), allDay: true } },
      idempotencyKey: "row1:create",
    };
    const created = await client.createTask(args);
    expect(created).toMatchObject({ listId: work, title: "Ship", priority: 2, tags: ["x"] });
    expect(server.items.get(created.id)!.priority).toBe(3);
    // A replay of the same uuid is skipped, and without a mapping the id is
    // unknown: refused as ambiguous rather than duplicated.
    await expect(client.createTask(args)).rejects.toMatchObject({ kind: "ambiguous" });
    expect([...server.items.values()].filter((i) => i.content === "Ship")).toHaveLength(1);
  });

  test("closing a repeating task advances it and echoes the next date", async () => {
    const { server, client } = setup();
    const id = server.addItem(server.inboxId(), "Water", {
      due: { date: "2026-09-28", timezone: null, string: "every day", is_recurring: true, lang: "en" },
    });
    const echo = await client.updateTask({
      taskId: id,
      listId: server.inboxId(),
      patch: { completed: true },
      idempotencyKey: "row:1",
    });
    expect(echo).toMatchObject({
      completed: false,
      due: { ms: allDayDueMs("2026-09-29"), allDay: true },
      recurrence: ["RRULE:FREQ=DAILY"],
    });
    // A plain task closes and Todoist stops serving it: no echo.
    const plain = server.addItem(server.inboxId(), "Once");
    const closed = await client.updateTask({
      taskId: plain,
      listId: server.inboxId(),
      patch: { completed: true },
      idempotencyKey: "row:2",
    });
    expect(closed).toBeNull();
    expect(server.items.get(plain)!.checked).toBe(true);
  });

  test("a failed command surfaces with its own kind", async () => {
    const { server, client } = setup();
    await expect(
      client.updateTask({ taskId: "missing", listId: server.inboxId(), patch: { title: "x" }, idempotencyKey: "k" }),
    ).rejects.toMatchObject({ kind: "not-found" });
    await expect(
      client.updateTask({
        taskId: server.addItem(server.inboxId(), "t"),
        listId: server.inboxId(),
        patch: {
          due: { ms: allDayDueMs("2026-09-28"), allDay: true },
          recurrence: ["RRULE:FREQ=WEEKLY;INTERVAL=3;BYDAY=MO,TU"],
        },
        idempotencyKey: "k2",
      }),
    ).rejects.toMatchObject({ kind: "validation" });
  });
});

describe("todoist sign-in", () => {
  test("is off without credentials and link-only with them", async () => {
    expect(todoistOAuthConfig(undefined, "s")).toBeNull();
    const server = new FakeTodoist();
    const config = todoistOAuthConfig("id", "secret", server.fetch)!;
    expect(config.disableSignUp).toBe(true);
    expect(config.scopes).toEqual(["data:read_write,data:delete"]);
    const user = await config.getUserInfo!({ accessToken: server.token } as never);
    expect(user).toEqual({
      id: "u1",
      email: "fake@example.com",
      name: "Fake",
      image: undefined,
      emailVerified: false,
    });
    expect(await config.getUserInfo!({ accessToken: "nope" } as never)).toBeNull();
  });
});
