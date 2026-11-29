/** The "you're invited" email. Pure, so its wording and escaping are tested
 * without a deployment.
 *
 * Drawn like the web login card it leads to: the app icon, a serif heading,
 * and the invitation on the login card's event-6 tint with its accent rail,
 * holding the same "Continue with Google" action. Email-safe throughout:
 * tables for layout, inline styles, hex colours (no oklch or color-mix), a
 * hosted PNG rather than SVG, and system fonts, since loading web fonts would
 * mean a request to a font host from the reader's mail client. Apple Mail and
 * other clients that honour `prefers-color-scheme` get the dark palette. */

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export type InviteEmail = { subject: string; html: string; text: string };

/** The brand tokens from packages/ui globals.css, resolved to hex. */
const LIGHT = {
  page: "#f5f5f5", // --card
  surface: "#fcfcfc", // --background
  ink: "#070707", // --foreground
  muted: "#5b5b5b", // --muted-foreground
  tint: "#d1e6f6", // --event-6 at 22% over --card (the login card)
  rail: "#3faff3", // --event-6
  hairline: "#e8e8e8",
};
const DARK = {
  page: "#111111",
  surface: "#1b1b1b",
  ink: "#f2f2f2",
  muted: "#868686",
  tint: "#263743",
  hairline: "#2a2a2a",
};

const SANS =
  "-apple-system, BlinkMacSystemFont, 'Segoe UI', Helvetica, Arial, sans-serif";
const SERIF = "Fraunces, Georgia, 'Times New Roman', serif";

/**
 * @param email The invited address, as the invite stores it.
 * @param signInUrl The web app's login page.
 * @param assetOrigin Where the app icon is served (the web app's origin).
 */
export function inviteEmail(
  email: string,
  signInUrl: string,
  assetOrigin = new URL(signInUrl).origin,
): InviteEmail {
  const subject = "You're invited to Qali";
  const preheader = `Your invite is ready. Sign in with ${email} to get started.`;

  const text = [
    "You're invited to Qali",
    "",
    "Your invite is ready. Qali is one calendar for all of your time: every Google calendar, booking link and reminder in a single week, on the web and on your Mac.",
    "",
    `Continue with Google: ${signInUrl}`,
    "",
    `Sign in with the Google account for ${email}. The invite is tied to that address, so another account won't get in.`,
    "",
    "See you there,",
    "Qali",
    "",
    `You're receiving this because ${email} was invited to Qali.`,
    "https://myqali.com",
  ].join("\n");

  const safeEmail = escapeHtml(email);
  const safeUrl = escapeHtml(signInUrl);
  const iconUrl = escapeHtml(`${assetOrigin}/icon-192.png`);
  const safePreheader = escapeHtml(preheader);

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="supported-color-schemes" content="light dark" />
    <title>${subject}</title>
    <style>
      @media (prefers-color-scheme: dark) {
        .q-page { background: ${DARK.page} !important; }
        .q-surface { background: ${DARK.surface} !important; border-color: ${DARK.hairline} !important; }
        .q-ink { color: ${DARK.ink} !important; }
        .q-muted { color: ${DARK.muted} !important; }
        .q-tint { background: ${DARK.tint} !important; }
        .q-button { background: ${DARK.ink} !important; }
        .q-button a { color: ${DARK.page} !important; }
        .q-link { color: ${DARK.muted} !important; }
        /* The icon's black tile would vanish into the dark card. */
        .q-icon { border-color: #3a3a3a !important; }
      }
      @media (max-width: 520px) {
        .q-surface-pad { padding: 28px 20px !important; }
      }
    </style>
  </head>
  <body class="q-page" style="margin:0;padding:0;background:${LIGHT.page};">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${safePreheader}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="q-page" style="background:${LIGHT.page};">
      <tr>
        <td align="center" style="padding:40px 16px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;">
            <tr>
              <td class="q-surface q-surface-pad" style="background:${LIGHT.surface};border:1px solid ${LIGHT.hairline};border-radius:20px;padding:36px 32px;font-family:${SANS};">
                <img src="${iconUrl}" width="44" height="44" alt="Qali" class="q-icon" style="display:block;border:1px solid ${LIGHT.hairline};border-radius:11px;" />
                <h1 class="q-ink" style="margin:24px 0 6px;font-family:${SERIF};font-size:28px;line-height:1.2;font-weight:700;color:${LIGHT.ink};">You&rsquo;re invited to Qali</h1>
                <p class="q-muted" style="margin:0 0 24px;font-size:15px;line-height:1.55;color:${LIGHT.muted};">One calendar for all of your time: every Google calendar, booking link and reminder in a single week, on the web and on your Mac.</p>

                <!-- The login card: the event-6 tint with a 3px rail inset 10px
                     from its top, bottom and left, drawn as a table cell with
                     its own background (the one rail every client renders). -->
                <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="q-tint" style="background:${LIGHT.tint};border-radius:14px;">
                  <tr><td colspan="3" height="10" style="font-size:0;line-height:0;">&nbsp;</td></tr>
                  <tr>
                    <td width="10" style="font-size:0;line-height:0;">&nbsp;</td>
                    <td width="3" style="background:${LIGHT.rail};border-radius:3px;font-size:0;line-height:0;">&nbsp;</td>
                    <td style="padding:10px 20px 10px 14px;font-family:${SANS};">
                      <p class="q-ink" style="margin:0 0 4px;font-size:15px;line-height:1.4;font-weight:600;color:${LIGHT.ink};">Your invite is ready</p>
                      <p class="q-muted" style="margin:0 0 18px;font-size:13px;line-height:1.5;color:${LIGHT.muted};">Sign in with the Google account for <strong class="q-ink" style="color:${LIGHT.ink};font-weight:600;">${safeEmail}</strong>. The invite is tied to that address, so another account won&rsquo;t get in.</p>
                      <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                        <tr>
                          <td class="q-button" style="background:${LIGHT.ink};border-radius:12px;">
                            <a href="${safeUrl}" style="display:inline-block;padding:12px 20px;font-family:${SANS};font-size:14px;font-weight:600;line-height:1;color:#ffffff;text-decoration:none;border-radius:12px;">Continue with Google</a>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                  <tr><td colspan="3" height="10" style="font-size:0;line-height:0;">&nbsp;</td></tr>
                </table>

                <p class="q-muted" style="margin:24px 0 0;font-size:13px;line-height:1.5;color:${LIGHT.muted};">See you there,<br />Qali</p>
              </td>
            </tr>
            <tr>
              <td align="center" style="padding:20px 12px 0;font-family:${SANS};">
                <p class="q-muted" style="margin:0;font-size:12px;line-height:1.5;color:${LIGHT.muted};">You&rsquo;re receiving this because ${safeEmail} was invited to Qali.<br /><a class="q-link" href="https://myqali.com" style="color:${LIGHT.muted};text-decoration:underline;">myqali.com</a> &middot; <a class="q-link" href="https://myqali.com/privacy" style="color:${LIGHT.muted};text-decoration:underline;">Privacy</a></p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;

  return { subject, html, text };
}
