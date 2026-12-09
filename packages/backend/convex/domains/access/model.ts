/** Pure rules for invite-only sign-up, shared by the auth hook and the
 * operator functions in `invites.ts`. */

/** The error code a refused sign-up carries back to the client: Better Auth
 * redirects to the flow's `errorCallbackURL` with `?error=invite_required`.
 * No spaces: Better Auth turns them into underscores in the redirect. The web
 * login page and the Mac app match on this exact string. */
export const INVITE_REQUIRED = "invite_required";

const GMAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

/**
 * The form invites are stored and looked up in. Trimmed and lowercased; for
 * Gmail, also the canonical mailbox Google delivers to: dots in the local part
 * are ignored, anything after `+` is a tag, and googlemail.com is gmail.com.
 * Without this an invite for `jane.doe@gmail.com` would miss a sign-in that
 * Google reports as `janedoe@gmail.com`. Other domains are left alone, since
 * their providers may treat dots and `+` as significant.
 */
export function normalizeSignupEmail(email: string): string {
  const trimmed = email.trim().toLowerCase();
  const at = trimmed.lastIndexOf("@");
  if (at <= 0) return trimmed;
  let local = trimmed.slice(0, at);
  const domain = trimmed.slice(at + 1);
  if (!GMAIL_DOMAINS.has(domain)) return trimmed;
  const plus = local.indexOf("+");
  if (plus >= 0) local = local.slice(0, plus);
  return `${local.replaceAll(".", "")}@gmail.com`;
}

/** How an address is shown back to people: as given, minus stray spaces and
 * case, so `jane.doe@gmail.com` keeps the dots its owner knows it by. The
 * match key is `normalizeSignupEmail`. */
export function displaySignupEmail(email: string): string {
  return email.trim().toLowerCase();
}

export function isPlausibleEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 200;
}

/** `SIGNUPS_OPEN=true` on a deployment lets anyone create an account again,
 * without a deploy. Anything else (including unset) keeps sign-up invite-only. */
export function signupsOpen(value: string | undefined): boolean {
  return value === "true";
}
