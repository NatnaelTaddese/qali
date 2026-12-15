import { buildReleases } from "./parse";

/** The Mac app's release notes, bundled at build time from the same files the
 * app's What's New sheet reads, so a release shows here once its notes merge. */
const NOTES = import.meta.glob<string>("../../../macos/ReleaseNotes/*.md", {
  query: "?raw",
  import: "default",
  eager: true,
});

/** When each version was published (the GitHub release macos-v<version>).
 * A version missing here still shows, just without a date: add a line when
 * cutting a release. */
const RELEASE_DATES: Record<string, string> = {
  "0.1.17": "2026-12-15",
  "0.1.16": "2026-12-12",
  "0.1.15": "2026-12-03",
  "0.1.14": "2026-12-01",
  "0.1.13": "2026-11-28",
  "0.1.12": "2026-11-26",
  "0.1.11": "2026-11-26",
  "0.1.10": "2026-11-26",
  "0.1.9": "2026-11-23",
  "0.1.8": "2026-11-22",
  "0.1.7": "2026-11-22",
  "0.1.6": "2026-11-21",
  "0.1.5": "2026-11-20",
  "0.1.4": "2026-11-20",
};

export const RELEASES = buildReleases(NOTES, RELEASE_DATES);
