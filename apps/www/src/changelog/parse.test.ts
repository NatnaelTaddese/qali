// @ts-expect-error Bun supplies its test module at runtime; the marketing app's
// TypeScript config intentionally includes browser globals only.
import { describe, expect, test } from "bun:test";

import {
  buildReleases,
  compareVersionsDesc,
  formatReleaseDate,
  releaseHue,
  parseNotes,
  releaseAnchor,
} from "./parse";

describe("parseNotes", () => {
  test("splits bold titles from their bodies and drops the heading", () => {
    const md = [
      "## What's new in 0.1.9",
      "",
      "- **Feel events snap into place.** On a trackpad, dragging taps.",
      "- **Delete your account.** Settings → Accounts.",
      "",
    ].join("\n");
    expect(parseNotes(md)).toEqual([
      { title: "Feel events snap into place.", body: "On a trackpad, dragging taps." },
      { title: "Delete your account.", body: "Settings → Accounts." },
    ]);
  });

  test("keeps a plain bullet and joins wrapped lines", () => {
    expect(parseNotes("- Faster launch\n  and less memory.")).toEqual([
      { title: null, body: "Faster launch and less memory." },
    ]);
  });
});

describe("buildReleases", () => {
  test("orders versions numerically, newest first, and attaches dates", () => {
    const releases = buildReleases(
      {
        "../ReleaseNotes/0.1.9.md": "- **A.** a",
        "../ReleaseNotes/0.1.10.md": "- **B.** b",
        "../ReleaseNotes/0.1.4.md": "## Heading only",
      },
      { "0.1.10": "2026-11-26" },
    );
    expect(releases.map((r) => [r.version, r.date])).toEqual([
      ["0.1.10", "2026-11-26"],
      ["0.1.9", null],
    ]);
  });

  test("compares part by part", () => {
    expect(["0.1.2", "0.2.0", "0.1.10"].sort(compareVersionsDesc)).toEqual([
      "0.2.0",
      "0.1.10",
      "0.1.2",
    ]);
  });
});

test("formats dates as calendar days and versions as anchors", () => {
  expect(formatReleaseDate("2026-12-01")).toBe("December 1, 2026");
  expect(releaseAnchor("0.1.16")).toBe("v0-1-16");
});

test("each version keeps one event colour", () => {
  expect(releaseHue("0.1.16")).toBe(1);
  expect(releaseHue("0.1.9")).toBe(2);
});
