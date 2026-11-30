/** The "you're invited" email. Pure, so its wording and escaping are tested
 * without a deployment.
 *
 * Leads with the Mac app: the invitation, on the login card's event-6 tint
 * with its accent rail, holds a "Download the Mac app" button carrying the
 * Apple logo (the newest build, via myqali.com/download/mac) and the install
 * note the app needs while it isn't notarized. Email-safe throughout:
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

/** Redirects to the newest release's disk image (apps/www/public/_redirects),
 * so a link in an old email still fetches the current build. */
export const MAC_DOWNLOAD_URL = "https://myqali.com/download/mac";

/** Redirects to the Qali Discord invite (apps/www/public/_redirects), so the
 * invite can be replaced (Discord invites can expire) without breaking the
 * link in emails already sent. */
export const DISCORD_URL = "https://myqali.com/discord";

/**
 * @param email The invited address, as the invite stores it.
 * @param signInUrl The web app's login page; its origin serves the email's
 *   images (apps/web/public: the app icon and email/apple-*.png).
 * @param assetOrigin Where those images are served, if not that origin.
 * @param downloadUrl The newest Mac build.
 * @param discordUrl Where testers send feature requests and bug reports.
 */
export function inviteEmail(
  email: string,
  signInUrl: string,
  assetOrigin = new URL(signInUrl).origin,
  downloadUrl = MAC_DOWNLOAD_URL,
  discordUrl = DISCORD_URL,
): InviteEmail {
  const subject = "You're invited to Qali";
  const preheader = `Your invite is ready. Download Qali for Mac and sign in with ${email}.`;

  const text = [
    "You're invited to Qali",
    "",
    "Your invite is ready. Qali is one calendar for all of your time: every Google calendar, booking link and reminder in a single week, on the web and on your Mac.",
    "",
    `Download the Mac app: ${downloadUrl}`,
    "",
    `Then sign in with Google using ${email}, the address your invite is for.`,
    "",
    "For Macs with Apple silicon on macOS 26.2 or later. If macOS blocks the first launch, open System Settings > Privacy & Security and choose Open Anyway. After that, Qali updates itself.",
    "",
    "Qali is still in testing, and it's free while it is. You may run into rough edges along the way. Thank you for your interest, and for trying it this early.",
    "",
    `Have a feature request or found a bug? Tell us on our Discord: ${discordUrl}`,
    "",
    "See you there,",
    "Qali",
    "",
    `You're receiving this because ${email} was invited to Qali.`,
    "https://myqali.com",
  ].join("\n");

  const safeEmail = escapeHtml(email);
  const safeDownloadUrl = escapeHtml(downloadUrl);
  const iconUrl = escapeHtml(`${assetOrigin}/icon-192.png`);
  // The Apple logo (thesvg's "apple"), as PNGs: mail clients don't render SVG.
  // White on the black button; the dark palette's light button swaps in the
  // dark one. Clients without dark-mode CSS keep the white.
  const appleLight = escapeHtml(`${assetOrigin}/email/apple-white.png`);
  const appleDark = escapeHtml(`${assetOrigin}/email/apple-dark.png`);
  // The heading in Fraunces (see the <h1>), 291x34 at 3x.
  const headingInk = escapeHtml(`${assetOrigin}/email/heading-ink.png`);
  const headingLight = escapeHtml(`${assetOrigin}/email/heading-light.png`);
  const safeDiscordUrl = escapeHtml(discordUrl);
  const safePreheader = escapeHtml(preheader);

  const html = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <meta name="supported-color-schemes" content="light dark" />
    <title>${subject}</title>
    <!-- Gmail's apps ignore prefers-color-scheme and invert colours
         themselves in dark mode: the black button turns white but the white
         logo image doesn't, and vanishes. \`u + .body\` matches only in Gmail
         (it puts a <u> before the body's wrapper); there the logo is drawn
         as the difference with the button behind it, so it's always the
         button's opposite, and the heading likewise (see the <h1>). Its
         own block, as Gmail drops a whole <style> it can't parse. -->
    <style>
      u + .body .q-apple-light { mix-blend-mode: difference; }
      u + .body .q-heading-ink { display: none !important; }
      u + .body .q-heading-light { display: block !important; mix-blend-mode: difference; }
    </style>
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
        .q-pill { border-color: #3a3a3a !important; color: ${DARK.muted} !important; }
        .q-apple-light { display: none !important; }
        .q-apple-dark { display: inline-block !important; }
        .q-heading-ink { display: none !important; }
        .q-heading-light { display: block !important; }
      }
      @media (max-width: 520px) {
        .q-surface-pad { padding: 28px 20px !important; }
      }
    </style>
  </head>
  <body class="body q-page" style="margin:0;padding:0;background:${LIGHT.page};">
    <div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all;">${safePreheader}</div>
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" class="q-page" style="background:${LIGHT.page};">
      <tr>
        <td align="center" style="padding:40px 16px;">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:480px;">
            <tr>
              <td class="q-surface q-surface-pad" style="background:${LIGHT.surface};border:1px solid ${LIGHT.hairline};border-radius:20px;padding:36px 32px;font-family:${SANS};">
                <img src="${iconUrl}" width="44" height="44" alt="Qali" class="q-icon" style="display:block;border:1px solid ${LIGHT.hairline};border-radius:11px;" />
                <!-- The landing page's eyebrow pill, saying where Qali is. -->
                <table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin-top:20px;">
                  <tr>
                    <td class="q-pill" style="border:1px solid ${LIGHT.hairline};border-radius:999px;padding:4px 10px;font-family:${SANS};font-size:12px;line-height:1;font-weight:500;color:${LIGHT.muted};">Free while in testing</td>
                  </tr>
                </table>
                <!-- The heading is a picture of itself in Fraunces: no mail
                     client loads web fonts everywhere, Gmail none at all. Dark
                     ink by default, the light one for the dark palette, and in
                     Gmail the light one drawn as a difference with the card,
                     which comes out dark on its light card and light on its
                     inverted dark one. The alt text, styled, stands in while
                     images are off. -->
                <h1 class="q-ink" style="margin:12px 0 6px;font-family:${SERIF};font-size:28px;line-height:34px;font-weight:700;color:${LIGHT.ink};"><img src="${headingInk}" width="291" height="34" alt="You&rsquo;re invited to Qali" class="q-heading-ink" style="display:block;max-width:100%;height:auto;border:0;font-family:${SERIF};font-size:28px;line-height:34px;font-weight:700;color:${LIGHT.ink};" /><img src="${headingLight}" width="291" height="34" alt="You&rsquo;re invited to Qali" class="q-heading-light" style="display:none;max-width:100%;height:auto;border:0;mso-hide:all;" /></h1>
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
                      <p class="q-muted" style="margin:0 0 18px;font-size:13px;line-height:1.5;color:${LIGHT.muted};">Download Qali for Mac, then sign in with Google using <strong class="q-ink" style="color:${LIGHT.ink};font-weight:600;">${safeEmail}</strong>, the address your invite is for.</p>
                      <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                        <tr>
                          <td class="q-button" style="background:${LIGHT.ink};border-radius:12px;">
                            <a href="${safeDownloadUrl}" style="display:inline-block;padding:11px 20px 11px 16px;font-family:${SANS};font-size:14px;font-weight:600;line-height:16px;color:#ffffff;text-decoration:none;border-radius:12px;"><img src="${appleLight}" width="13" height="16" alt="" class="q-apple-light" style="display:inline-block;vertical-align:top;margin-right:8px;border:0;" /><img src="${appleDark}" width="13" height="16" alt="" class="q-apple-dark" style="display:none;vertical-align:top;margin-right:8px;border:0;mso-hide:all;" />Download the Mac app</a>
                          </td>
                        </tr>
                      </table>
                    </td>
                  </tr>
                  <tr><td colspan="3" height="10" style="font-size:0;line-height:0;">&nbsp;</td></tr>
                </table>

                <!-- Install note, under the invite box rather than in it, so the
                     box holds just the invitation and its button. -->
                <p class="q-muted" style="margin:14px 0 0;font-size:12px;line-height:1.5;color:${LIGHT.muted};">For Macs with Apple silicon on macOS 26.2 or later. If macOS blocks the first launch, open System Settings &rsaquo; Privacy &amp; Security and choose Open Anyway. After that, Qali updates itself.</p>
                <p class="q-muted" style="margin:24px 0 0;font-size:13px;line-height:1.55;color:${LIGHT.muted};">Qali is still in testing, and it&rsquo;s <strong class="q-ink" style="color:${LIGHT.ink};font-weight:600;">free</strong> while it is. You may run into rough edges along the way. Thank you for your interest, and for trying it this early.</p>
                <p class="q-muted" style="margin:12px 0 0;font-size:13px;line-height:1.55;color:${LIGHT.muted};">Have a feature request or found a bug? <a class="q-ink" href="${safeDiscordUrl}" style="color:${LIGHT.ink};font-weight:600;text-decoration:underline;">Tell us on our Discord</a>.</p>
                <p class="q-muted" style="margin:20px 0 0;font-size:13px;line-height:1.5;color:${LIGHT.muted};">See you there,<br />Qali</p>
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
