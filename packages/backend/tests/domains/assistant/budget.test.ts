// @ts-expect-error Bun supplies its test module at runtime.
import { describe, expect, test } from "bun:test";
import { ConvexError } from "convex/values";

import {
  callsThatFit,
  MAX_BLOCK_TEXT,
  MAX_BLOCKS_PER_MESSAGE,
  MAX_MESSAGE_CHARS,
} from "../../../convex/domains/assistant/budget";

process.env.SKIP_ENV_VALIDATION = "1";
const { userFacingTurnError } = await import("../../../convex/domains/assistant/loop");

const EMPTY = { blocks: 0, chars: 0 };

describe("callsThatFit", () => {
  test("a bulk create fits in a fresh reply", () => {
    // The request that overflowed the old 64-block cap: 24 creates at once.
    expect(callsThatFit(EMPTY, Array(24).fill(200))).toBe(24);
  });

  test("keeps three blocks per call and one for the closing note", () => {
    const room = Math.floor((MAX_BLOCKS_PER_MESSAGE - 1) / 3);
    expect(callsThatFit(EMPTY, Array(room + 5).fill(10))).toBe(room);
    expect(callsThatFit({ blocks: MAX_BLOCKS_PER_MESSAGE - 3, chars: 0 }, [10])).toBe(0);
    expect(callsThatFit({ blocks: MAX_BLOCKS_PER_MESSAGE - 4, chars: 0 }, [10])).toBe(1);
  });

  test("reserves a full result's characters for every call", () => {
    // Room for exactly one call: its arguments, a full result, and the note.
    const oneLeft = { blocks: 0, chars: MAX_MESSAGE_CHARS - MAX_BLOCK_TEXT - (100 + MAX_BLOCK_TEXT) };
    expect(callsThatFit(oneLeft, [100, 100])).toBe(1);
    expect(callsThatFit({ ...oneLeft, chars: oneLeft.chars + 1 }, [100, 100])).toBe(0);
  });

  test("runs calls in order, stopping at the first that doesn't fit", () => {
    const used = { blocks: MAX_BLOCKS_PER_MESSAGE - 7, chars: 0 };
    expect(callsThatFit(used, [10, 10, 10])).toBe(2);
  });
});

describe("userFacingTurnError", () => {
  test("never shows a ConvexError's raw payload", () => {
    const text = userFacingTurnError(new ConvexError({ code: "ASSISTANT_RESPONSE_TOO_LONG" }));
    expect(text).not.toContain("ASSISTANT_");
    expect(text).not.toContain("{");
    expect(text).toContain("too long");
  });

  test("reads a code that arrives as JSON across a function boundary", () => {
    const error = new ConvexError(JSON.stringify({ code: "ASSISTANT_UNCONFIGURED" }));
    expect(userFacingTurnError(error)).toBe("The assistant isn't set up on this server.");
  });

  test("falls back to a generic line for unknown codes and plain errors", () => {
    const generic = "The assistant couldn't finish this reply. Please try again.";
    expect(userFacingTurnError(new ConvexError({ code: "SOMETHING_NEW" }))).toBe(generic);
    expect(userFacingTurnError(new Error("socket hang up"))).toBe(generic);
  });
});
