import resendTest from "@convex-dev/resend/test";
import { convexTest } from "convex-test";
import { afterEach, describe, expect, test, vi } from "vitest";

import { internal } from "../../../convex/_generated/api";
import schema from "../../../convex/schema";

import { modules } from "../../testModules";

const invites = internal.domains.access.invites;

/** The allowlist the sign-up hook in auth.ts consults: invite, look up,
 * accept, revoke. */
describe("sign-up invites", () => {
  test("an invited email is allowed, any other is not", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(invites.invite, { emails: ["Jane.Doe@gmail.com"] });

    // Google may report the same mailbox without the dots.
    expect(await t.query(invites.isInvited, { email: "janedoe@gmail.com" })).toBe(true);
    expect(await t.query(invites.isInvited, { email: "someone@gmail.com" })).toBe(false);
  });

  test("inviting is idempotent and reports repeats", async () => {
    const t = convexTest(schema, modules);
    const first = await t.mutation(invites.invite, {
      emails: ["a@example.com", "A@example.com", "b@example.com"],
      note: "beta",
    });
    expect(first).toEqual({
      invited: ["a@example.com", "b@example.com"],
      alreadyInvited: [],
      emailed: [],
    });
    const second = await t.mutation(invites.invite, { emails: ["b@example.com"] });
    expect(second).toEqual({
      invited: [],
      alreadyInvited: ["b@example.com"],
      emailed: [],
    });

    const rows = await t.query(invites.list, {});
    expect(rows.map((row) => row.email).sort()).toEqual([
      "a@example.com",
      "b@example.com",
    ]);
  });

  test("keeps a Gmail address as given for people, matching it without dots", async () => {
    const t = convexTest(schema, modules);
    const res = await t.mutation(invites.invite, {
      emails: [" Jane.Doe@gmail.com", "janedoe@gmail.com"],
    });
    // One mailbox, one invite, named the way it was first given.
    expect(res.invited).toEqual(["jane.doe@gmail.com"]);
    expect((await t.query(invites.list, {})).map((row) => row.email)).toEqual([
      "jane.doe@gmail.com",
    ]);
    expect(await t.query(invites.isInvited, { email: "janedoe@gmail.com" })).toBe(true);
  });

  test("an invite from before displayEmail learns the address as given", async () => {
    const t = convexTest(schema, modules);
    await t.run((ctx) =>
      ctx.db.insert("signupInvites", { email: "janedoe@gmail.com", createdAt: 1 }),
    );
    const res = await t.mutation(invites.invite, { emails: ["jane.doe@gmail.com"] });
    expect(res.alreadyInvited).toEqual(["jane.doe@gmail.com"]);
    const rows = await t.run((ctx) => ctx.db.query("signupInvites").collect());
    expect(rows).toHaveLength(1);
    expect(rows[0]?.displayEmail).toBe("jane.doe@gmail.com");
  });

  test("rejects a malformed address without inviting the rest", async () => {
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(invites.invite, { emails: ["ok@example.com", "nope"] }),
    ).rejects.toThrow("Not an email address: nope");
    expect(await t.query(invites.list, {})).toEqual([]);
  });

  test("markAccepted stamps the invite once", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(invites.invite, { emails: ["a@example.com"] });
    await t.mutation(invites.markAccepted, { email: "A@example.com", userId: "u1" });
    await t.mutation(invites.markAccepted, { email: "a@example.com", userId: "u2" });

    const row = await t.run((ctx) => ctx.db.query("signupInvites").unique());
    expect(row?.acceptedUserId).toBe("u1");
    expect(row?.acceptedAt).toBeTypeOf("number");
  });

  test("revoke removes the invite", async () => {
    const t = convexTest(schema, modules);
    await t.mutation(invites.invite, { emails: ["a@example.com"] });
    expect(await t.mutation(invites.revoke, { email: "a@example.com" })).toBe(true);
    expect(await t.query(invites.isInvited, { email: "a@example.com" })).toBe(false);
    expect(await t.mutation(invites.revoke, { email: "a@example.com" })).toBe(false);
  });
});

describe("invite emails", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  function setup() {
    vi.stubEnv("RESEND_API_KEY", "re_test");
    vi.stubEnv("SITE_URL", "https://app.example.com");
    const t = convexTest(schema, modules);
    resendTest.register(t);
    return t;
  }

  test("notify emails each new invite once", async () => {
    const t = setup();
    const first = await t.mutation(invites.invite, {
      emails: ["a@example.com"],
      notify: true,
    });
    expect(first.emailed).toEqual(["a@example.com"]);

    const again = await t.mutation(invites.invite, {
      emails: ["a@example.com"],
      notify: true,
    });
    expect(again).toEqual({
      invited: [],
      alreadyInvited: ["a@example.com"],
      emailed: [],
    });
    const rows = await t.query(invites.list, {});
    expect(rows[0]?.notifiedAt).toBeTypeOf("number");
  });

  test("notify reaches an earlier silent invite, but not one already used", async () => {
    const t = setup();
    await t.mutation(invites.invite, { emails: ["quiet@example.com", "used@example.com"] });
    await t.mutation(invites.markAccepted, { email: "used@example.com", userId: "u1" });

    const res = await t.mutation(invites.invite, {
      emails: ["quiet@example.com", "used@example.com"],
      notify: true,
    });
    expect(res.emailed).toEqual(["quiet@example.com"]);
  });

  test("refuses to notify without a Resend key, before inviting anyone", async () => {
    vi.stubEnv("RESEND_API_KEY", undefined);
    const t = convexTest(schema, modules);
    await expect(
      t.mutation(invites.invite, { emails: ["a@example.com"], notify: true }),
    ).rejects.toThrow("RESEND_API_KEY");
    expect(await t.query(invites.list, {})).toEqual([]);
  });

  test("inviteFromWaitlist takes the oldest uninvited entries", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      for (const email of ["first@example.com", "second@example.com", "third@example.com"]) {
        await ctx.db.insert("waitlist", { email, createdAt: 1 });
      }
    });
    await t.mutation(invites.invite, { emails: ["first@example.com"] });

    const res = await t.mutation(invites.inviteFromWaitlist, { count: 1, notify: true });
    expect(res).toEqual({
      invited: ["second@example.com"],
      alreadyInvited: [],
      emailed: ["second@example.com"],
    });
    // The waitlist itself is left alone.
    const waitlist = await t.run((ctx) => ctx.db.query("waitlist").collect());
    expect(waitlist).toHaveLength(3);
  });

  test("waitlist lists each address once, oldest first, with its invite's state", async () => {
    const t = setup();
    await t.run(async (ctx) => {
      const rows: Array<[string, string]> = [
        ["waiting@example.com", "www"],
        ["Jane.Doe@gmail.com", "mac"],
        ["Silent@example.com", "web-login"],
        ["emailed@example.com", "mac"],
        ["joined@example.com", "www"],
        // A repeat (case and spaces) and a malformed entry are dropped.
        [" WAITING@example.com ", "mac"],
        ["nope", "www"],
      ];
      for (const [email, source] of rows) {
        await ctx.db.insert("waitlist", { email, source, createdAt: 1 });
      }
    });
    await t.mutation(invites.invite, { emails: ["silent@example.com"] });
    await t.mutation(invites.invite, {
      emails: ["emailed@example.com", "joined@example.com"],
      notify: true,
    });
    await t.mutation(invites.markAccepted, { email: "joined@example.com", userId: "u1" });

    const rows = await t.query(invites.waitlist, {});
    expect(rows.map(({ email, source, status }) => ({ email, source, status }))).toEqual([
      { email: "waiting@example.com", source: "www", status: "waiting" },
      { email: "jane.doe@gmail.com", source: "mac", status: "waiting" },
      { email: "silent@example.com", source: "web-login", status: "invited" },
      { email: "emailed@example.com", source: "mac", status: "emailed" },
      { email: "joined@example.com", source: "www", status: "joined" },
    ]);
  });
});
