/**
 * What a task source can hold.
 *
 * Every list belongs to a source: Qali itself ("local") or a provider plugin.
 * The backend validates writes against the owning list's capabilities and the
 * UI hides controls on the same rules, so a provider that can't carry a due
 * time or a tag needs no per-provider branch anywhere. Overlay fields (manual
 * order, time blocks, linked events) are Qali's own and always available.
 */

export type SubtaskModel =
  /** Subtasks are full tasks with a parent pointer (Todoist, Google Tasks). */
  | "native"
  /** Subtasks are checklist items inside the parent: title + done only
   * (TickTick). A subtask write is pushed as an update of its parent. */
  | "checklist"
  | "none";

export interface TaskCapabilities {
  /** A due date may carry a time of day, not just a date. */
  readonly dueTime: boolean;
  readonly priority: boolean;
  readonly tags: boolean;
  readonly subtasks: SubtaskModel;
  readonly recurrence: boolean;
  /** How many reminders one task may carry; 0 = none on this source. */
  readonly maxReminders: number;
  /** Notes keep basic formatting; false = plain text on the wire. */
  readonly richNotes: boolean;
  /** Lists can be created, renamed and deleted from Qali. */
  readonly manageLists: boolean;
}

/** Qali's own lists hold everything. */
export const LOCAL_TASK_CAPABILITIES: TaskCapabilities = {
  dueTime: true,
  priority: true,
  tags: true,
  subtasks: "native",
  recurrence: true,
  maxReminders: 5,
  richNotes: true,
  manageLists: true,
};
