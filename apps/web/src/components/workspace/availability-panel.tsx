import {
  ArrowLeft01Icon,
  ArrowRight01Icon,
  Calendar03Icon,
  Cancel01Icon,
  Copy01Icon,
  MinusSignIcon,
  PlusSignIcon,
  Tick02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { api } from "@qali/backend/convex/_generated/api";
import { normalizeSlug, slugError } from "@qali/domain/slug";
import { Button } from "@qali/ui/components/button";
import { Input } from "@qali/ui/components/input";
import { Switch } from "@qali/ui/components/switch";
import { Spinner } from "@qali/ui/components/spinner";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@qali/ui/components/tooltip";
import { cn } from "@qali/ui/lib/utils";
import type { FunctionReturnType } from "convex/server";
import { useMutation, useQuery } from "convex/react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import {
  dockVariants,
  dockVariantsReduced,
  SPRING_DOCK,
} from "@/components/calendar/motion";
import { useAvailabilityEdit } from "./availability-edit-context";
import { usePreferences } from "./preferences-context";
import { PendingRequestsList, type Booking } from "./booking-request-panel";
import { TimeField } from "./time-field";

/** Weekdays in display order, matching the grid's Monday-first week. */
const WEEKDAYS = [
  { weekday: 1, label: "Mon" },
  { weekday: 2, label: "Tue" },
  { weekday: 3, label: "Wed" },
  { weekday: 4, label: "Thu" },
  { weekday: 5, label: "Fri" },
  { weekday: 6, label: "Sat" },
  { weekday: 0, label: "Sun" },
];

const SLOT_CHOICES = [15, 30, 45, 60];

/** One editable row per weekday. The schema allows several openings a day; this
 * panel edits a single span per day, which is the shape it also writes. */
interface DayRow {
  enabled: boolean;
  startMin: number;
  endMin: number;
}

type BookingPage = FunctionReturnType<typeof api.domains.booking.queries.getMyBookingPage>;
type BookingDefaults = FunctionReturnType<
  typeof api.domains.booking.queries.bookingPageDefaults
>;

interface AvailabilityPanelProps {
  pendingBookings: Booking[] | undefined;
  page: BookingPage | undefined;
  defaults: BookingDefaults | undefined;
  onClose: () => void;
}

const DEFAULT_ROW: DayRow = {
  enabled: false,
  startMin: 9 * 60,
  endMin: 17 * 60,
};

function rowsFromRules(
  rules: { weekday: number; startMin: number; endMin: number }[],
): Record<number, DayRow> {
  const rows: Record<number, DayRow> = {};
  for (const { weekday } of WEEKDAYS) {
    const rule = rules.find((r) => r.weekday === weekday);
    rows[weekday] = rule
      ? { enabled: true, startMin: rule.startMin, endMin: rule.endMin }
      : { ...DEFAULT_ROW };
  }
  return rows;
}

function NumberStepper({
  id,
  label,
  value,
  min,
  max,
  onChange,
}: {
  id: string;
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}) {
  const setValue = (next: number) =>
    onChange(Math.min(max, Math.max(min, next)));

  return (
    <div className="flex h-8 items-center rounded-3xl bg-input/50 px-1 focus-within:ring-3 focus-within:ring-ring/30">
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={value <= min}
        aria-label={`Decrease ${label}`}
        onClick={() => setValue(value - 1)}
      >
        <HugeiconsIcon
          icon={MinusSignIcon}
          strokeWidth={2}
          className="size-3.5"
        />
      </Button>
      <Input
        id={id}
        type="number"
        min={min}
        max={max}
        value={value}
        aria-label={label}
        onChange={(event) => {
          const next = Number(event.target.value);
          if (Number.isFinite(next)) setValue(next);
        }}
        className="h-8 flex-1 rounded-none border-0 bg-transparent px-1 text-center [appearance:textfield] focus-visible:border-transparent focus-visible:ring-0 [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-xs"
        disabled={value >= max}
        aria-label={`Increase ${label}`}
        onClick={() => setValue(value + 1)}
      >
        <HugeiconsIcon
          icon={PlusSignIcon}
          strokeWidth={2}
          className="size-3.5"
        />
      </Button>
    </div>
  );
}

/** Why per-date painting is blocked before anything has been saved. The gate is
 * *saved*, not *live*: a saved page that is paused paints just fine. */
const UNSAVED_PAGE_REASON =
  "Save your booking link first, then you can override single days";

/**
 * Why a booking-page save can't run, in the host's terms — or null when nothing
 * blocks it.
 *
 * A save already in flight reports null: the button's own spinner says that
 * better than a tooltip would. `slugError` is the same validator the mutation
 * rejects with, so a name the server would refuse is refused in the same words
 * here rather than in a second, drifting set of copy.
 */
export function bookingSaveBlockedReason(state: {
  saving: boolean;
  /** Weekly openings that survived validation — what `canSave` counts. */
  openRuleCount: number;
  /** The slug as normalized, not as typed. */
  slug: string;
  /** Whether the slug still matches the one already persisted, in which case
   * there is no availability check in flight to wait on. */
  slugUnchanged: boolean;
  check: { available: boolean; reason: string | null } | undefined;
}): string | null {
  if (state.saving) return null;
  if (state.openRuleCount === 0) return "Open at least one day";
  const slugProblem = slugError(state.slug);
  if (slugProblem) return slugProblem;
  if (state.slugUnchanged) return null;
  if (state.check === undefined) return "Checking that link name…";
  if (!state.check.available) {
    return state.check.reason ?? "That link name is taken";
  }
  return null;
}

/**
 * The host's side of the booking link: the slug it lives at, the weekly hours it
 * offers, and how those hours are cut into slots.
 *
 * Everything is one local draft saved by an explicit Save, rather than a field
 * at a time — half-entered hours would otherwise be live on a public page.
 */
export function AvailabilityPanel({
  pendingBookings,
  page,
  defaults,
  onClose,
}: AvailabilityPanelProps) {
  const reduce = useReducedMotion();

  if (
    page === undefined ||
    (page === null && defaults === undefined) ||
    pendingBookings === undefined
  ) {
    return (
      <motion.div
        initial={false}
        animate={{ height: 160 }}
        transition={reduce ? { duration: 0 } : SPRING_DOCK}
        className="flex items-center justify-center overflow-hidden"
      >
        <Spinner />
      </motion.div>
    );
  }

  return (
    <AvailabilityForm
      pendingBookings={pendingBookings}
      page={page}
      defaults={defaults}
      onClose={onClose}
    />
  );
}

function AvailabilityForm({
  pendingBookings,
  page,
  defaults,
  onClose,
}: Omit<AvailabilityPanelProps, "pendingBookings" | "page"> & {
  pendingBookings: Booking[];
  page: BookingPage;
}) {
  const upsert = useMutation(api.domains.booking.mutations.upsertBookingPage);
  const { setEditing } = useAvailabilityEdit();
  const { timeZone } = usePreferences();
  const reduce = useReducedMotion();
  const initial = page ?? defaults;
  const lastInitial = useRef(initial);
  const dirty = useRef(false);
  const editVersion = useRef(0);
  const mainRef = useRef<HTMLDivElement>(null);
  const requestsRef = useRef<HTMLDivElement>(null);
  const openRequestsOnMount = useRef(pendingBookings.length > 0);

  const [slug, setSlug] = useState(
    () => page?.slug ?? defaults?.suggestedSlug ?? "",
  );
  const [title, setTitle] = useState(() => page?.title ?? "");
  const [rows, setRows] = useState<Record<number, DayRow>>(() =>
    rowsFromRules(initial?.rules ?? []),
  );
  const [slotMinutes, setSlotMinutes] = useState(
    () => initial?.slotMinutes ?? 30,
  );
  const [noticeHours, setNoticeHours] = useState(() =>
    Math.round((initial?.minNoticeMinutes ?? 120) / 60),
  );
  const [horizonDays, setHorizonDays] = useState(
    () => initial?.horizonDays ?? 60,
  );
  // On unless the host turned it off: a page that never set it ignores them.
  const [ignoreAllDay, setIgnoreAllDay] = useState(
    () => page?.ignoreAllDayEvents !== false,
  );
  const [enabled, setEnabled] = useState(() => page?.enabled ?? false);
  const [saving, setSaving] = useState(false);
  const [copied, setCopied] = useState(false);
  const [screen, setScreen] = useState<"main" | "requests">("main");
  const [direction, setDirection] = useState<-1 | 1>(1);
  const [mainHeight, setMainHeight] = useState<number>();
  const [requestsHeight, setRequestsHeight] = useState<number>();

  // Measure the settings screen before paint so a fresh dock can open directly
  // to pending requests without losing the list's settings-height ceiling.
  useLayoutEffect(() => {
    if (!openRequestsOnMount.current) return;
    openRequestsOnMount.current = false;
    setMainHeight(mainRef.current?.offsetHeight);
    setDirection(1);
    setScreen("requests");
  }, []);

  // A save may finish after the panel was closed and reopened. Reconcile that
  // late live result only while this fresh draft is still untouched.
  useEffect(() => {
    if (initial === lastInitial.current) return;
    lastInitial.current = initial;
    if (!initial || dirty.current) return;
    setSlug(page?.slug ?? defaults?.suggestedSlug ?? "");
    setTitle(page?.title ?? "");
    setRows(rowsFromRules(initial.rules));
    setSlotMinutes(initial.slotMinutes);
    setNoticeHours(Math.round(initial.minNoticeMinutes / 60));
    setHorizonDays(initial.horizonDays);
    setIgnoreAllDay(page?.ignoreAllDayEvents !== false);
    setEnabled(page?.enabled ?? false);
  }, [initial, page, defaults]);

  useEffect(() => {
    const element = screen === "main" ? mainRef.current : requestsRef.current;
    if (!element) return;

    const measure = () => {
      const height = element.offsetHeight;
      if (screen === "main") setMainHeight(height);
      else setRequestsHeight(height);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [screen]);

  const markDirty = () => {
    dirty.current = true;
    editVersion.current += 1;
  };

  const normalized = normalizeSlug(slug);
  const persistedSlug = page?.slug;
  const slugUnchanged =
    persistedSlug !== undefined && normalized === persistedSlug;
  // Skip the round trip until there is something worth checking.
  const check = useQuery(
    api.domains.booking.queries.checkSlugAvailable,
    normalized.length >= 3 && !slugUnchanged ? { slug: normalized } : "skip",
  );

  const rules = useMemo(
    () =>
      WEEKDAYS.filter(({ weekday }) => rows[weekday]?.enabled)
        .map(({ weekday }) => ({
          weekday,
          startMin: rows[weekday].startMin,
          endMin: rows[weekday].endMin,
        }))
        .filter((rule) => rule.endMin > rule.startMin),
    [rows],
  );

  const openDayCount = WEEKDAYS.filter(
    ({ weekday }) => rows[weekday]?.enabled,
  ).length;
  // Saving rewrites the page into the current working zone; published hours
  // and painted days are wall-clock-relative to it, so a zone change must be
  // visible before the user re-bases them.
  const zoneChanged = page !== null && page.timeZone !== timeZone;
  const slugReady =
    normalized.length >= 3 && (slugUnchanged || check?.available === true);
  const canSave = slugReady && rules.length > 0 && !saving;
  const saveBlockedReason = bookingSaveBlockedReason({
    saving,
    openRuleCount: rules.length,
    slug: normalized,
    slugUnchanged,
    check,
  });
  // Per-date overrides need a page to hang off, so an unsaved draft blocks them
  // even when everything else is valid. Being *live* is not required — a saved
  // but paused page paints fine.
  const dateEditorBlocked = page === null || !canSave;
  const dateEditorBlockedReason =
    page === null ? UNSAVED_PAGE_REASON : saveBlockedReason;
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const publicUrl = `${origin}/${normalized}`;
  const variants = reduce ? dockVariantsReduced : dockVariants;

  const openRequests = () => {
    setMainHeight(mainRef.current?.offsetHeight);
    setDirection(1);
    setScreen("requests");
  };

  const returnToMain = () => {
    setDirection(-1);
    setScreen("main");
  };

  const patchRow = (weekday: number, patch: Partial<DayRow>) => {
    markDirty();
    setRows((prev) => ({
      ...prev,
      [weekday]: { ...prev[weekday], ...patch },
    }));
  };

  // Copy one day's hours onto every other open day, so setting hours once is
  // enough for a typical week.
  const copyRowToAll = (weekday: number) => {
    markDirty();
    setRows((prev) => {
      const { startMin, endMin } = prev[weekday];
      const next: Record<number, DayRow> = { ...prev };
      for (const { weekday: wd } of WEEKDAYS) {
        if (wd !== weekday && next[wd].enabled) {
          next[wd] = { ...next[wd], startMin, endMin };
        }
      }
      return next;
    });
    toast.success("Hours copied to all open days");
  };

  const copyLink = async () => {
    try {
      await navigator.clipboard.writeText(publicUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      toast.error("Couldn't copy the link");
    }
  };

  const persist = async (showSuccess: boolean): Promise<boolean> => {
    if (!canSave) return false;
    const savedVersion = editVersion.current;
    setSaving(true);
    try {
      await upsert({
        slug: normalized,
        timeZone,
        title: title.trim() || undefined,
        rules,
        slotMinutes,
        bufferMinutes: 0,
        minNoticeMinutes: Math.max(0, Math.round(noticeHours * 60)),
        horizonDays,
        ignoreAllDayEvents: ignoreAllDay,
        enabled,
      });
      if (editVersion.current === savedVersion) {
        dirty.current = false;
      }
      if (showSuccess) {
        toast.success(enabled ? "Booking link is live" : "Booking link saved");
      }
      return true;
    } catch (error: unknown) {
      toast.error("Couldn't save your booking link", {
        description: error instanceof Error ? error.message : undefined,
      });
      return false;
    } finally {
      setSaving(false);
    }
  };

  const openDateEditor = async () => {
    if (page === null) return;
    // Persist the draft in the working zone before the calendar starts
    // authoring date keys and wall-clock minutes against it — this is what
    // guarantees the edit context's page-zone gate holds.
    if (await persist(false)) setEditing(true);
  };

  return (
    <motion.div
      initial={false}
      animate={{
        height:
          screen === "main"
            ? (mainHeight ?? "auto")
            : (requestsHeight ?? mainHeight ?? "auto"),
      }}
      transition={reduce ? { duration: 0 } : SPRING_DOCK}
      className="overflow-hidden"
    >
      <AnimatePresence mode="popLayout" initial={false} custom={direction}>
        {screen === "requests" ? (
          <motion.div
            key="requests"
            ref={requestsRef}
            custom={direction}
            variants={variants}
            initial="initial"
            animate="animate"
            exit="exit"
            style={{ maxHeight: mainHeight }}
            className="flex flex-col gap-3 overflow-hidden"
          >
            <button
              type="button"
              onClick={returnToMain}
              className="-ml-1 flex items-center gap-1 self-start rounded-lg px-1 py-0.5 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <HugeiconsIcon
                icon={ArrowLeft01Icon}
                strokeWidth={2}
                className="size-4 text-muted-foreground"
              />
              Booking link
            </button>
            <div>
              <p className="text-sm font-medium">Pending requests</p>
              <p className="text-xs text-muted-foreground">
                {pendingBookings.length === 1
                  ? "1 person is waiting for a response"
                  : `${pendingBookings.length} people are waiting for a response`}
              </p>
            </div>
            <PendingRequestsList
              pending={pendingBookings}
              onDone={() => {
                if (pendingBookings.length === 1) returnToMain();
              }}
            />
          </motion.div>
        ) : (
          <motion.div
            key="main"
            ref={mainRef}
            custom={direction}
            variants={variants}
            initial="initial"
            animate="animate"
            exit="exit"
            className="flex flex-col gap-3 overflow-hidden"
          >
            <div className="flex items-center gap-2.5">
              <div className="min-w-0 flex-1">
                <p className="text-sm font-medium">Booking link</p>
                <p className="truncate text-xs text-muted-foreground">
                  Share it and people can request a time
                </p>
              </div>
              <button
                type="button"
                onClick={onClose}
                aria-label="Close"
                className="flex size-7 shrink-0 items-center justify-center rounded-full text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
              >
                <HugeiconsIcon
                  icon={Cancel01Icon}
                  strokeWidth={2}
                  className="size-4"
                />
              </button>
            </div>

            {pendingBookings.length > 0 && (
              <button
                type="button"
                onClick={openRequests}
                className="group flex items-center gap-3 rounded-2xl bg-muted/60 px-3 py-2.5 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="text-sm font-medium">Pending requests</span>
                  <span className="flex min-w-5 items-center justify-center rounded-full bg-primary px-1.5 text-[11px] leading-5 font-semibold text-primary-foreground">
                    {pendingBookings.length}
                  </span>
                </span>
                <span className="text-xs text-muted-foreground">Review</span>
                <HugeiconsIcon
                  icon={ArrowRight01Icon}
                  strokeWidth={2}
                  className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                />
              </button>
            )}

            <div className="space-y-1.5">
              <div className="flex items-center gap-1.5">
                <div className="flex h-9 min-w-0 flex-1 items-center gap-0 rounded-3xl bg-input/50 pl-3 focus-within:ring-3 focus-within:ring-ring/30">
                  <span className="shrink-0 truncate text-sm text-muted-foreground">
                    {origin.replace(/^https?:\/\//, "")}/
                  </span>
                  <Input
                    value={slug}
                    onChange={(e) => {
                      markDirty();
                      setSlug(e.target.value);
                    }}
                    placeholder="your-name"
                    aria-label="Booking link name"
                    spellCheck={false}
                    autoCapitalize="none"
                    className="h-9 flex-1 bg-transparent pl-0.5 focus-visible:border-transparent focus-visible:ring-0"
                  />
                </div>
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  aria-label="Copy booking link"
                  disabled={!slugReady}
                  onClick={copyLink}
                >
                  <HugeiconsIcon
                    icon={copied ? Tick02Icon : Copy01Icon}
                    strokeWidth={2}
                    className="size-4"
                  />
                </Button>
              </div>
              {/* Where a newly typed name stands, as the Mac's Link name row
                  shows it; a saved name needs no line. */}
              {normalized.length >= 3 &&
                !slugUnchanged &&
                (check === undefined ? (
                  <p className="px-3 text-xs text-muted-foreground">
                    Checking…
                  </p>
                ) : check.available ? (
                  <p className="px-3 text-xs text-emerald-600 dark:text-emerald-400">
                    Available
                  </p>
                ) : (
                  <p className="px-3 text-xs text-destructive">
                    {check.reason ?? "That link name is taken"}
                  </p>
                ))}
            </div>

            <Input
              value={title}
              onChange={(e) => {
                markDirty();
                setTitle(e.target.value);
              }}
              placeholder="What the meeting is called"
              aria-label="Meeting title"
            />

            <div className="space-y-1.5">
              <p className="px-2 text-xs font-medium text-muted-foreground">
                Weekly hours
              </p>
              <div className="space-y-0.5">
                {WEEKDAYS.map(({ weekday, label }) => {
                  const row = rows[weekday];
                  return (
                    <div
                      key={weekday}
                      className="group flex items-center gap-2.5 rounded-2xl px-1 py-1"
                    >
                      <Switch
                        checked={row.enabled}
                        onCheckedChange={(checked) =>
                          patchRow(weekday, { enabled: checked })
                        }
                        aria-label={`${label} available`}
                      />
                      <span
                        className={cn(
                          "w-9 shrink-0 text-sm font-medium transition-colors",
                          !row.enabled && "text-muted-foreground/60",
                        )}
                      >
                        {label}
                      </span>
                      <div className="flex flex-1 items-center gap-1.5">
                        <TimeField
                          value={row.startMin}
                          onChange={(minutes) =>
                            patchRow(weekday, { startMin: minutes })
                          }
                          disabled={!row.enabled}
                          aria-label={`${label} start`}
                          className="flex-1"
                        />
                        <span
                          className={cn(
                            "text-xs transition-colors",
                            row.enabled
                              ? "text-muted-foreground"
                              : "text-muted-foreground/50",
                          )}
                        >
                          to
                        </span>
                        <TimeField
                          value={row.endMin}
                          onChange={(minutes) =>
                            patchRow(weekday, { endMin: minutes })
                          }
                          mode="end"
                          disabled={!row.enabled}
                          aria-label={`${label} end`}
                          className="flex-1"
                        />
                      </div>
                      {/* Fixed-width slot keeps every row's chips the same size whether
                    or not the copy affordance is present. */}
                      <div className="flex size-6 shrink-0 items-center justify-center">
                        {row.enabled && openDayCount > 1 && (
                          <Tooltip>
                            <TooltipTrigger
                              render={
                                <Button
                                  type="button"
                                  variant="ghost"
                                  size="icon-xs"
                                  aria-label="Copy to all open days"
                                  onClick={() => copyRowToAll(weekday)}
                                  className="text-muted-foreground opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100"
                                >
                                  <HugeiconsIcon
                                    icon={Copy01Icon}
                                    strokeWidth={2}
                                    className="size-4"
                                  />
                                </Button>
                              }
                            />
                            <TooltipContent>
                              Copy to all open days
                            </TooltipContent>
                          </Tooltip>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
              {rules.length === 0 && (
                <p className="px-2 text-xs text-destructive">
                  Open at least one day
                </p>
              )}
            </div>

            {/* Per-date painting overrides individual days on the calendar; it
                needs a saved page, so it's gated until one exists. The gate is
                `aria-disabled` rather than `disabled` so the button still takes
                a hover and a focus and can say why it won't open — a natively
                disabled element emits no pointer events, and the tooltip would
                never fire. The click guard, not the browser, is what blocks it. */}
            <Tooltip>
              <TooltipTrigger
                render={
                  <button
                    type="button"
                    aria-disabled={dateEditorBlocked}
                    onClick={() => {
                      if (dateEditorBlocked) return;
                      void openDateEditor();
                    }}
                    className="group flex items-center gap-3 rounded-2xl bg-muted/60 px-3 py-2.5 text-left outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-muted/60"
                  >
                    <HugeiconsIcon
                      icon={Calendar03Icon}
                      strokeWidth={2}
                      className="size-5 shrink-0 text-muted-foreground"
                    />
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="text-sm font-medium">
                        Set specific dates
                      </span>
                      <span className="truncate text-xs text-muted-foreground">
                        {page === null
                          ? "Save your link first to override single days"
                          : zoneChanged
                            ? `Saving moves your published hours to ${timeZone.replace(/_/g, " ")} time`
                            : "Save these settings, then paint individual days"}
                      </span>
                    </span>
                    <HugeiconsIcon
                      icon={ArrowRight01Icon}
                      strokeWidth={2}
                      className="size-4 shrink-0 text-muted-foreground transition-transform group-hover:translate-x-0.5"
                    />
                  </button>
                }
              />
              {dateEditorBlockedReason && (
                <TooltipContent>{dateEditorBlockedReason}</TooltipContent>
              )}
            </Tooltip>

            <div className="space-y-1.5">
              <p className="px-2 text-xs font-medium text-muted-foreground">
                Slot length
              </p>
              <div
                role="group"
                aria-label="Slot length"
                className="grid grid-cols-4 gap-1 rounded-2xl bg-muted p-1"
              >
                {SLOT_CHOICES.map((minutes) => (
                  <Button
                    key={minutes}
                    type="button"
                    variant="ghost"
                    size="sm"
                    aria-pressed={slotMinutes === minutes}
                    className="rounded-xl px-2 text-muted-foreground aria-pressed:bg-background aria-pressed:text-foreground aria-pressed:shadow-sm hover:bg-background/60 dark:hover:bg-background/40 aria-pressed:dark:border-white/5"
                    onClick={() => {
                      markDirty();
                      setSlotMinutes(minutes);
                    }}
                  >
                    {minutes}m
                  </Button>
                ))}
              </div>
            </div>

            <div className="flex gap-2">
              <div className="flex-1 space-y-1">
                <label
                  htmlFor="booking-notice-hours"
                  className="block px-2 text-xs font-medium text-muted-foreground"
                >
                  Notice (hours)
                </label>
                <NumberStepper
                  id="booking-notice-hours"
                  label="Notice in hours"
                  min={0}
                  max={720}
                  value={noticeHours}
                  onChange={(value) => {
                    markDirty();
                    setNoticeHours(value);
                  }}
                />
              </div>
              <div className="flex-1 space-y-1">
                <label
                  htmlFor="booking-horizon-days"
                  className="block px-2 text-xs font-medium text-muted-foreground"
                >
                  Days ahead
                </label>
                <NumberStepper
                  id="booking-horizon-days"
                  label="Days ahead"
                  min={1}
                  max={365}
                  value={horizonDays}
                  onChange={(value) => {
                    markDirty();
                    setHorizonDays(value);
                  }}
                />
              </div>
            </div>

            <label className="flex items-center gap-2.5 px-2">
              <Switch
                checked={ignoreAllDay}
                onCheckedChange={(checked) => {
                  markDirty();
                  setIgnoreAllDay(checked);
                }}
                aria-label="Ignore all-day events"
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium">
                  Ignore all-day events
                </span>
                <span className="block truncate text-xs font-normal text-muted-foreground">
                  Holidays and trips don't block your hours
                </span>
              </span>
            </label>

            {zoneChanged && (
              <p className="px-2 text-xs text-muted-foreground">
                Your working time zone changed — saving moves these hours and
                any painted days to {timeZone.replace(/_/g, " ")} time.
              </p>
            )}

            <div className="flex items-center gap-2">
              <label className="flex min-w-0 flex-1 items-center gap-2.5">
                <Switch
                  checked={enabled}
                  onCheckedChange={(checked) => {
                    markDirty();
                    setEnabled(checked);
                  }}
                  aria-label={
                    enabled ? "Booking link is live" : "Booking link is paused"
                  }
                />
                <span className="min-w-0">
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    <span className="relative flex size-2 items-center justify-center">
                      <span
                        className={cn(
                          "size-2 rounded-full",
                          enabled ? "bg-chart-2" : "bg-muted-foreground/40",
                        )}
                      />
                      {enabled && !reduce && (
                        <span className="absolute size-2 animate-ping rounded-full bg-chart-2 opacity-60" />
                      )}
                    </span>
                    {enabled ? "Live" : "Paused"}
                  </span>
                  <span className="block truncate text-xs font-normal text-muted-foreground">
                    {enabled
                      ? "People can request a time"
                      : "Hidden — not taking requests"}
                  </span>
                </span>
              </label>
              {/* This is where the button above sends the host, so it has to
                  explain itself too. `focusableWhenDisabled` is Base UI's own
                  version of the trick used there: it marks the button
                  `aria-disabled` instead of natively disabled — so it keeps
                  emitting the pointer events the tooltip needs — while still
                  swallowing the click. The `disabled:` variants in
                  `buttonVariants` key off the native attribute and so no longer
                  match, hence the `aria-disabled:` ones here. */}
              <Tooltip>
                <TooltipTrigger
                  render={
                    <Button
                      type="button"
                      size="sm"
                      disabled={!canSave}
                      focusableWhenDisabled
                      className={cn(
                        "aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:hover:bg-primary",
                        saving && "opacity-80",
                      )}
                      onClick={() => void persist(true)}
                    >
                      {saving && <Spinner />}
                      {saving ? "Saving…" : "Save"}
                    </Button>
                  }
                />
                {saveBlockedReason && (
                  <TooltipContent>{saveBlockedReason}</TooltipContent>
                )}
              </Tooltip>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </motion.div>
  );
}
