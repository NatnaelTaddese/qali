/** One bullet of a release's notes: "- **Title.** Body". */
export interface ReleaseItem {
  title: string | null;
  body: string;
}

export interface Release {
  version: string;
  /** ISO date (YYYY-MM-DD) the release went out, when known. */
  date: string | null;
  items: ReleaseItem[];
}

/** Pulls the bullets out of a Mac release-notes file
 * (apps/macos/ReleaseNotes/<version>.md). Its "## What's new in" heading is
 * dropped, since the page shows the version itself. A bullet without a bold
 * lead-in keeps its text as the body. */
export function parseNotes(markdown: string): ReleaseItem[] {
  const items: ReleaseItem[] = [];
  for (const raw of markdown.split("\n")) {
    const line = raw.trim();
    if (line.startsWith("- ")) {
      const text = line.slice(2).trim();
      const match = /^\*\*(.+?)\*\*\s*(.*)$/.exec(text);
      items.push(
        match ? { title: match[1]!, body: match[2]! } : { title: null, body: text },
      );
    } else if (line && !line.startsWith("#") && items.length > 0) {
      // A wrapped bullet continues on the next line.
      const last = items[items.length - 1]!;
      last.body = last.body ? `${last.body} ${line}` : line;
    }
  }
  return items;
}

/** The version in a notes path like ".../ReleaseNotes/0.1.16.md". */
export function versionFromPath(path: string): string | null {
  return /(\d+(?:\.\d+)*)\.md$/.exec(path)?.[1] ?? null;
}

/** Newest first, comparing each part as a number (0.1.10 after 0.1.9). */
export function compareVersionsDesc(a: string, b: string): number {
  const pa = a.split(".").map(Number);
  const pb = b.split(".").map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const diff = (pb[i] ?? 0) - (pa[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

/** Builds the release list from notes files keyed by path, newest first. */
export function buildReleases(
  files: Record<string, string>,
  dates: Record<string, string>,
): Release[] {
  const releases: Release[] = [];
  for (const [path, markdown] of Object.entries(files)) {
    const version = versionFromPath(path);
    if (!version) continue;
    const items = parseNotes(markdown);
    if (items.length === 0) continue;
    releases.push({ version, date: dates[version] ?? null, items });
  }
  return releases.sort((a, b) => compareVersionsDesc(a.version, b.version));
}

/** "December 12, 2026" for an ISO date, read as a calendar date (no zone shift). */
export function formatReleaseDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, d!)).toLocaleDateString("en-US", {
    year: "numeric",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  });
}

/** The page anchor for a version: 0.1.16 → "v0-1-16". */
export function releaseAnchor(version: string): string {
  return `v${version.replaceAll(".", "-")}`;
}

/** The calendar event colour (--event-1 … --event-8) a version wears, the
 * same on every visit. */
export function releaseHue(version: string): number {
  const last = Number(version.split(".").at(-1)) || 0;
  return (last % 8) + 1;
}
