// @ts-expect-error Bun supplies its test module at runtime; the Convex
// TypeScript project intentionally does not include Bun's ambient types.
import { describe, expect, test } from "bun:test";

import { toGmailAddress } from "./gmail";

describe("toGmailAddress", () => {
  test("adds the domain to a bare username", () => {
    expect(toGmailAddress("  Jane.Doe ")).toEqual({ email: "jane.doe@gmail.com" });
  });

  test("accepts a pasted Gmail or googlemail address", () => {
    expect(toGmailAddress("jane@gmail.com")).toEqual({ email: "jane@gmail.com" });
    expect(toGmailAddress("jane@googlemail.com")).toEqual({ email: "jane@gmail.com" });
  });

  test("refuses other domains", () => {
    expect(toGmailAddress("jane@outlook.com")).toEqual({
      error: "Only Gmail addresses can join for now.",
    });
  });

  test("refuses an empty or malformed username", () => {
    for (const value of ["", "   ", "bad name", "@gmail.com", ".jane", "jane!"]) {
      expect(toGmailAddress(value)).toEqual({ error: "Enter your Gmail username." });
    }
  });
});
