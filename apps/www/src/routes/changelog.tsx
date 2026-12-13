import { cn } from "@qali/ui/lib/utils";
import { Link, createFileRoute } from "@tanstack/react-router";

import {
  dayParts,
  groupReleases,
  monthTitle,
  releaseAnchor,
  releaseHue,
} from "@/changelog/parse";
import type { Release, ReleaseDay, ReleaseItem } from "@/changelog/parse";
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

        <Timeline />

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

/** The calendar's red, for the "today" marker, as on the Mac and iPhone. */
const NOW_RED = "#fb2c36";

/** The releases as the calendar draws a schedule, after the iPhone app: a
 * rail of day headers ("SAT 12", the newest on the filled disc) down the
 * left, hairline rows, a red marker for today, month titles, and each
 * change as an event card in its version's colour. */
function Timeline() {
  const months = groupReleases(RELEASES);
  const latest = RELEASES[0]?.version;
  const year = new Date().getFullYear();
  return (
    <div className="relative mt-12 [--gutter:4.25rem] sm:[--gutter:6rem]">
      {/* The rail's edge, the full height of the schedule. */}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 left-(--gutter) w-px bg-border"
      />
      <NowMarker />
      {months.map((month) => (
        <section key={month.month ?? "undated"} aria-label={month.month ? monthTitle(month.month, year) : "Coming up"}>
          {month.month ? (
            <h2 className="relative bg-background pt-10 pb-3 text-xl font-semibold tracking-tight sm:text-2xl">
              {monthTitle(month.month, year)}
            </h2>
          ) : null}
          <ol>
            {month.days.map((day) => (
              <DayRow key={day.date ?? "undated"} day={day} latest={latest} />
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

/** Today's line across the schedule, its pill on the rail, above the newest
 * release. */
function NowMarker() {
  return (
    <div className="relative flex h-8 items-center" aria-hidden>
      <div className="absolute right-0 left-(--gutter) h-0.5" style={{ backgroundColor: NOW_RED }} />
      <span
        className="relative ml-[calc(var(--gutter)-3.5rem)] w-14 rounded-full py-0.5 text-center text-xs font-semibold text-white tabular-nums"
        style={{ backgroundColor: NOW_RED }}
      >
        Today
      </span>
    </div>
  );
}

function DayRow({ day, latest }: { day: ReleaseDay; latest: string | undefined }) {
  const isLatest = day.releases.some((r) => r.version === latest);
  return (
    <li className="grid grid-cols-[var(--gutter)_1fr]">
      <div className="border-t border-transparent py-4">
        {day.date ? <DayHeader date={day.date} filled={isLatest} /> : null}
      </div>
      <div className="schedule-hours min-w-0 space-y-6 border-t border-border py-4 pl-3 sm:pl-4">
        {day.releases.map((release) => (
          <ReleaseBlock key={release.version} release={release} latest={release.version === latest} />
        ))}
      </div>
    </li>
  );
}

/** "SAT 12", as over a calendar column: stacked in the phone's narrow
 * rail, side by side from sm up. Stays in view while its day scrolls. */
function DayHeader({ date, filled }: { date: string; filled: boolean }) {
  const { weekday, day, long } = dayParts(date);
  return (
    <time
      dateTime={date}
      aria-label={long}
      className="sticky top-6 flex flex-col items-center gap-1 sm:flex-row sm:justify-end sm:gap-1.5 sm:pr-3"
    >
      <span
        className={cn(
          "text-[11px] font-medium tracking-[0.03em]",
          filled ? "text-foreground" : "text-muted-foreground",
        )}
      >
        {weekday}
      </span>
      <span
        className={cn(
          "grid size-7 place-items-center rounded-full text-base font-semibold tabular-nums",
          filled ? "bg-foreground text-background" : "text-foreground",
        )}
      >
        {day}
      </span>
    </time>
  );
}

function ReleaseBlock({ release, latest }: { release: Release; latest: boolean }) {
  const anchor = releaseAnchor(release.version);
  const hue = releaseHue(release.version);
  return (
    <article id={anchor} aria-labelledby={`${anchor}-title`} className="scroll-mt-6">
      <h3 id={`${anchor}-title`} className="flex h-7 items-center gap-2">
        <a
          href={`#${anchor}`}
          className="text-[15px] font-semibold tabular-nums transition-opacity hover:opacity-70"
        >
          Version {release.version}
        </a>
        {latest ? (
          <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground ring ring-black/10 dark:ring-white/10">
            Latest
          </span>
        ) : null}
      </h3>
      <ul className="mt-2 space-y-2">
        {release.items.map((item, i) => (
          <ChangeCard key={i} item={item} hue={hue} />
        ))}
      </ul>
    </article>
  );
}

/** One change as the calendar's event card: the version's colour over the
 * card surface, a 3pt rail inside the left edge, a hairline edge. */
function ChangeCard({ item, hue }: { item: ReleaseItem; hue: number }) {
  const color = `var(--event-${hue})`;
  return (
    <li
      className="relative overflow-hidden rounded-[10px] py-2.5 pr-3 pl-4 ring-1 ring-foreground/[0.06] ring-inset"
      style={{ backgroundColor: `color-mix(in oklab, ${color} 22%, var(--card))` }}
    >
      <span
        aria-hidden
        className="absolute inset-y-1.5 left-1.5 w-[3px] rounded-full"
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
