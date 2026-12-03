import { defineTable } from "convex/server";
import { v } from "convex/values";

/** Table definitions owned by the access domain (invite-only sign-up).
 * Composed into schema.ts. */
export const accessTables = {
  // Who may create a new account. Sign-up is refused for any Google email not
  // listed here (see the `user.create.before` hook in auth.ts); existing users
  // never touch this table, because signing in to an existing account creates
  // no user.
  signupInvites: defineTable({
    // Stored through `normalizeSignupEmail`, so the lookup can't be missed by
    // case, whitespace, or Gmail's ignored dots and `+tags`.
    email: v.string(),
    // The address as it was given (trimmed, lowercased, Gmail dots kept), for
    // anything people read: the invite email, the picker. Unset on invites
    // made before it existed; read `displayEmail ?? email`.
    displayEmail: v.optional(v.string()),
    // Free-form operator note ("friend of X", "from waitlist").
    note: v.optional(v.string()),
    createdAt: v.number(),
    // Set when the invite email was queued, so re-running an invite with
    // `notify` never emails the same person twice.
    notifiedAt: v.optional(v.number()),
    // Set when the invited person creates their account.
    acceptedAt: v.optional(v.number()),
    acceptedUserId: v.optional(v.string()),
  }).index("by_email", ["email"]),
};
