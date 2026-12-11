/** The task credential broker: the single place a plugin's token is found.
 * Tokens are resolved at use time through Better Auth, which owns the OAuth
 * refresh, so no secret ever lands in an app table. */

import type { GenericCtx } from "@convex-dev/better-auth";

import type { DataModel, Doc } from "../../_generated/dataModel";
import { createAuth } from "../../auth";
import { ProviderError } from "../calendar/errors";
import type { TaskProviderPlugin } from "./types";

export async function taskCredentialFor(
  ctx: GenericCtx<DataModel>,
  plugin: TaskProviderPlugin,
  connection: Doc<"taskConnections">,
): Promise<{ accessToken?: string }> {
  switch (plugin.auth.kind) {
    case "none":
      return {};
    case "betterAuth": {
      let accessToken: string | undefined;
      try {
        ({ accessToken } = await createAuth(ctx).api.getAccessToken({
          body: {
            providerId: plugin.auth.providerId,
            userId: connection.userId,
            accountId: connection.credentialRef,
          },
        }));
      } catch (cause) {
        throw new ProviderError("authentication", `${plugin.name} sign-in is no longer valid`, {
          cause,
        });
      }
      if (!accessToken) {
        throw new ProviderError("authentication", `No ${plugin.name} access token`);
      }
      return { accessToken };
    }
  }
}
