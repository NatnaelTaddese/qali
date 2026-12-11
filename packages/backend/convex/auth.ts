import { expo } from "@better-auth/expo";
import { createClient, type GenericCtx } from "@convex-dev/better-auth";
import { isRunMutationCtx } from "@convex-dev/better-auth/utils";
import { convex, crossDomain } from "@convex-dev/better-auth/plugins";
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api";
import { betterAuth } from "better-auth/minimal";
import { genericOAuth } from "better-auth/plugins";

import { env } from "@qali/env/server";

import { components, internal } from "./_generated/api";
import type { DataModel } from "./_generated/dataModel";
import authConfig from "./auth.config";
import { INVITE_REQUIRED, signupsOpen } from "./domains/access/model";
import { todoistOAuthConfig } from "./integrations/todoist/oauth";
import { nativeLinkForwardURL } from "./shared/nativeLinkCallback";

const siteUrl = env.SITE_URL;

// Origins the native app signs in from. Better Auth matches non-http origins
// by prefix, so "qali://" covers every deep link of a dev or release build
// (`qali:///…`) and "exp://" covers any Expo Go URL. Convex functions run
// without NODE_ENV, so @better-auth/expo never adds its own dev-only "exp://"
// entry; only deployments pointed at a local web app trust Expo Go.
// Parsed defensively: modules load without SITE_URL in unit tests.
const isLocalSite =
  URL.canParse(siteUrl ?? "") && new URL(siteUrl).hostname === "localhost";
const nativeOrigins = ["qali://", ...(isLocalSite ? ["exp://"] : [])];

export const authComponent = createClient<DataModel>(components.betterAuth);

function withErrorCode(url: string, code: string): string {
  return `${url}${url.includes("?") ? "&" : "?"}error=${code}`;
}

/**
 * Bind an account-link OAuth callback to the session that started it.
 *
 * The cross-domain plugin stores OAuth state in the database and skips Better
 * Auth's state cookie check, so a `/callback/google` request is tied to the
 * `state` parameter alone. For a plain sign-in that is harmless; for a link
 * flow it is not: the state names the user the new grant will be attached to,
 * and Better Auth's link branch never checks that the browser finishing the
 * flow belongs to that user. With `allowDifferentEmails` on (a second Google
 * account is by definition a different email) nothing else stops an attacker
 * from minting a link URL for their own account, handing it to a victim, and
 * receiving the victim's calendar grant when the victim consents.
 *
 * This hook runs before the callback handler, while the state row still
 * exists: if the state carries a `link`, the request must present a session
 * for that same user or the link is refused and the state consumed.
 *
 * A link started by a native app is the exception to refusing outright: the
 * browser can't hold the app's session, so the callback is forwarded to the
 * app's deep link with the state left in place, and the app replays it here
 * with its own session (see shared/nativeLinkCallback.ts). The replay carries
 * `expo-origin`, so a replay with the wrong session is refused, not
 * forwarded again.
 */
export const bindLinkCallbackToSession = createAuthMiddleware(async (ctx) => {
  // Social providers (Google) call back on /callback/:id; genericOAuth ones
  // (Todoist) on /oauth2/callback/:providerId. Both carry a link state.
  const generic = ctx.path === "/oauth2/callback/:providerId";
  if (ctx.path !== "/callback/:id" && !generic) return;
  const state = ctx.query?.state;
  if (typeof state !== "string" || !state) return;
  const row = await ctx.context.internalAdapter.findVerificationValue(state);
  // A missing or malformed state is the handler's own error to report.
  if (!row) return;
  let link: { userId: string } | undefined;
  let errorURL: string | undefined;
  let callbackURL: string | undefined;
  try {
    const data = JSON.parse(row.value) as {
      link?: { userId?: unknown };
      errorURL?: unknown;
      callbackURL?: unknown;
    };
    if (typeof data.errorURL === "string") errorURL = data.errorURL;
    if (typeof data.callbackURL === "string") callbackURL = data.callbackURL;
    if (data.link && data.link.userId !== undefined) {
      link = { userId: String(data.link.userId) };
    }
  } catch {
    return;
  }
  if (!link) return;
  const session = await getSessionFromCtx(ctx);
  if (session?.user.id === link.userId) return;
  // A replay from the app carries `expo-origin`; only the browser's first
  // arrival is forwarded, so a refused replay can't bounce back to the app.
  if (!ctx.headers?.has("expo-origin")) {
    const forward = nativeLinkForwardURL({
      callbackURL,
      providerId: generic ? ctx.params?.providerId : ctx.params?.id,
      route: generic ? "oauth2" : "social",
      query: ctx.query,
      nativeOrigins,
    });
    if (forward) throw ctx.redirect(forward);
  }
  await ctx.context.internalAdapter.deleteVerificationByIdentifier(state);
  throw ctx.redirect(
    withErrorCode(errorURL ?? `${siteUrl}/`, "link_session_mismatch"),
  );
});

function createAuth(ctx: GenericCtx<DataModel>) {
  return betterAuth({
    baseURL: env.CONVEX_SITE_URL,
    trustedOrigins: [siteUrl, ...nativeOrigins],
    database: authComponent.adapter(ctx),
    // Login is OAuth-only, so there is no cheap way to re-prove freshness;
    // without this, unlink-account (used by disconnect) rejects any session
    // older than Better Auth's default freshness window.
    session: { freshAge: 0 },
    // The browser never needs a raw Google token: every provider call goes
    // through the server-side credential broker (integrations/google/
    // credentials.ts), which calls `auth.api.getAccessToken` directly and is
    // unaffected by the HTTP router refusing these paths. Leaving them mounted
    // would let any script running in the app (or a stolen session token) turn
    // a session into a durable, session-independent Google refresh token.
    disabledPaths: ["/refresh-token", "/get-access-token", "/account-info"],
    hooks: { before: bindLinkCallbackToSession },
    // Invite-only sign-up. Better Auth creates a user only when an OAuth
    // callback matches no existing account, so this gate never touches a
    // current user signing in, nor a linked second Google account (linking
    // creates an account row, not a user). Throwing an APIError makes the
    // callback redirect to the flow's errorCallbackURL with
    // `?error=invite_required` and write nothing; its tokens are dropped.
    databaseHooks: {
      user: {
        create: {
          before: async (user) => {
            if (signupsOpen(env.SIGNUPS_OPEN)) return;
            const invited: boolean = await ctx.runQuery(
              internal.domains.access.invites.isInvited,
              { email: user.email },
            );
            if (!invited) {
              throw new APIError("FORBIDDEN", { message: INVITE_REQUIRED });
            }
          },
          after: async (user) => {
            if (!isRunMutationCtx(ctx)) return;
            try {
              await ctx.runMutation(
                internal.domains.access.invites.markAccepted,
                { email: user.email, userId: user.id },
              );
            } catch (error) {
              // Bookkeeping only; the account already exists.
              console.error("Couldn't mark the sign-up invite accepted", error);
            }
          },
        },
      },
    },
    account: {
      // Refresh tokens outlive sessions and are only revocable from Google's
      // side; encrypt them at rest so a dashboard view, snapshot export or
      // backup doesn't hand out live calendar access. Rows written before
      // this was enabled are read as-is and re-encrypted on their next refresh.
      encryptOAuthTokens: true,
      accountLinking: {
        enabled: true,
        // A second Google account is by definition a different email. The
        // email check is Better Auth's only cross-user guard on the link
        // callback, so disabling it is what makes bindLinkCallbackToSession
        // above necessary.
        allowDifferentEmails: true,
        trustedProviders: ["google"],
      },
    },
    socialProviders: {
      google: {
        clientId: env.GOOGLE_CLIENT_ID,
        clientSecret: env.GOOGLE_CLIENT_SECRET,
        // Request a refresh token so the backend can call Google APIs later.
        accessType: "offline",
        // Force the consent screen so a refresh token is (re)issued each time.
        prompt: "select_account consent",
        // Appended to the default openid/email/profile identity scopes.
        scope: [
          "https://www.googleapis.com/auth/calendar",
          "https://www.googleapis.com/auth/contacts.readonly",
          // Read auto-collected "Other contacts" — the source of avatars for
          // people the user has interacted with but never saved.
          "https://www.googleapis.com/auth/contacts.other.readonly",
        ],
      },
    },
    plugins: [
      // Must precede crossDomain. Both plugins rewrite the OAuth callback
      // redirect in after-hooks, which run in registration order with headers
      // merged between them: expo() turns `qali:///` into `qali:///?cookie=…`
      // (the only way the native client receives its session), and crossDomain
      // then appends `&ott=…`, which the native client ignores. crossDomain
      // cannot skip native callbacks itself because Google's redirect carries
      // no `expo-origin` header.
      expo(),
      crossDomain({ siteUrl }),
      convex({
        authConfig,
        jwksRotateOnTokenGenerationError: true,
      }),
      // Task providers linked to an existing user (link only, never sign-up).
      // An unconfigured provider is left out.
      genericOAuth({ config: taskOAuthConfigs() }),
    ],
  });
}

/** The genericOAuth providers this deployment has credentials for. */
function taskOAuthConfigs() {
  return [
    todoistOAuthConfig(env.TODOIST_CLIENT_ID, env.TODOIST_CLIENT_SECRET),
  ].filter((config) => config !== null);
}

/** Whether a genericOAuth provider can be linked here (its client id and
 * secret are set on the deployment). */
export function canLinkOAuthProvider(providerId: string): boolean {
  return taskOAuthConfigs().some((config) => config.providerId === providerId);
}

export { createAuth };
