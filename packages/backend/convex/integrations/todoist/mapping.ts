/** Todoist objects ↔ the plugin contract's provider shapes. Pure. */

import { allDayDueMs, type TaskDue, type TaskPriority } from "@qali/domain/tasks";
import { utcToZoned, zonedToUtcMs } from "@qali/domain/availability";

import type { ProviderTask, ProviderTaskList, ProviderTaskWrite } from "../tasks/types";
import type { TodoistDue, TodoistItem, TodoistProject } from "./api";
import { dueStringForRepeat, repeatFromDueString } from "./recurrence";

// --- Priority: Todoist 1 (natural) … 4 (urgent, shown as p1) ----------------

export function priorityFromTodoist(value: number | undefined): TaskPriority {
  if (value === 4) return 3;
  if (value === 3) return 2;
  if (value === 2) return 1;
  return 0;
}

export function priorityToTodoist(value: TaskPriority): number {
  return value + 1;
}

// --- Colours: Todoist's named palette onto Qali's eight slots ----------------

const COLOR_TO_SLOT: Record<string, string> = {
  berry_red: "1",
  red: "1",
  salmon: "1",
  magenta: "1",
  orange: "2",
  yellow: "3",
  olive_green: "4",
  lime_green: "4",
  green: "4",
  mint_green: "5",
  teal: "5",
  sky_blue: "6",
  light_blue: "6",
  blue: "6",
  grape: "7",
  violet: "7",
  lavender: "8",
  charcoal: "neutral",
  grey: "neutral",
  taupe: "neutral",
};
const SLOT_TO_COLOR: Record<string, string> = {
  neutral: "charcoal",
  "1": "red",
  "2": "orange",
  "3": "yellow",
  "4": "green",
  "5": "teal",
  "6": "blue",
  "7": "violet",
  "8": "lavender",
};

export function colorFromTodoist(color: string | undefined): string | undefined {
  return color ? COLOR_TO_SLOT[color] : undefined;
}

export function colorToTodoist(slot: string | undefined): string | undefined {
  return slot ? SLOT_TO_COLOR[slot] : undefined;
}

// --- Lists ---------------------------------------------------------------------

/** Shared projects where this user may only complete tasks are read-only. */
export function listFromProject(project: TodoistProject): ProviderTaskList {
  return {
    id: project.id,
    name: project.name,
    color: colorFromTodoist(project.color),
    writable: project.role !== "COMPLETE_ONLY",
    inbox: project.inbox_project === true ? true : undefined,
    deleted: project.is_deleted === true || project.is_archived === true ? true : undefined,
  };
}

// --- Due dates -------------------------------------------------------------------

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?$/;

/**
 * A Todoist due date as `{ due, timeZone }`. Floating times (no zone) are
 * read in the account's zone, which is also what Todoist shows the user.
 */
export function dueFromTodoist(
  due: TodoistDue,
  accountTimeZone: string,
): { due: TaskDue; timeZone?: string } | null {
  if (DATE_ONLY.test(due.date)) return { due: { ms: allDayDueMs(due.date), allDay: true } };
  if (due.date.endsWith("Z")) {
    const ms = Date.parse(due.date);
    if (!Number.isFinite(ms)) return null;
    return { due: { ms, allDay: false }, timeZone: due.timezone ?? undefined };
  }
  const local = LOCAL_TIME.exec(due.date);
  if (!local) return null;
  const minutes = Number(local[2]) * 60 + Number(local[3]);
  return {
    due: { ms: zonedToUtcMs(local[1]!, minutes, accountTimeZone), allDay: false },
    timeZone: accountTimeZone,
  };
}

function hhmm(minutes: number): string {
  return `${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`;
}

/** The `due` argument for item_add / item_update, or null to clear it.
 * Throws when the repeat can't be spelled for Todoist. */
export function dueToTodoist(write: ProviderTaskWrite): Record<string, unknown> | null {
  if (!write.due) return null;
  const zone = write.timeZone ?? "UTC";
  const local = write.due.allDay
    ? { dateKey: new Date(write.due.ms).toISOString().slice(0, 10), minutes: 0 }
    : utcToZoned(write.due.ms, zone);
  if (write.recurrence && write.recurrence.length > 0) {
    const string = dueStringForRepeat(
      write.recurrence,
      write.recurrenceMode,
      local.dateKey,
      write.due.allDay ? undefined : hhmm(local.minutes),
    );
    if (!string) {
      throw new UnsupportedRepeatError();
    }
    return write.due.allDay ? { string, lang: "en" } : { string, lang: "en", timezone: zone };
  }
  if (write.due.allDay) return { date: local.dateKey };
  // A fixed-zone time: the instant in UTC plus the zone it was set in.
  return {
    date: new Date(write.due.ms).toISOString().replace(/\.\d{3}Z$/, "Z"),
    timezone: zone,
  };
}

export class UnsupportedRepeatError extends Error {
  constructor() {
    super("Todoist can't repeat this way (every N weeks on several days)");
    this.name = "UnsupportedRepeatError";
  }
}

// --- Tasks ---------------------------------------------------------------------

/** A Todoist item as a provider task. `parentId` is supplied by the caller,
 * which flattens deeper nesting onto the top-level ancestor. */
export function taskFromItem(
  item: TodoistItem,
  accountTimeZone: string,
  parentId: string | undefined,
): ProviderTask {
  if (item.is_deleted) {
    return { id: item.id, listId: item.project_id, title: item.content, completed: false, deleted: true };
  }
  const due = item.due ? dueFromTodoist(item.due, accountTimeZone) : null;
  let recurrence: ProviderTask["recurrence"];
  let recurrenceMode: ProviderTask["recurrenceMode"];
  if (!item.due || !item.due.is_recurring) {
    recurrence = null;
  } else {
    const repeat = repeatFromDueString(item.due.string ?? "");
    // A repeat Qali can't read stays Todoist's: reported as unknown.
    recurrence = repeat?.recurrence;
    recurrenceMode = repeat?.mode;
  }
  const completedAt = item.completed_at ? Date.parse(item.completed_at) : NaN;
  return {
    id: item.id,
    listId: item.project_id,
    parentId,
    title: item.content,
    notes: item.description ? item.description : null,
    completed: item.checked === true,
    completedAtMs: item.checked && Number.isFinite(completedAt) ? completedAt : undefined,
    priority: priorityFromTodoist(item.priority),
    tags: item.labels ?? [],
    due: item.due ? (due?.due ?? undefined) : null,
    timeZone: due?.timeZone,
    recurrence,
    recurrenceMode,
    version: item.updated_at ?? undefined,
  };
}

/** The item_add / item_update args for a write (minus id and placement). */
export function itemArgsFromWrite(write: ProviderTaskWrite): Record<string, unknown> {
  const args: Record<string, unknown> = {};
  if (write.title !== undefined) args.content = write.title;
  if (write.notes !== undefined) args.description = write.notes ?? "";
  if (write.priority !== undefined) args.priority = priorityToTodoist(write.priority);
  if (write.tags !== undefined) args.labels = [...write.tags];
  if (write.due !== undefined) args.due = dueToTodoist(write);
  return args;
}

/**
 * Parents before children, and every subtask pointed at its top-level
 * ancestor (Qali nests one level; Todoist nests freely). A parent outside
 * this batch is taken as given.
 */
export function orderAndFlatten(items: readonly TodoistItem[]): { item: TodoistItem; parentId?: string }[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  const rootOf = (item: TodoistItem): { root?: string; depth: number } => {
    let depth = 0;
    let current = item;
    const seen = new Set<string>();
    while (current.parent_id) {
      if (seen.has(current.id)) break;
      seen.add(current.id);
      depth += 1;
      const parent = byId.get(current.parent_id);
      if (!parent) return { root: current.parent_id, depth };
      current = parent;
    }
    return { root: depth === 0 ? undefined : current.id, depth };
  };
  return items
    .map((item) => {
      const { root, depth } = rootOf(item);
      return { item, parentId: root, depth };
    })
    .sort((a, b) => a.depth - b.depth)
    .map(({ item, parentId }) => ({ item, parentId }));
}
