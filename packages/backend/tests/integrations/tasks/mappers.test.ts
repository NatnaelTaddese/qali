// @ts-expect-error Bun supplies its test module at runtime.
import { describe, expect, test } from "bun:test";

import { LOCAL_TASK_CAPABILITIES, allDayDueMs } from "@qali/domain/tasks";

import type { Doc, Id } from "../../../convex/_generated/dataModel";
import {
  plainText,
  rowFieldsFromProviderTask,
  taskWriteFromRow,
} from "../../../convex/integrations/tasks/mappers";

const DATE_ONLY = {
  ...LOCAL_TASK_CAPABILITIES,
  dueTime: false,
  priority: false,
  tags: false,
  recurrence: false,
  maxReminders: 0,
  richNotes: false,
};

function row(fields: Partial<Doc<"tasks">>): Doc<"tasks"> {
  return {
    _id: "t1" as Id<"tasks">,
    _creationTime: 0,
    userId: "u",
    listId: "l1" as Id<"taskLists">,
    title: "Task",
    status: "open",
    priority: 0,
    tags: [],
    sortKey: "a0",
    createdAt: 0,
    updatedAt: 0,
    ...fields,
  };
}

describe("task mappers", () => {
  test("a write carries only the dirty fields the provider can hold", () => {
    const task = row({ title: "Plan", priority: 3, tags: ["x"], notes: "<p>Hi &amp; bye</p>" });
    expect(taskWriteFromRow(task, ["title", "priority", "tags"], DATE_ONLY)).toEqual({ title: "Plan" });
    expect(taskWriteFromRow(task, ["notes"], DATE_ONLY)).toEqual({ notes: "Hi & bye" });
  });

  test("a timed due date collapses to its day for a date-only provider", () => {
    const ms = Date.parse("2026-09-28T23:30:00Z");
    const task = row({ dueMs: ms, dueAllDay: false, timeZone: "America/New_York" });
    expect(taskWriteFromRow(task, ["dueMs"], DATE_ONLY).due).toEqual({
      ms: allDayDueMs("2026-09-28"),
      allDay: true,
    });
  });

  test("fields the provider leaves out keep Qali's value", () => {
    const fields = rowFieldsFromProviderTask(
      { id: "r1", listId: "L1", title: "  Hello   world ", completed: false },
      LOCAL_TASK_CAPABILITIES,
    );
    expect(fields.title).toBe("Hello world");
    expect("notes" in fields).toBe(false);
    expect("tags" in fields).toBe(false);
    expect("dueMs" in fields).toBe(false);
  });

  test("unsupported repeat rules arrive as no repeat", () => {
    const fields = rowFieldsFromProviderTask(
      {
        id: "r1",
        listId: "L1",
        title: "x",
        completed: false,
        due: { ms: allDayDueMs("2026-09-28"), allDay: true },
        recurrence: ["RRULE:FREQ=HOURLY"],
      },
      LOCAL_TASK_CAPABILITIES,
    );
    expect(fields.recurrence).toBeUndefined();
    expect(plainText("<ul><li>a</li><li>b</li></ul>")).toBe("- a\n- b");
  });
});
