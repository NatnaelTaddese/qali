// @ts-expect-error Bun supplies its test module at runtime.
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { expo } from "@better-auth/expo";
import { crossDomain } from "@convex-dev/better-auth/plugins";
import { betterAuth } from "better-auth";
import { memoryAdapter } from "better-auth/adapters/memory";
import { genericOAuth } from "better-auth/plugins";

import { FakeTodoist } from "../integrations/todoist/fakeTodoist";

/**
 * Linking a Todoist account on a real Better Auth instance with the
 * production link guard and Todoist config. The token exchange and the user
 * lookup are served by an in-memory Todoist.
 */

const SITE = "http://localhost:3001";
const BASE = "http://localhost:3211";

const todoist = new FakeTodoist();
const db = { user: [], session: [], account: [], verification: [] } as Record<string, unknown[]>;
let auth: Awaited<ReturnType<typeof makeAuth>>;

async function makeAuth() {
  const { bindLinkCallbackToSession } = await import("../../convex/auth");
  const { todoistOAuthConfig } = await import("../../convex/integrations/todoist/oauth");
  return betterAuth({
    baseURL: BASE,
    secret: "test-secret-test-secret-test-secret",
    trustedOrigins: [SITE, "qali://"],
    database: memoryAdapter(db),
    emailAndPassword: { enabled: true },
    hooks: { before: bindLinkCallbackToSession },
    account: { accountLinking: { enabled: true, allowDifferentEmails: true } },
    // In production's order (see auth.ts).
    plugins: [
      expo(),
      crossDomain({ siteUrl: SITE }),
      genericOAuth({ config: [todoistOAuthConfig("id", "secret", todoist.fetch)!] }),
    ],
  });
}

async function signUp(email: string): Promise<string> {
  const response = await auth.handler(
    new Request(`${BASE}/api/auth/sign-up/email`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: SITE },
      body: JSON.stringify({ email, password: "password1234", name: email }),
    }),
  );
  expect(response.status).toBe(200);
  return (response.headers.get("set-cookie") ?? "").match(/better-auth\.session_token=[^;]+/)![0];
}

async function authorizeUrl(path: string, session: string | null, body: object): Promise<URL> {
  const response = await auth.handler(
    new Request(`${BASE}/api/auth${path}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: SITE,
        ...(session ? { cookie: session } : {}),
      },
      body: JSON.stringify(body),
    }),
  );
  expect(response.status).toBe(200);
  return new URL(((await response.json()) as { url: string }).url);
}

async function callback(
  state: string,
  session?: string,
  headers: Record<string, string> = {},
): Promise<URL> {
  return await callbackQuery(`code=abc&state=${state}`, { ...headers, ...(session ? { cookie: session } : {}) });
}

async function callbackQuery(query: string, headers: Record<string, string> = {}): Promise<URL> {
  const response = await auth.handler(
    new Request(`${BASE}/api/auth/oauth2/callback/todoist?${query}`, { headers }),
  );
  expect(response.status).toBe(302);
  return new URL(response.headers.get("location")!);
}

const realFetch = globalThis.fetch;

beforeAll(async () => {
  // Todoist's token endpoint: any code becomes the fake's good token.
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.href === "https://api.todoist.com/oauth/access_token") {
      return Response.json({ access_token: todoist.token, token_type: "Bearer" });
    }
    return realFetch(input, init);
  }) as typeof fetch;
  process.env.SITE_URL ??= SITE;
  process.env.CONVEX_SITE_URL ??= BASE.replace("localhost", "test.convex.site");
  process.env.GOOGLE_CLIENT_ID ??= "id";
  process.env.GOOGLE_CLIENT_SECRET ??= "secret";
  auth = await makeAuth();
});

afterAll(() => {
  globalThis.fetch = realFetch;
});

describe("todoist account linking", () => {
  test("links to the signed-in user with Todoist's comma-separated scopes", async () => {
    const session = await signUp("owner@example.com");
    const authorize = await authorizeUrl("/oauth2/link", session, {
      providerId: "todoist",
      callbackURL: `${SITE}/?linked=todoist`,
      errorCallbackURL: `${SITE}/?linkError=todoist`,
    });
    expect(authorize.host).toBe("app.todoist.com");
    expect(authorize.searchParams.get("scope")).toBe("data:read_write,data:delete");
    expect(authorize.searchParams.get("redirect_uri")).toBe(`${BASE}/api/auth/oauth2/callback/todoist`);

    const done = await callback(authorize.searchParams.get("state")!, session);
    expect(done.searchParams.get("linked")).toBe("todoist");
    const owner = (db.user as { id: string; email: string }[]).find((u) => u.email === "owner@example.com")!;
    expect(db.account).toContainEqual(
      expect.objectContaining({ providerId: "todoist", accountId: "u1", userId: owner.id }),
    );
  });

  test("a link callback in a browser without that session is refused", async () => {
    const attacker = await signUp("attacker@example.com");
    const victim = await signUp("victim@example.com");
    const authorize = await authorizeUrl("/oauth2/link", attacker, {
      providerId: "todoist",
      callbackURL: `${SITE}/?linked=todoist`,
      errorCallbackURL: `${SITE}/?linkError=todoist`,
    });
    const refused = await callback(authorize.searchParams.get("state")!, victim);
    expect(refused.searchParams.get("error")).toBe("link_session_mismatch");
    const attackerId = (db.user as { id: string; email: string }[]).find(
      (u) => u.email === "attacker@example.com",
    )!.id;
    expect(db.account).not.toContainEqual(expect.objectContaining({ providerId: "todoist", userId: attackerId }));
  });

  test("a link from the Mac app is forwarded to it and replayed with its session", async () => {
    const session = await signUp("native@example.com");
    const response = await auth.handler(
      new Request(`${BASE}/api/auth/oauth2/link`, {
        method: "POST",
        headers: { "content-type": "application/json", "expo-origin": "qali://", cookie: session },
        body: JSON.stringify({
          providerId: "todoist",
          callbackURL: "qali:///?linked=todoist",
          errorCallbackURL: "qali:///?linkError=todoist",
        }),
      }),
    );
    expect(response.status).toBe(200);
    const state = new URL(((await response.json()) as { url: string }).url).searchParams.get("state")!;

    // Todoist's redirect lands in a browser that has no Qali session.
    const forward = await callback(state);
    expect(forward.protocol).toBe("qali:");
    expect(forward.pathname).toBe("/link-callback/oauth2/todoist");
    expect(forward.searchParams.get("state")).toBe(state);

    todoist.userId = "u3";
    todoist.email = "native-todoist@example.com";
    const done = await callbackQuery(forward.search.slice(1), { "expo-origin": "qali://", cookie: session });
    expect(`${done.protocol}//${done.pathname}`).toBe("qali:///");
    expect(done.searchParams.get("linked")).toBe("todoist");
    const owner = (db.user as { id: string; email: string }[]).find((u) => u.email === "native@example.com")!;
    expect(db.account).toContainEqual(
      expect.objectContaining({ providerId: "todoist", accountId: "u3", userId: owner.id }),
    );
  });

  test("a forwarded link replayed from someone else's app is refused", async () => {
    const owner = await signUp("native-owner@example.com");
    const other = await signUp("native-other@example.com");
    const response = await auth.handler(
      new Request(`${BASE}/api/auth/oauth2/link`, {
        method: "POST",
        headers: { "content-type": "application/json", "expo-origin": "qali://", cookie: owner },
        body: JSON.stringify({
          providerId: "todoist",
          callbackURL: "qali:///?linked=todoist",
          errorCallbackURL: "qali:///?linkError=todoist",
        }),
      }),
    );
    const state = new URL(((await response.json()) as { url: string }).url).searchParams.get("state")!;
    const forward = await callback(state);
    const refused = await callbackQuery(forward.search.slice(1), { "expo-origin": "qali://", cookie: other });
    expect(refused.searchParams.get("error")).toBe("link_session_mismatch");
  });

  test("Todoist can't create a Qali account", async () => {
    const before = db.user.length;
    const authorize = await authorizeUrl("/sign-in/oauth2", null, {
      providerId: "todoist",
      callbackURL: `${SITE}/`,
      errorCallbackURL: `${SITE}/?failed=todoist`,
    });
    // A Todoist account linked to no one.
    todoist.userId = "u2";
    todoist.email = "stranger@example.com";
    const refused = await callback(authorize.searchParams.get("state")!);
    expect(refused.searchParams.get("error")).toBe("signup_disabled");
    expect(db.user.length).toBe(before);
  });
});
