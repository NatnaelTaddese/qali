/** Outbound transactional email through the Resend component, which queues,
 * batches and retries sends durably. myqali.com is verified in Resend; the
 * key lives in the deployment's RESEND_API_KEY. */

import { Resend } from "@convex-dev/resend";

import { env } from "@qali/env/server";

import { components } from "../_generated/api";

/** The Resend client, built per use so it reads RESEND_API_KEY at send time
 * (the deployment's env, or a test's stub) rather than at module load. */
export function resend(): Resend {
  return new Resend(components.resend, {
    apiKey: env.RESEND_API_KEY,
    // The component defaults to test mode, which only delivers to Resend's
    // test addresses. Mail goes out only on an operator's explicit request
    // (see domains/access/invites.ts), so real delivery is the point.
    testMode: false,
  });
}

export const EMAIL_FROM = "Qali <updates@myqali.com>";

/** Whether this deployment can send email. Callers skip the send (and say
 * so) rather than enqueue mail the component could never deliver. */
export function emailConfigured(): boolean {
  return env.RESEND_API_KEY !== undefined;
}
