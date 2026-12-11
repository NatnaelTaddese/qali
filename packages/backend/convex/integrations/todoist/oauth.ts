/**
 * Todoist sign-in, as a Better Auth genericOAuth provider. It only ever
 * *links* a Todoist account to an existing Qali user (sign-up is off), and
 * Better Auth keeps the tokens (encrypted, refreshed on use); the task
 * credential broker reads them by account id.
 *
 * Set TODOIST_CLIENT_ID and TODOIST_CLIENT_SECRET on a deployment to enable
 * it; the app's redirect URL in Todoist's App Management console is
 * `${CONVEX_SITE_URL}/api/auth/oauth2/callback/todoist`.
 */

import type { GenericOAuthConfig } from "better-auth/plugins";

import { TODOIST_API } from "./api";
import { TODOIST_PROVIDER_ID } from "./plugin";

export function todoistOAuthConfig(
  clientId: string | undefined,
  clientSecret: string | undefined,
  fetchImpl: typeof fetch = (...args) => fetch(...args),
): GenericOAuthConfig | null {
  if (!clientId || !clientSecret) return null;
  return {
    providerId: TODOIST_PROVIDER_ID,
    clientId,
    clientSecret,
    authorizationUrl: "https://app.todoist.com/oauth/authorize",
    tokenUrl: "https://api.todoist.com/oauth/access_token",
    // Todoist separates scopes with commas, and Better Auth joins the list
    // with spaces: one entry keeps the commas intact.
    scopes: ["data:read_write,data:delete"],
    authentication: "post",
    // A Todoist account never creates a Qali user; it is only linked.
    disableSignUp: true,
    getUserInfo: async (tokens) => {
      const response = await fetchImpl(`${TODOIST_API}/user`, {
        headers: { Authorization: `Bearer ${tokens.accessToken}` },
      });
      if (!response.ok) return null;
      const user = (await response.json()) as {
        id?: string | number;
        email?: string;
        full_name?: string;
        avatar_big?: string;
      };
      if (user.id === undefined || !user.email) return null;
      return {
        id: String(user.id),
        email: user.email,
        name: user.full_name || user.email,
        image: user.avatar_big,
        // Todoist doesn't say; never let it vouch for an address.
        emailVerified: false,
      };
    },
  };
}
