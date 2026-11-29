/** The "you're invited" email. Pure, so its wording and escaping are tested
 * without a deployment. */

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export type InviteEmail = { subject: string; html: string; text: string };

/**
 * @param email The invited address, as the invite stores it.
 * @param signInUrl The web app's login page.
 */
export function inviteEmail(email: string, signInUrl: string): InviteEmail {
  const subject = "You're invited to Qali";
  const text = [
    "You're in. Your invite to Qali is ready.",
    "",
    "Qali brings your calendars, scheduling and an assistant into one planner.",
    "",
    `Sign in with Google here: ${signInUrl}`,
    "",
    `Use the Google account for ${email}. The invite is tied to that address, so another account won't get in.`,
    "",
    "See you there,",
    "Qali",
  ].join("\n");

  const safeEmail = escapeHtml(email);
  const safeUrl = escapeHtml(signInUrl);
  const html = `<!doctype html>
<html>
  <body style="margin:0;padding:32px 16px;background:#f6f6f4;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif;color:#1c1c1a;">
    <div style="max-width:440px;margin:0 auto;background:#ffffff;border-radius:12px;padding:28px 28px 24px;">
      <p style="margin:0 0 4px;font-size:22px;font-weight:700;">You&rsquo;re invited to Qali</p>
      <p style="margin:0 0 20px;font-size:14px;line-height:1.5;color:#5c5c58;">Qali brings your calendars, scheduling and an assistant into one planner. Your invite is ready.</p>
      <a href="${safeUrl}" style="display:inline-block;background:#1c1c1a;color:#ffffff;text-decoration:none;font-size:14px;font-weight:600;padding:10px 18px;border-radius:10px;">Sign in with Google</a>
      <p style="margin:20px 0 0;font-size:12px;line-height:1.5;color:#5c5c58;">Use the Google account for <strong style="color:#1c1c1a;">${safeEmail}</strong>. The invite is tied to that address, so another account won&rsquo;t get in.</p>
    </div>
  </body>
</html>`;

  return { subject, html, text };
}
