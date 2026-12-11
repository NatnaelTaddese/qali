/**
 * Todoist repeats ↔ Qali RRULEs.
 *
 * Todoist has no RRULE: a repeat lives in the due date's natural-language
 * `string` ("every mon, fri at 9am"), and Todoist alone parses it. So:
 *
 *  - Reading: only phrasings whose meaning is unambiguous are mapped. Anything
 *    else ("every 2nd tuesday", "every day until May 4", "every 3 hours") is
 *    reported as `undefined`: Qali keeps whatever it had and never guesses.
 *  - Writing: Qali's supported subset is spelled the way Todoist's help
 *    documents it, anchored with "starting <date>" so the first occurrence is
 *    the task's own due date. COUNT and UNTIL are not sent (Todoist's "for"
 *    and "until" phrasings take natural-language dates we can't round-trip);
 *    the series then repeats without an end, and the echo of the write brings
 *    that back to Qali, so both sides agree.
 */

import { formatTaskRule, parseTaskRule, type TaskRecurrenceMode } from "@qali/domain/tasks";

const WEEKDAYS: readonly (readonly [string, number])[] = [
  ["sunday", 0],
  ["sun", 0],
  ["monday", 1],
  ["mon", 1],
  ["tuesday", 2],
  ["tues", 2],
  ["tue", 2],
  ["wednesday", 3],
  ["wed", 3],
  ["thursday", 4],
  ["thurs", 4],
  ["thur", 4],
  ["thu", 4],
  ["friday", 5],
  ["fri", 5],
  ["saturday", 6],
  ["sat", 6],
];
const WEEKDAY_BY_NAME = new Map(WEEKDAYS);
const SHORT_WEEKDAY = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

const UNITS: Record<string, "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY"> = {
  day: "DAILY",
  days: "DAILY",
  week: "WEEKLY",
  weeks: "WEEKLY",
  month: "MONTHLY",
  months: "MONTHLY",
  year: "YEARLY",
  years: "YEARLY",
};
const SHORTHANDS: Record<string, "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY"> = {
  daily: "DAILY",
  everyday: "DAILY",
  weekly: "WEEKLY",
  monthly: "MONTHLY",
  yearly: "YEARLY",
  annually: "YEARLY",
};

export interface TodoistRepeat {
  readonly recurrence: string[];
  readonly mode: TaskRecurrenceMode;
}

/**
 * The RRULE for a Todoist due string, or null when the string isn't one we
 * can read exactly.
 */
export function repeatFromDueString(input: string): TodoistRepeat | null {
  let s = input.toLowerCase().replace(/\s+/g, " ").trim();
  // Bounded series can't be mirrored without parsing Todoist's dates.
  if (/\b(until|ending|for)\b/.test(s)) return null;
  // The anchor and the time of day are carried by the due date itself.
  s = s.replace(/\s(starting|from|beginning)\b.*$/, "");
  s = s.replace(/\s(at|@)\s.*$/, "");
  s = s.replace(/\s(\d{1,2}(:\d{2})?\s?(am|pm)?|noon|midnight|morning|evening|night)$/, "");
  s = s.trim();

  let mode: TaskRecurrenceMode = "fromDue";
  if (SHORTHANDS[s]) return ruleOf(SHORTHANDS[s], 1, undefined, mode);
  if (s.startsWith("every!")) {
    mode = "fromCompletion";
    s = `every ${s.slice("every!".length)}`.replace(/\s+/g, " ");
  } else if (s.startsWith("after ")) {
    // "after 3 days" is Todoist's other spelling of from-completion.
    mode = "fromCompletion";
    s = `every ${s.slice("after ".length)}`;
  }
  if (!s.startsWith("every ")) return null;
  const rest = s.slice("every ".length).trim();

  if (rest === "weekday" || rest === "workday") {
    return ruleOf("WEEKLY", 1, [1, 2, 3, 4, 5], mode);
  }
  // "day", "3 days", "other week"
  const unit = /^(other |(\d{1,3}) )?(day|days|week|weeks|month|months|year|years)$/.exec(rest);
  if (unit) {
    const interval = unit[1] === "other " ? 2 : unit[2] ? Number(unit[2]) : 1;
    if (interval < 1) return null;
    return ruleOf(UNITS[unit[3]!]!, interval, undefined, mode);
  }
  // "other monday" → every 2 weeks on Monday
  const other = /^other ([a-z]+)$/.exec(rest);
  if (other) {
    const day = WEEKDAY_BY_NAME.get(other[1]!);
    return day === undefined ? null : ruleOf("WEEKLY", 2, [day], mode);
  }
  // "mon, wed and fri"
  const names = rest.split(/\s*(?:,|\band\b|&)\s*/).filter(Boolean);
  const days: number[] = [];
  for (const name of names) {
    const day = WEEKDAY_BY_NAME.get(name);
    if (day === undefined) return null;
    if (!days.includes(day)) days.push(day);
  }
  return days.length > 0 ? ruleOf("WEEKLY", 1, days.sort((x, y) => x - y), mode) : null;
}

function ruleOf(
  freq: "DAILY" | "WEEKLY" | "MONTHLY" | "YEARLY",
  interval: number,
  byWeekday: number[] | undefined,
  mode: TaskRecurrenceMode,
): TodoistRepeat {
  return { recurrence: formatTaskRule({ freq, interval, byWeekday }), mode };
}

/**
 * The Todoist due string for a Qali repeat, or null when the rule is outside
 * the supported subset. `startDate` is the task's due date (YYYY-MM-DD);
 * `time` its local time ("09:30") for a timed task.
 */
export function dueStringForRepeat(
  recurrence: readonly string[],
  mode: TaskRecurrenceMode | undefined,
  startDate: string,
  time?: string,
): string | null {
  const rule = parseTaskRule(recurrence);
  if (!rule) return null;
  const every = mode === "fromCompletion" ? "every!" : "every";
  let phrase: string;
  const days = rule.freq === "WEEKLY" ? (rule.byWeekday ?? []) : [];
  if (days.length > 0) {
    const list = days.map((d) => SHORT_WEEKDAY[d]).join(", ");
    if (rule.interval === 1) phrase = `${every} ${list}`;
    else if (rule.interval === 2 && days.length === 1) phrase = `${every} other ${list}`;
    else return null;
  } else {
    const unit = { DAILY: "day", WEEKLY: "week", MONTHLY: "month", YEARLY: "year" }[rule.freq];
    phrase = rule.interval === 1 ? `${every} ${unit}` : `${every} ${rule.interval} ${unit}s`;
  }
  if (time) phrase += ` at ${time}`;
  return `${phrase} starting ${startDate}`;
}
