// @ts-expect-error Bun supplies its test module at runtime.
import { describe, expect, test } from "bun:test";

import {
  normalizeSignupEmail,
  signupsOpen,
} from "../../../convex/domains/access/model";

describe("normalizeSignupEmail", () => {
  test("trims and lowercases any address", () => {
    expect(normalizeSignupEmail("  Jane@Example.COM ")).toBe("jane@example.com");
  });

  test("folds Gmail dots, +tags and googlemail.com into one mailbox", () => {
    const canonical = "janedoe@gmail.com";
    expect(normalizeSignupEmail("Jane.Doe@gmail.com")).toBe(canonical);
    expect(normalizeSignupEmail("janedoe+qali@gmail.com")).toBe(canonical);
    expect(normalizeSignupEmail("jane.doe@googlemail.com")).toBe(canonical);
  });

  test("leaves dots and +tags alone on other domains", () => {
    expect(normalizeSignupEmail("jane.doe+x@work.com")).toBe(
      "jane.doe+x@work.com",
    );
  });

  test("passes a string with no local part through unchanged", () => {
    expect(normalizeSignupEmail("@gmail.com")).toBe("@gmail.com");
    expect(normalizeSignupEmail("not-an-email")).toBe("not-an-email");
  });
});

describe("signupsOpen", () => {
  test("only an explicit true opens sign-up", () => {
    expect(signupsOpen("true")).toBe(true);
    expect(signupsOpen("false")).toBe(false);
    expect(signupsOpen(undefined)).toBe(false);
  });
});
