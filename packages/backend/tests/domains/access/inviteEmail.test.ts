// @ts-expect-error Bun supplies its test module at runtime.
import { describe, expect, test } from "bun:test";

import { inviteEmail } from "../../../convex/domains/access/inviteEmail";

describe("inviteEmail", () => {
  test("links to the login page and names the invited address", () => {
    const mail = inviteEmail("jane@example.com", "https://app.example.com/login");
    expect(mail.subject).toBe("You're invited to Qali");
    expect(mail.text).toContain("https://app.example.com/login");
    expect(mail.text).toContain("jane@example.com");
    expect(mail.html).toContain('href="https://app.example.com/login"');
    expect(mail.html).toContain("jane@example.com");
  });

  test("escapes the address in the HTML body", () => {
    const mail = inviteEmail('"><script>@x.com', "https://app.example.com/login");
    expect(mail.html).not.toContain("<script>");
    expect(mail.html).toContain("&quot;&gt;&lt;script&gt;@x.com");
  });

  test("loads the icon from the app's origin and carries a preheader", () => {
    const mail = inviteEmail("jane@example.com", "https://app.example.com/login");
    expect(mail.html).toContain('src="https://app.example.com/icon-192.png"');
    expect(mail.html).toContain("Your invite is ready. Sign in with jane@example.com");
    expect(mail.html).toContain('<meta name="color-scheme" content="light dark" />');
    expect(mail.html).toContain(">Continue with Google</a>");
  });
});
