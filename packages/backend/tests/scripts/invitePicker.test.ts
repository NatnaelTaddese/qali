// @ts-expect-error Bun supplies its test module at runtime.
import { describe, expect, test } from "bun:test";

import {
  initialState,
  parseKey,
  render,
  selectedEmails,
  step,
  visibleRows,
  type Key,
  type PickerState,
  type WaitlistRow,
} from "../../scripts/invitePicker";

const rows: WaitlistRow[] = [
  { email: "a@gmail.com", source: "www", joinedAt: 0, status: "waiting" },
  { email: "b@gmail.com", source: "mac", joinedAt: 0, status: "emailed" },
  { email: "c@gmail.com", source: "web-login", joinedAt: 0, status: "invited" },
  { email: "d@gmail.com", joinedAt: 0, status: "joined" },
  { email: "e@gmail.com", source: "www", joinedAt: 0, status: "waiting" },
];

function press(state: PickerState, ...keys: Key[]): PickerState {
  return keys.reduce((current, key) => step(current, key).state, state);
}

describe("invite picker", () => {
  test("lists only people who can be invited until v shows everyone", () => {
    const state = initialState(rows);
    expect(visibleRows(state).map((row) => row.email)).toEqual([
      "a@gmail.com",
      "c@gmail.com",
      "e@gmail.com",
    ]);
    expect(visibleRows(press(state, "view"))).toHaveLength(5);
  });

  test("space ticks the row and moves on; a ticks or clears all on screen", () => {
    let state = press(initialState(rows), "toggle");
    expect(selectedEmails(state)).toEqual(["a@gmail.com"]);
    expect(state.cursor).toBe(1);

    state = press(state, "all");
    expect(selectedEmails(state)).toEqual(["a@gmail.com", "c@gmail.com", "e@gmail.com"]);
    expect(selectedEmails(press(state, "all"))).toEqual([]);
  });

  test("rows already emailed or joined can't be ticked", () => {
    const state = press(initialState(rows), "view", "down", "toggle");
    expect(visibleRows(state)[1]?.email).toBe("b@gmail.com");
    expect(selectedEmails(state)).toEqual([]);
  });

  test("the cursor stays on the same person when the view changes", () => {
    const state = press(initialState(rows), "down"); // c, second of three
    const all = press(state, "view");
    expect(visibleRows(all)[all.cursor]?.email).toBe("c@gmail.com");
  });

  test("the cursor stops at either end", () => {
    expect(press(initialState(rows), "up").cursor).toBe(0);
    expect(press(initialState(rows), "pageDown", "pageDown").cursor).toBe(2);
    expect(press(initialState(rows), "bottom", "top").cursor).toBe(0);
  });

  test("email is on by default and e turns it off", () => {
    expect(initialState(rows).notify).toBe(true);
    expect(press(initialState(rows), "email").notify).toBe(false);
  });

  test("enter confirms and q, escape or ctrl-c quit", () => {
    expect(step(initialState(rows), "confirm").done).toBe("confirm");
    for (const input of ["q", "\u001b", "\u0003"]) {
      expect(parseKey(input)).toBe("quit");
    }
    expect(parseKey("\u001b[A")).toBe("up");
    expect(parseKey("x")).toBeNull();
  });

  test("renders within the terminal and scrolls to the cursor", () => {
    const many: WaitlistRow[] = Array.from({ length: 50 }, (_, i) => ({
      email: `p${i}@gmail.com`,
      joinedAt: 0,
      status: "waiting",
    }));
    const state = press(initialState(many), "bottom");
    const lines = render(state, { height: 12, width: 60, deployment: "prod" });
    expect(lines).toHaveLength(12);
    expect(lines.join("\n")).toContain("p49@gmail.com");
    expect(lines.join("\n")).not.toContain("p0@gmail.com");
    expect(lines[0]).toContain("PROD");
  });
});
