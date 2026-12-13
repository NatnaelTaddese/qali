import { cn } from "@qali/ui/lib/utils";
import { Link, createFileRoute } from "@tanstack/react-router";

import { formatReleaseDate, releaseAnchor, releaseHue } from "@/changelog/parse";
import type { Release, ReleaseItem } from "@/changelog/parse";
import { RELEASES } from "@/changelog/releases";
import { routeHead } from "@/seo";

export const Route = createFileRoute("/changelog")({
  component: ChangelogPage,
  head: () => routeHead("/changelog"),
});

function ChangelogPage() {
  return (
    <main className="min-h-svh bg-background text-foreground">
      <div className="mx-auto max-w-4xl px-6 py-12 sm:py-16">
        <Link
          to="/"
          className="inline-flex items-center gap-2 text-sm font-medium text-muted-foreground transition-colors hover:text-foreground"
        >
          <svg
            viewBox="0 0 24 24"
            className="size-4"
            fill="none"
            stroke="currentColor"
            strokeWidth={2}
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden
            focusable="false"
          >
            <path d="M19 12H5" />
            <path d="m12 19-7-7 7-7" />
          </svg>
          Back
        </Link>

        <header className="mt-8 flex flex-col gap-5 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h1 className="font-display text-3xl font-medium tracking-tight sm:text-4xl">
              Changelog
            </h1>
            <p className="mt-2 text-[15px] text-muted-foreground">
              What&rsquo;s new in qali for Mac, release by release.
            </p>
          </div>
          <a
            href="/download/mac"
            className="inline-flex h-9 shrink-0 items-center gap-2 self-start rounded-3xl bg-foreground px-4 text-sm font-medium text-background transition-opacity hover:opacity-85 sm:self-auto"
          >
            <svg
              viewBox="0 0 24 24"
              className="size-4"
              fill="none"
              stroke="currentColor"
              strokeWidth={2}
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden
              focusable="false"
            >
              <path d="M12 4v11" />
              <path d="m7 10 5 5 5-5" />
              <path d="M5 20h14" />
            </svg>
            Download for Mac
          </a>
        </header>

        <ol className="mt-14 space-y-14">
          {RELEASES.map((release, index) => (
            <ReleaseEntry key={release.version} release={release} latest={index === 0} />
          ))}
        </ol>

        <p className="mt-16 border-t border-border/50 pt-8 text-sm text-muted-foreground">
          0.1.0 to 0.1.3 were the first test builds. The app checks for updates on its
          own and shows these notes after each one.
        </p>
      </div>

      <footer className="border-t border-border/50 px-6 py-10">
        <div className="mx-auto flex max-w-4xl flex-col items-center gap-3 text-center text-sm text-muted-foreground sm:flex-row sm:justify-between sm:text-left">
          <nav className="flex items-center gap-6">
            <Link to="/changelog" className="transition-colors hover:text-foreground">
              Changelog
            </Link>
            <Link to="/privacy" className="transition-colors hover:text-foreground">
              Privacy
            </Link>
            <Link to="/terms" className="transition-colors hover:text-foreground">
              Terms
            </Link>
          </nav>
          <span>© {new Date().getFullYear()} qali</span>
        </div>
      </footer>
    </main>
  );
}

function ReleaseEntry({ release, latest }: { release: Release; latest: boolean }) {
  const anchor = releaseAnchor(release.version);
  const hue = releaseHue(release.version);
  return (
    <li
      id={anchor}
      aria-labelledby={`${anchor}-title`}
      className="grid gap-3 sm:scroll-mt-8 sm:grid-cols-[10rem_1fr] sm:gap-10"
    >
      {/* On phones a release runs long in one column, so its version and
          date ride along as a bar pinned to the top, on one line; from sm up
          they sit in the left column and stay in view beside the cards. */}
      <div className="sticky top-0 z-10 -mx-6 flex flex-wrap items-baseline justify-between gap-x-3 bg-background/85 px-6 py-3 backdrop-blur-md sm:top-8 sm:z-auto sm:mx-0 sm:block sm:self-start sm:bg-transparent sm:p-0 sm:backdrop-blur-none">
        <h2 id={`${anchor}-title`} className="flex items-center gap-2.5">
          <a
            href={`#${anchor}`}
            className="font-display text-xl font-medium tracking-tight tabular-nums transition-opacity hover:opacity-70"
          >
            {release.version}
          </a>
          {latest ? (
            <span className="rounded-full border border-border px-2 py-0.5 text-xs font-medium text-muted-foreground">
              Latest
            </span>
          ) : null}
        </h2>
        {release.date ? (
          <time dateTime={release.date} className="text-sm text-muted-foreground sm:mt-1 sm:block">
            {formatReleaseDate(release.date)}
          </time>
        ) : null}
      </div>

      <ul className="space-y-2">
        {release.items.map((item, i) => (
          <ChangeCard key={i} item={item} hue={hue} />
        ))}
      </ul>
    </li>
  );
}

/** One change as a quiet calendar event card: a thin rail in the version's
 * colour on a faintly tinted card. */
function ChangeCard({ item, hue }: { item: ReleaseItem; hue: number }) {
  const color = `var(--event-${hue})`;
  return (
    <li
      className="relative rounded-[10px] py-2.5 pr-3 pl-4"
      style={{ backgroundColor: `color-mix(in oklab, ${color} 8%, var(--card))` }}
    >
      <span
        aria-hidden
        className="absolute inset-y-2 left-1.5 w-[3px] rounded-full"
        style={{ backgroundColor: color }}
      />
      {item.title ? (
        <p className="text-[15px] font-medium text-foreground">{item.title.replace(/\.$/, "")}</p>
      ) : null}
      <p className={cn("text-sm leading-relaxed text-muted-foreground", item.title && "mt-0.5")}>
        {item.body}
      </p>
    </li>
  );
}
