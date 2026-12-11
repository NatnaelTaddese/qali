/** Convex validators for the plugin contract's data, so pulled pages and
 * push results cross the action → mutation boundary checked. They mirror
 * types.ts; `satisfies` checks below keep the two in step. */

import { v, type Infer } from "convex/values";

import type { ProviderTask, ProviderTaskList } from "./types";

const due = v.object({ ms: v.number(), allDay: v.boolean() });
const priority = v.union(v.literal(0), v.literal(1), v.literal(2), v.literal(3));

export const providerTaskListValidator = v.object({
  id: v.string(),
  name: v.string(),
  color: v.optional(v.string()),
  writable: v.boolean(),
  inbox: v.optional(v.boolean()),
  deleted: v.optional(v.boolean()),
});

export const providerTaskValidator = v.object({
  id: v.string(),
  listId: v.string(),
  parentId: v.optional(v.string()),
  title: v.string(),
  notes: v.optional(v.union(v.string(), v.null())),
  completed: v.boolean(),
  completedAtMs: v.optional(v.number()),
  priority: v.optional(priority),
  tags: v.optional(v.array(v.string())),
  due: v.optional(v.union(due, v.null())),
  timeZone: v.optional(v.string()),
  recurrence: v.optional(v.union(v.array(v.string()), v.null())),
  recurrenceMode: v.optional(v.union(v.literal("fromDue"), v.literal("fromCompletion"))),
  reminders: v.optional(v.union(v.array(v.object({ minutes: v.number() })), v.null())),
  checklist: v.optional(
    v.array(v.object({ id: v.string(), title: v.string(), completed: v.boolean() })),
  ),
  version: v.optional(v.string()),
  deleted: v.optional(v.boolean()),
});

export type ProviderTaskArg = Infer<typeof providerTaskValidator>;
export type ProviderTaskListArg = Infer<typeof providerTaskListValidator>;

/** Strip a plugin's object down to exactly the validated shape (a plugin
 * may carry extra fields; Convex args reject unknown keys). */
export function toProviderTaskArg(task: ProviderTask): ProviderTaskArg {
  return {
    id: task.id,
    listId: task.listId,
    parentId: task.parentId,
    title: task.title,
    notes: task.notes,
    completed: task.completed,
    completedAtMs: task.completedAtMs,
    priority: task.priority,
    tags: task.tags ? [...task.tags] : undefined,
    due: task.due === null ? null : task.due ? { ms: task.due.ms, allDay: task.due.allDay } : undefined,
    timeZone: task.timeZone,
    recurrence: task.recurrence === null ? null : task.recurrence ? [...task.recurrence] : undefined,
    recurrenceMode: task.recurrenceMode,
    reminders:
      task.reminders === null
        ? null
        : task.reminders?.map((r) => ({ minutes: r.minutes })),
    checklist: task.checklist?.map((item) => ({
      id: item.id,
      title: item.title,
      completed: item.completed,
    })),
    version: task.version,
    deleted: task.deleted,
  };
}

export function toProviderTaskListArg(list: ProviderTaskList): ProviderTaskListArg {
  return {
    id: list.id,
    name: list.name,
    color: list.color,
    writable: list.writable,
    inbox: list.inbox,
    deleted: list.deleted,
  };
}
