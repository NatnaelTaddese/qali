// @ts-expect-error Bun supplies its test module at runtime; the Convex
// TypeScript project intentionally does not include Bun's ambient types.
import { describe, expect, test } from "bun:test";

import { zonedToUtcMs } from "../availability";
import {
  MIRRORED_TASK_FIELDS,
  TaskValidationError,
  allDayDueMs,
  changedFields,
  dueDateKey,
  normalizeTags,
  normalizeTaskNotes,
  normalizeTaskReminders,
  normalizeTaskTitle,
  sameValue,
  validateTaskBlock,
  validateTaskDue,
} from "./model";
import { isValidSortKey, keyBetween, keysBetween } from "./order";
import {
  formatTaskRule,
  nextTaskOccurrence,
  parseTaskRule,
  shiftByCalendarDays,
} from "./recurrence";

const NY = "America/New_York";
// Monday 2026-09-28 10:00 New York.
const NOW = zonedToUtcMs("2026-09-28", 10 * 60, NY);

describe("model", () => {
  test("titles collapse whitespace and must be non-empty", () => {
    expect(normalizeTaskTitle("  buy \n milk ")).toBe("buy milk");
    expect(() => normalizeTaskTitle("   ")).toThrow(TaskValidationError);
    expect(() => normalizeTaskTitle("x".repeat(501))).toThrow(TaskValidationError);
  });

  test("notes trim to undefined when empty", () => {
    expect(normalizeTaskNotes("  ")).toBeUndefined();
    expect(normalizeTaskNotes(null)).toBeUndefined();
    expect(normalizeTaskNotes(" hi ")).toBe("hi");
  });

  test("tags normalise, dedupe and cap", () => {
    expect(normalizeTags(["#Work", "work", "deep focus", ""])).toEqual(["work", "deep-focus"]);
    expect(() => normalizeTags(Array.from({ length: 11 }, (_, i) => `t${i}`))).toThrow(
      TaskValidationError,
    );
  });

  test("reminders dedupe, sort and range-check", () => {
    expect(normalizeTaskReminders([{ minutes: 30 }, { minutes: 0 }, { minutes: 30 }])).toEqual([
      { minutes: 0 },
      { minutes: 30 },
    ]);
    expect(() => normalizeTaskReminders([{ minutes: 1.5 }])).toThrow(TaskValidationError);
  });

  test("due dates and blocks are validated", () => {
    expect(() => validateTaskDue({ ms: allDayDueMs("2026-09-28"), allDay: true })).not.toThrow();
    expect(() => validateTaskDue({ ms: NOW, allDay: true })).toThrow(TaskValidationError);
    expect(() => validateTaskBlock(NOW, NOW + 10 * 60_000)).toThrow(TaskValidationError);
    expect(() => validateTaskBlock(NOW, NOW + 30 * 60_000)).not.toThrow();
  });

  test("a timed due date's calendar day follows the zone", () => {
    const lateNight = zonedToUtcMs("2026-09-28", 23 * 60, NY);
    expect(dueDateKey({ ms: lateNight, allDay: false }, NY)).toBe("2026-09-28");
    expect(dueDateKey({ ms: lateNight, allDay: false }, "UTC")).toBe("2026-09-29");
  });

  test("changedFields compares values structurally", () => {
    const before = { title: "a", tags: ["x"], reminders: [{ minutes: 5 }] };
    expect(changedFields(before, { ...before, tags: ["x"] }, ["title", "tags"])).toEqual([]);
    expect(changedFields(before, { ...before, reminders: [{ minutes: 10 }] }, ["reminders"])).toEqual([
      "reminders",
    ]);
    expect(changedFields(null, before, ["title"])).toEqual(["title"]);
    expect(sameValue({ a: 1, b: undefined }, { a: 1 })).toBe(true);
  });

  test("manual order and time blocks never count as provider fields", () => {
    const fields: readonly string[] = MIRRORED_TASK_FIELDS;
    for (const overlay of ["sortKey", "scheduledStartMs", "linkedEvent", "remoteId"]) {
      expect(fields.includes(overlay)).toBe(false);
    }
  });
});

describe("order", () => {
  test("mints keys strictly between neighbours", () => {
    const a = keyBetween(null, null);
    const b = keyBetween(a, null);
    const mid = keyBetween(a, b);
    expect(a < mid && mid < b).toBe(true);
    expect(keyBetween(null, a) < a).toBe(true);
  });

  test("keys stay short when a list only ever grows at one end", () => {
    let head = keyBetween(null, null);
    let tail = head;
    for (let i = 0; i < 5_000; i += 1) {
      head = keyBetween(null, head);
      tail = keyBetween(tail, null);
    }
    expect(head.length).toBeLessThanOrEqual(4);
    expect(tail.length).toBeLessThanOrEqual(4);
  });

  test("repeated insertion between one pair stays ordered", () => {
    const hi = keyBetween(keyBetween(null, null), null);
    let lo = keyBetween(null, null);
    for (let i = 0; i < 50; i += 1) {
      const k = keyBetween(lo, hi);
      expect(lo < k && k < hi).toBe(true);
      expect(isValidSortKey(k)).toBe(true);
      lo = k;
    }
  });

  test("seeds ascending batches and refuses reversed bounds", () => {
    const keys = keysBetween(null, null, 5);
    expect([...keys].sort()).toEqual(keys);
    expect(() => keyBetween("b", "a")).toThrow();
  });
});

describe("recurrence", () => {
  const due9 = zonedToUtcMs("2026-09-28", 9 * 60, NY);

  test("round-trips the supported subset", () => {
    const rule = parseTaskRule(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4"]);
    expect(formatTaskRule(rule!)).toEqual(["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO,WE;COUNT=4"]);
    expect(parseTaskRule(["RRULE:FREQ=HOURLY"])).toBeNull();
    expect(parseTaskRule(["RRULE:FREQ=DAILY;BYMONTHDAY=3"])).toBeNull();
  });

  test("daily steps from the due date and keeps the wall-clock time across DST", () => {
    const next = nextTaskOccurrence({
      recurrence: ["RRULE:FREQ=DAILY"],
      due: { ms: due9, allDay: false },
      completedAtMs: NOW,
      timeZone: NY,
    });
    expect(next!.due.ms).toBe(zonedToUtcMs("2026-09-29", 9 * 60, NY));
    const beforeDst = zonedToUtcMs("2026-10-31", 9 * 60, NY);
    const across = nextTaskOccurrence({
      recurrence: ["RRULE:FREQ=DAILY"],
      due: { ms: beforeDst, allDay: false },
      completedAtMs: beforeDst,
      timeZone: NY,
    });
    expect(across!.due.ms - beforeDst).toBe(25 * 60 * 60_000);
  });

  test("a late completion catches up to today instead of queuing a backlog", () => {
    const next = nextTaskOccurrence({
      recurrence: ["RRULE:FREQ=DAILY"],
      due: { ms: zonedToUtcMs("2026-09-21", 9 * 60, NY), allDay: false },
      completedAtMs: NOW,
      timeZone: NY,
    });
    expect(next!.due.ms).toBe(zonedToUtcMs("2026-09-28", 9 * 60, NY));
  });

  test("weekly, monthly and from-completion rules", () => {
    const weekly = nextTaskOccurrence({
      recurrence: ["RRULE:FREQ=WEEKLY;INTERVAL=2;BYDAY=MO"],
      due: { ms: allDayDueMs("2026-09-28"), allDay: true },
      completedAtMs: NOW,
      timeZone: NY,
    });
    expect(dueDateKey(weekly!.due, NY)).toBe("2026-10-12");
    const monthly = nextTaskOccurrence({
      recurrence: ["RRULE:FREQ=MONTHLY"],
      due: { ms: allDayDueMs("2026-08-31"), allDay: true },
      completedAtMs: zonedToUtcMs("2026-08-31", 600, NY),
      timeZone: NY,
    });
    expect(dueDateKey(monthly!.due, NY)).toBe("2026-09-30");
    const fromDone = nextTaskOccurrence({
      recurrence: ["RRULE:FREQ=DAILY;INTERVAL=3"],
      due: { ms: allDayDueMs("2026-09-20"), allDay: true },
      completedAtMs: NOW,
      timeZone: NY,
      mode: "fromCompletion",
    });
    expect(dueDateKey(fromDone!.due, NY)).toBe("2026-10-01");
  });

  test("COUNT decrements and ends the series", () => {
    const next = nextTaskOccurrence({
      recurrence: ["RRULE:FREQ=DAILY;COUNT=2"],
      due: { ms: due9, allDay: false },
      completedAtMs: due9,
      timeZone: NY,
    });
    expect(next!.recurrence).toEqual(["RRULE:FREQ=DAILY;COUNT=1"]);
    expect(
      nextTaskOccurrence({
        recurrence: next!.recurrence,
        due: next!.due,
        completedAtMs: next!.due.ms,
        timeZone: NY,
      }),
    ).toBeNull();
  });

  test("shifts an instant by calendar days at the same wall time", () => {
    const start = zonedToUtcMs("2026-10-31", 14 * 60, NY);
    expect(shiftByCalendarDays(start, 1, NY)).toBe(zonedToUtcMs("2026-11-01", 14 * 60, NY));
  });
});
