/**
 * Gmail-only waitlist input. Import-free, like ./slug.ts, so the web login
 * card and the marketing site parse a typed username the same way.
 *
 * Sign-in is Google-only and, for now, only Gmail accounts are invited, so the
 * waitlist fields take a username and fix the domain.
 */

export const GMAIL_DOMAIN = "gmail.com";

const GMAIL_DOMAINS = new Set([GMAIL_DOMAIN, "googlemail.com"]);
const GMAIL_USERNAME = /^[a-z0-9][a-z0-9.+]{0,63}$/;

/** The full Gmail address for what was typed, or an error to show. Accepts a
 * bare username or a pasted Gmail/googlemail address. */
export function toGmailAddress(
  value: string,
): { email: string } | { error: string } {
  let username = value.trim().toLowerCase();
  const at = username.lastIndexOf("@");
  if (at >= 0) {
    if (!GMAIL_DOMAINS.has(username.slice(at + 1))) {
      return { error: "Only Gmail addresses can join for now." };
    }
    username = username.slice(0, at);
  }
  if (!GMAIL_USERNAME.test(username)) {
    return { error: "Enter your Gmail username." };
  }
  return { email: `${username}@${GMAIL_DOMAIN}` };
}
