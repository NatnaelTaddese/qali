/** The waitlist picker behind `scripts/invites.ts`: its state, keys and
 * screen, kept free of the terminal and the deployment so they can be
 * tested. */

export type WaitlistStatus = "waiting" | "invited" | "emailed" | "joined";

export type WaitlistRow = {
  email: string;
  source?: string;
  joinedAt: number;
  status: WaitlistStatus;
};

export type PickerState = {
  rows: WaitlistRow[];
  /** Index into `visibleRows(state)`. */
  cursor: number;
  selected: ReadonlySet<string>;
  /** Email the invites as they're made. */
  notify: boolean;
  /** Also list people already emailed or signed up. */
  showAll: boolean;
};

export type Key =
  | "up"
  | "down"
  | "pageUp"
  | "pageDown"
  | "top"
  | "bottom"
  | "toggle"
  | "all"
  | "email"
  | "view"
  | "confirm"
  | "quit";

/** Waiting and silently invited rows can be invited (and emailed); the rest
 * are done. */
export function isPickable(row: WaitlistRow): boolean {
  return row.status === "waiting" || row.status === "invited";
}

export function initialState(rows: WaitlistRow[]): PickerState {
  return { rows, cursor: 0, selected: new Set(), notify: true, showAll: false };
}

export function visibleRows(state: PickerState): WaitlistRow[] {
  return state.showAll ? state.rows : state.rows.filter(isPickable);
}

/** The picked addresses, in waitlist order. */
export function selectedEmails(state: PickerState): string[] {
  return state.rows.filter((row) => state.selected.has(row.email)).map((row) => row.email);
}

/** The terminal's bytes for a key, or null for one the picker ignores. */
export function parseKey(input: string): Key | null {
  switch (input) {
    case "\u001b[A":
    case "k":
      return "up";
    case "\u001b[B":
    case "j":
      return "down";
    case "\u001b[5~":
      return "pageUp";
    case "\u001b[6~":
      return "pageDown";
    case "g":
    case "\u001b[H":
      return "top";
    case "G":
    case "\u001b[F":
      return "bottom";
    case " ":
      return "toggle";
    case "a":
      return "all";
    case "e":
      return "email";
    case "v":
      return "view";
    case "\r":
    case "\n":
      return "confirm";
    case "q":
    case "\u001b":
    case "\u0003":
      return "quit";
    default:
      return null;
  }
}

const clamp = (value: number, max: number) => Math.max(0, Math.min(value, max));

/** The state after `key`, and whether it ends the picker. `page` is how
 * many rows a page key moves. */
export function step(
  state: PickerState,
  key: Key,
  page = 10,
): { state: PickerState; done?: "confirm" | "quit" } {
  const visible = visibleRows(state);
  const last = Math.max(visible.length - 1, 0);
  const move = (cursor: number) => ({ state: { ...state, cursor: clamp(cursor, last) } });
  switch (key) {
    case "up":
      return move(state.cursor - 1);
    case "down":
      return move(state.cursor + 1);
    case "pageUp":
      return move(state.cursor - page);
    case "pageDown":
      return move(state.cursor + page);
    case "top":
      return move(0);
    case "bottom":
      return move(last);
    case "toggle": {
      const row = visible[state.cursor];
      if (!row || !isPickable(row)) return { state };
      const selected = new Set(state.selected);
      if (selected.has(row.email)) selected.delete(row.email);
      else selected.add(row.email);
      // Move on, so a run of people is ticked by holding space.
      return { state: { ...state, selected, cursor: clamp(state.cursor + 1, last) } };
    }
    case "all": {
      // Ticks every pickable row on screen, or clears them if all are ticked.
      const pickable = visible.filter(isPickable).map((row) => row.email);
      const allTicked = pickable.length > 0 && pickable.every((email) => state.selected.has(email));
      const selected = new Set(state.selected);
      for (const email of pickable) {
        if (allTicked) selected.delete(email);
        else selected.add(email);
      }
      return { state: { ...state, selected } };
    }
    case "email":
      return { state: { ...state, notify: !state.notify } };
    case "view": {
      // Keep the cursor on the same person when the list changes.
      const current = visible[state.cursor]?.email;
      const next = { ...state, showAll: !state.showAll };
      const index = visibleRows(next).findIndex((row) => row.email === current);
      return { state: { ...next, cursor: index === -1 ? 0 : index } };
    }
    case "confirm":
      return { state, done: "confirm" };
    case "quit":
      return { state, done: "quit" };
  }
}

const STATUS_LABEL: Record<WaitlistStatus, string> = {
  waiting: "Waiting",
  invited: "Invited, not emailed",
  emailed: "Emailed",
  joined: "Joined",
};

const DIM = "\u001b[2m";
const BOLD = "\u001b[1m";
const INVERSE = "\u001b[7m";
const RED = "\u001b[31m";
const RESET = "\u001b[0m";

function day(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function fit(text: string, width: number): string {
  return text.length > width ? `${text.slice(0, Math.max(width - 1, 0))}…` : text.padEnd(width);
}

/** The screen, top to bottom, `height` lines at most and none wider than
 * `width`. `deployment` names where the invites will go. */
export function render(
  state: PickerState,
  { height, width, deployment }: { height: number; width: number; deployment: string },
): string[] {
  const visible = visibleRows(state);
  const prod = deployment === "prod";
  const where = prod ? `${RED}${BOLD}PROD${RESET}` : deployment;
  const waiting = state.rows.filter((row) => row.status === "waiting").length;
  const header = [
    `${BOLD}Qali waitlist${RESET} on ${where}: ${waiting} waiting, ${state.rows.length} in all`,
    `${state.selected.size} picked · email ${state.notify ? "on" : `${BOLD}off${RESET}`} · ${state.showAll ? "showing everyone" : "showing who can be invited"}`,
    "",
  ];
  const footer = [
    "",
    `${DIM}↑↓ move · space pick · a pick all · e email on/off · v show everyone · enter invite · q quit${RESET}`,
  ];

  const room = Math.max(height - header.length - footer.length, 1);
  // Scroll so the cursor stays in view.
  const start = clamp(state.cursor - Math.floor(room / 2), Math.max(visible.length - room, 0));
  const emailWidth = Math.max(Math.min(width - 40, 48), 16);

  const body =
    visible.length === 0
      ? [`${DIM}No one is waiting for an invite. Press v to show everyone.${RESET}`]
      : visible.slice(start, start + room).map((row, offset) => {
          const index = start + offset;
          const pickable = isPickable(row);
          const box = pickable ? (state.selected.has(row.email) ? "[x]" : "[ ]") : "   ";
          const line = `${box} ${fit(row.email, emailWidth)} ${fit(row.source ?? "", 10)} ${day(row.joinedAt)}  ${STATUS_LABEL[row.status]}`;
          const shown = line.slice(0, width);
          if (index === state.cursor) return `${INVERSE}${shown}${RESET}`;
          return pickable ? shown : `${DIM}${shown}${RESET}`;
        });

  return [...header, ...body, ...footer].slice(0, height);
}
