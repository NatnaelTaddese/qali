import { httpRouter } from "convex/server";

import { internal } from "./_generated/api";
import { httpAction } from "./_generated/server";
import { authComponent, createAuth } from "./auth";
import { MAX_WEBHOOK_BYTES, verifyTodoistWebhook } from "./integrations/todoist/webhook";
import { TODOIST_PROVIDER_ID } from "./integrations/todoist/plugin";

const http = httpRouter();

authComponent.registerRoutes(http, createAuth, { cors: true });

// Todoist's webhook (App Management console > Webhooks, callback URL
// `${CONVEX_SITE_URL}/webhooks/todoist`). A verified delivery only schedules
// a pull for the account it names; see integrations/todoist/webhook.ts.
http.route({
  path: "/webhooks/todoist",
  method: "POST",
  handler: httpAction(async (ctx, request) => {
    const secret = process.env.TODOIST_CLIENT_SECRET;
    if (!secret) return new Response(null, { status: 404 });
    const length = Number(request.headers.get("content-length") ?? 0);
    if (length > MAX_WEBHOOK_BYTES) return new Response(null, { status: 413 });
    const body = await request.text();
    const delivery = await verifyTodoistWebhook(
      body,
      request.headers.get("x-todoist-hmac-sha256"),
      secret,
    );
    if (!delivery) return new Response(null, { status: 401 });
    await ctx.runMutation(internal.domains.tasks.sync.noteRemoteChange, {
      provider: TODOIST_PROVIDER_ID,
      providerAccountId: delivery.userId,
    });
    // 200 for unknown accounts too: Todoist retries anything else.
    return new Response(null, { status: 200 });
  }),
});

export default http;
