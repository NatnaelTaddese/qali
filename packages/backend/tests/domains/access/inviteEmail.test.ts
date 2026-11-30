// @ts-expect-error Bun supplies its test module at runtime.
import { describe, expect, test } from "bun:test";

import { inviteEmail } from "../../../convex/domains/access/inviteEmail";

describe("inviteEmail", () => {
  test("leads with the Mac download, with the Apple logo on its button", () => {
    const mail = inviteEmail("jane@example.com", "https://app.example.com/login");
    expect(mail.subject).toBe("You're invited to Qali");
    expect(mail.html).toContain(
      'href="https://myqali.com/download/mac" style="display:inline-block;',
    );
    expect(mail.html).toContain(">Download the Mac app</a>");
    expect(mail.html).toContain('src="https://app.example.com/email/apple-white.png"');
    expect(mail.html).toContain('src="https://app.example.com/email/apple-dark.png"');
    expect(mail.html).toContain("Open Anyway");
    expect(mail.html).toContain("jane@example.com");
    expect(mail.text).toContain("Download the Mac app: https://myqali.com/download/mac");
    expect(mail.text).toContain("sign in with Google using jane@example.com");
    // The Mac app is the one path: no web sign-in line.
    expect(mail.html).not.toContain('href="https://app.example.com/login"');
    expect(mail.text).not.toContain("https://app.example.com/login");
  });

  test("draws the heading in Fraunces as an image, with the words as its alt", () => {
    const mail = inviteEmail("jane@example.com", "https://app.example.com/login");
    expect(mail.html).toContain('src="https://app.example.com/email/heading-ink.png"');
    expect(mail.html).toContain('src="https://app.example.com/email/heading-light.png"');
    expect(mail.html).toContain('alt="You&rsquo;re invited to Qali"');
    // Gmail's dark mode inverts colours but not images: there the light
    // heading and the logo are blended against what's behind them.
    expect(mail.html).toContain("u + .body .q-heading-light");
    expect(mail.html).toContain("u + .body .q-apple-light { mix-blend-mode: difference; }");
    expect(mail.html).toContain('<body class="body q-page"');
  });

  test("escapes the address in the HTML body", () => {
    const mail = inviteEmail('"><script>@x.com', "https://app.example.com/login");
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&quot;&gt;&lt;script&gt;@x.com");
  });

  test("loads the icon from the app's origin and carries a preheader", () => {
    const mail = inviteEmail("jane@example.com", "https://app.example.com/login");
    expect(mail.html).toContain('src="https://app.example.com/icon-192.png"');
    expect(mail.html).toContain(
      "Your invite is ready. Download Qali for Mac and sign in with jane@example.com.",
    );
    expect(mail.html).toContain('<meta name="color-scheme" content="light dark" />');
  });

  test("says Qali is in testing, thanks the reader and points to Discord", () => {
    const mail = inviteEmail("jane@example.com", "https://app.example.com/login");
    expect(mail.html).toContain(">Free while in testing</td>");
    expect(mail.text).toContain("it's free while it is");
    expect(mail.html).toContain("Thank you for your interest");
    expect(mail.html).toContain('href="https://myqali.com/discord"');
    expect(mail.text).toContain("Qali is still in testing");
    expect(mail.text).toContain(
      "Have a feature request or found a bug? Tell us on our Discord: https://myqali.com/discord",
    );
  });
});
