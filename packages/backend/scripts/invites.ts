/** Browse the waitlist and pick who to invite, from your own terminal.
 *
 *   bun run invites             # the dev deployment
 *   bun run invites -- --prod   # production (asks you to type "prod")
 *
 * Runs only the internal functions in convex/domains/access/invites.ts
 * through `convex run`, so it works with your Convex login or deploy key
 * and nothing about it is reachable from the internet. `--demo` shows the
 * picker with made-up people and invites no one. */

import { spawnSync } from "node:child_process";
import { createInterface } from "node:readline/promises";

import { MAC_DOWNLOAD_URL } from "../convex/domains/access/inviteEmail";
import {
  initialState,
  parseKey,
  render,
  selectedEmails,
  step,
  type PickerState,
  type WaitlistRow,
} from "./invitePicker";

const BATCH = 100; // invites.invite takes at most this many per call
const args = new Set(process.argv.slice(2));
const prod = args.has("--prod");
const demo = args.has("--demo");
const deployment = demo ? "demo" : prod ? "prod" : "dev";

/** `convex run` against the chosen deployment; returns the function's
 * result, which the CLI prints as JSON. */
function convexRun<T>(name: string, fnArgs: object = {}): T {
  const result = spawnSync(
    "bunx",
    ["convex", "run", ...(prod ? ["--prod"] : []), name, JSON.stringify(fnArgs)],
    { cwd: new URL("..", import.meta.url).pathname, encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(`convex run ${name} failed:\n${result.stderr || result.stdout}`);
  }
  return JSON.parse(result.stdout) as T;
}

function demoRows(): WaitlistRow[] {
  const day = 86_400_000;
  const statuses = ["waiting", "waiting", "invited", "waiting", "emailed", "joined"] as const;
  const sources = ["www", "web-login", "mac"];
  return Array.from({ length: 40 }, (_, i) => ({
    email: `person${i + 1}@gmail.com`,
    source: sources[i % sources.length],
    joinedAt: Date.UTC(2026, 10, 1) + i * day,
    status: statuses[i % statuses.length]!,
  }));
}

/** Runs the picker full-screen until enter or q; null when quit. */
function pick(rows: WaitlistRow[]): Promise<PickerState | null> {
  const { stdin, stdout } = process;
  let state = initialState(rows);
  const draw = () => {
    const lines = render(state, {
      height: stdout.rows || 24,
      width: stdout.columns || 80,
      deployment,
    });
    stdout.write(`\u001b[H\u001b[2J${lines.join("\n")}`);
  };

  return new Promise((resolve) => {
    const finish = (value: PickerState | null) => {
      stdin.off("data", onData);
      stdout.off("resize", draw);
      stdin.setRawMode(false);
      stdin.pause();
      // Leave the alternate screen and show the cursor again.
      stdout.write("\u001b[?25h\u001b[?1049l");
      resolve(value);
    };
    const onData = (data: Buffer) => {
      const key = parseKey(data.toString("utf8"));
      if (!key) return;
      const next = step(state, key, Math.max((stdout.rows || 24) - 6, 1));
      state = next.state;
      if (next.done === "quit") return finish(null);
      if (next.done === "confirm") return finish(state);
      draw();
    };
    stdout.write("\u001b[?1049h\u001b[?25l");
    stdin.setRawMode(true);
    stdin.resume();
    stdin.on("data", onData);
    stdout.on("resize", draw);
    draw();
  });
}

/** Whether the invite email's download button leads to a Mac build yet. */
async function downloadLinkWorks(): Promise<boolean> {
  try {
    const response = await fetch(MAC_DOWNLOAD_URL, { method: "HEAD", redirect: "follow" });
    // Until the redirect is deployed, the site answers with its own page.
    return response.ok && !(response.headers.get("content-type") ?? "").includes("text/html");
  } catch {
    return false;
  }
}

async function main() {
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error("The invite picker needs an interactive terminal.");
  }

  console.log(`Loading the waitlist from ${deployment}…`);
  const rows = demo ? demoRows() : convexRun<WaitlistRow[]>("domains/access/invites:waitlist");
  if (rows.length === 0) {
    console.log("The waitlist is empty.");
    return;
  }

  const picked = await pick(rows);
  if (!picked) {
    console.log("Nothing invited.");
    return;
  }
  const emails = selectedEmails(picked);
  if (emails.length === 0) {
    console.log("No one picked, so nothing invited.");
    return;
  }

  console.log(`\nInvite ${emails.length} ${emails.length === 1 ? "person" : "people"} on ${deployment}${picked.notify ? " and email them" : " without emailing them"}:`);
  for (const email of emails) console.log(`  ${email}`);
  if (picked.notify && !(await downloadLinkWorks())) {
    console.log(
      `\nWarning: ${MAC_DOWNLOAD_URL} doesn't lead to a Mac build yet, so the email's download button won't work.`,
    );
  }

  const readline = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await readline.question(
    prod ? '\nType "prod" to invite them on production: ' : "\nInvite them? [y/N] ",
  );
  readline.close();
  if (prod ? answer.trim() !== "prod" : !/^y(es)?$/i.test(answer.trim())) {
    console.log("Nothing invited.");
    return;
  }

  if (demo) {
    console.log("Demo: nothing invited.");
    return;
  }

  const totals = { invited: 0, alreadyInvited: 0, emailed: 0 };
  for (let i = 0; i < emails.length; i += BATCH) {
    const result = convexRun<{ invited: string[]; alreadyInvited: string[]; emailed: string[] }>(
      "domains/access/invites:invite",
      { emails: emails.slice(i, i + BATCH), note: "from waitlist", notify: picked.notify },
    );
    totals.invited += result.invited.length;
    totals.alreadyInvited += result.alreadyInvited.length;
    totals.emailed += result.emailed.length;
  }
  console.log(
    `Invited ${totals.invited}, emailed ${totals.emailed}` +
      (totals.alreadyInvited ? `, ${totals.alreadyInvited} already had an invite` : "") +
      ".",
  );
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
