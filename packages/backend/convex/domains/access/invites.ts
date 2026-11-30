/** Invite-only sign-up. The auth hook in auth.ts asks `isInvited` before it
 * lets Better Auth create a user, and records the acceptance afterwards.
 * Everything else here is operator-only (internal), run from the Convex
 * dashboard or the CLI, e.g.
 *
 *   bunx convex run domains/access/invites:invite '{"emails":["a@b.com"],"notify":true}'
 *   bunx convex run domains/access/invites:inviteFromWaitlist '{"count":10,"notify":true}'
 *   bunx convex run domains/access/invites:list
 *   bunx convex run domains/access/invites:revoke '{"email":"a@b.com"}'
 *
 * or, to browse the waitlist and pick who to invite, `bun run invites`
 * (`-- --prod` for production) in packages/backend: scripts/invites.ts.
 *
 * Registered under `internal.domains.access.invites.*`. */

import { v } from "convex/values";

import { env } from "@qali/env/server";

import type { Doc } from "../../_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  type MutationCtx,
} from "../../_generated/server";
import { EMAIL_FROM, emailConfigured, resend } from "../../infrastructure/email";
import { inviteEmail } from "./inviteEmail";
import { isPlausibleEmail, normalizeSignupEmail } from "./model";

const MAX_EMAILS_PER_CALL = 100;
const MAX_NOTE_LENGTH = 200;
const LIST_LIMIT = 500;
// inviteFromWaitlist reads at most this many waitlist rows per call, so a
// long list of already-invited entries can't blow the transaction's read
// budget. Run it again to reach further down the list.
const WAITLIST_SCAN_LIMIT = 1000;

const vInviteResult = v.object({
  invited: v.array(v.string()),
  alreadyInvited: v.array(v.string()),
  emailed: v.array(v.string()),
});
type InviteResult = typeof vInviteResult.type;

function requireEmailIfNotifying(notify: boolean | undefined): void {
  if (notify && !emailConfigured()) {
    throw new Error(
      "RESEND_API_KEY isn't set on this deployment, so invites can't be emailed. Set it, or invite without notify.",
    );
  }
}

/** Queue the invite email for `row` unless it was already sent or used. */
async function notifyInvite(
  ctx: MutationCtx,
  row: Doc<"signupInvites">,
): Promise<boolean> {
  if (row.notifiedAt !== undefined || row.acceptedAt !== undefined) {
    return false;
  }
  const { subject, html, text } = inviteEmail(row.email, `${env.SITE_URL}/login`);
  await resend().sendEmail(ctx, {
    from: EMAIL_FROM,
    to: row.email,
    subject,
    html,
    text,
  });
  await ctx.db.patch(row._id, { notifiedAt: Date.now() });
  return true;
}

/** Invite already-normalized, validated `emails`; email each one not yet
 * notified when `notify` is set. */
async function inviteEmails(
  ctx: MutationCtx,
  emails: string[],
  options: { note?: string; notify?: boolean },
): Promise<InviteResult> {
  const result: InviteResult = { invited: [], alreadyInvited: [], emailed: [] };
  for (const email of emails) {
    let row = await ctx.db
      .query("signupInvites")
      .withIndex("by_email", (q) => q.eq("email", email))
      .first();
    if (row) {
      result.alreadyInvited.push(email);
    } else {
      const id = await ctx.db.insert("signupInvites", {
        email,
        note: options.note,
        createdAt: Date.now(),
      });
      row = (await ctx.db.get(id))!;
      result.invited.push(email);
    }
    if (options.notify && (await notifyInvite(ctx, row))) {
      result.emailed.push(email);
    }
  }
  return result;
}

/** Whether `email` may create a new account. */
export const isInvited = internalQuery({
  args: { email: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("signupInvites")
      .withIndex("by_email", (q) =>
        q.eq("email", normalizeSignupEmail(args.email)),
      )
      .first();
    return row !== null;
  },
});

/** Stamp the invite once its account exists. Best-effort bookkeeping: the
 * hook ignores a failure here rather than fail a sign-up that already
 * succeeded. */
export const markAccepted = internalMutation({
  args: { email: v.string(), userId: v.string() },
  returns: v.null(),
  handler: async (ctx, args) => {
    const row = await ctx.db
      .query("signupInvites")
      .withIndex("by_email", (q) =>
        q.eq("email", normalizeSignupEmail(args.email)),
      )
      .first();
    if (row && row.acceptedAt === undefined) {
      await ctx.db.patch(row._id, {
        acceptedAt: Date.now(),
        acceptedUserId: args.userId,
      });
    }
    return null;
  },
});

/** Invite one or more emails. Idempotent: an address already invited is
 * reported under `alreadyInvited` and left unchanged. With `notify`, every
 * listed address that hasn't been emailed (or signed up) yet gets the invite
 * email, so re-running with `notify` reaches earlier silent invites too. */
export const invite = internalMutation({
  args: {
    emails: v.array(v.string()),
    note: v.optional(v.string()),
    notify: v.optional(v.boolean()),
  },
  returns: vInviteResult,
  handler: async (ctx, args) => {
    if (args.emails.length > MAX_EMAILS_PER_CALL) {
      throw new Error(`Invite at most ${MAX_EMAILS_PER_CALL} emails per call`);
    }
    const note = args.note?.trim() || undefined;
    if (note && note.length > MAX_NOTE_LENGTH) {
      throw new Error(`Keep the note under ${MAX_NOTE_LENGTH} characters`);
    }
    const emails = [...new Set(args.emails.map(normalizeSignupEmail))];
    const invalid = emails.filter((email) => !isPlausibleEmail(email));
    if (invalid.length > 0) {
      throw new Error(`Not an email address: ${invalid.join(", ")}`);
    }
    requireEmailIfNotifying(args.notify);
    return await inviteEmails(ctx, emails, { note, notify: args.notify });
  },
});

/** Invite the `count` longest-waiting waitlist entries that have no invite
 * yet, oldest first. Waitlist rows stay put (the waitlist doubles as the
 * launch-announcement list); "already invited" is read off signupInvites. */
export const inviteFromWaitlist = internalMutation({
  args: { count: v.number(), notify: v.optional(v.boolean()) },
  returns: vInviteResult,
  handler: async (ctx, args) => {
    if (
      !Number.isInteger(args.count) ||
      args.count < 1 ||
      args.count > MAX_EMAILS_PER_CALL
    ) {
      throw new Error(`count must be a whole number from 1 to ${MAX_EMAILS_PER_CALL}`);
    }
    requireEmailIfNotifying(args.notify);

    const picked: string[] = [];
    const seen = new Set<string>();
    for await (const row of ctx.db.query("waitlist").order("asc")) {
      if (seen.size >= WAITLIST_SCAN_LIMIT || picked.length >= args.count) {
        break;
      }
      const email = normalizeSignupEmail(row.email);
      if (seen.has(email)) continue;
      seen.add(email);
      if (!isPlausibleEmail(email)) continue;
      const invited = await ctx.db
        .query("signupInvites")
        .withIndex("by_email", (q) => q.eq("email", email))
        .first();
      if (!invited) picked.push(email);
    }
    return await inviteEmails(ctx, picked, {
      note: "from waitlist",
      notify: args.notify,
    });
  },
});

/** Withdraw an invite. An account already created with it is unaffected;
 * the invite only gates creating one. */
export const revoke = internalMutation({
  args: { email: v.string() },
  returns: v.boolean(),
  handler: async (ctx, args) => {
    const rows = await ctx.db
      .query("signupInvites")
      .withIndex("by_email", (q) =>
        q.eq("email", normalizeSignupEmail(args.email)),
      )
      .collect();
    for (const row of rows) {
      await ctx.db.delete(row._id);
    }
    return rows.length > 0;
  },
});

/** Every invite, newest first, with whether it has been used. */
export const list = internalQuery({
  args: {},
  returns: v.array(
    v.object({
      email: v.string(),
      note: v.optional(v.string()),
      createdAt: v.number(),
      notifiedAt: v.optional(v.number()),
      acceptedAt: v.optional(v.number()),
    }),
  ),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("signupInvites")
      .order("desc")
      .take(LIST_LIMIT);
    return rows.map(({ email, note, createdAt, notifiedAt, acceptedAt }) => ({
      email,
      note,
      createdAt,
      notifiedAt,
      acceptedAt,
    }));
  },
});

const vWaitlistStatus = v.union(
  v.literal("waiting"),
  v.literal("invited"),
  v.literal("emailed"),
  v.literal("joined"),
);
export type WaitlistStatus = typeof vWaitlistStatus.type;

/** The waitlist, oldest first, each address once, with where its invite
 * stands: `waiting` (no invite), `invited` (not emailed yet), `emailed`, or
 * `joined` (an account was made with it). For `scripts/invites.ts`, the
 * local picker; reads at most WAITLIST_SCAN_LIMIT waitlist rows. */
export const waitlist = internalQuery({
  args: {},
  returns: v.array(
    v.object({
      email: v.string(),
      source: v.optional(v.string()),
      joinedAt: v.number(),
      status: vWaitlistStatus,
    }),
  ),
  handler: async (ctx) => {
    const rows = await ctx.db
      .query("waitlist")
      .order("asc")
      .take(WAITLIST_SCAN_LIMIT);
    const seen = new Set<string>();
    const out: Array<{
      email: string;
      source?: string;
      joinedAt: number;
      status: WaitlistStatus;
    }> = [];
    for (const row of rows) {
      const email = normalizeSignupEmail(row.email);
      if (seen.has(email) || !isPlausibleEmail(email)) continue;
      seen.add(email);
      const invite = await ctx.db
        .query("signupInvites")
        .withIndex("by_email", (q) => q.eq("email", email))
        .first();
      const status: WaitlistStatus = !invite
        ? "waiting"
        : invite.acceptedAt !== undefined
          ? "joined"
          : invite.notifiedAt !== undefined
            ? "emailed"
            : "invited";
      out.push({ email, source: row.source, joinedAt: row.createdAt, status });
    }
    return out;
  },
});
