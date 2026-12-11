/**
 * Todoist webhooks: a nudge that a user changed something in Todoist.
 *
 * Todoist signs each delivery with HMAC-SHA256 of the raw body, keyed with
 * the app's client secret, base64-encoded in `X-Todoist-Hmac-SHA256`. A
 * verified delivery is only ever used to schedule a pull for the account it
 * names; its payload is never applied, so the pull (and its cursor) stays the
 * one path changes come in by, and a dropped or reordered delivery costs
 * nothing but latency.
 */

/** Bodies larger than this are refused before hashing. */
export const MAX_WEBHOOK_BYTES = 256 * 1024;

const encoder = new TextEncoder();

function base64(bytes: ArrayBuffer): string {
  let binary = "";
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Equal-length strings compared without an early exit. */
function sameString(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function todoistSignature(body: string, secret: string): Promise<string> {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  return base64(await crypto.subtle.sign("HMAC", key, encoder.encode(body)));
}

/**
 * The Todoist user id a delivery is about, or null when it isn't a genuine,
 * well-formed delivery (bad or missing signature, not JSON, no user).
 */
export async function verifyTodoistWebhook(
  body: string,
  signature: string | null,
  secret: string,
): Promise<{ userId: string; event: string } | null> {
  if (!signature || body.length > MAX_WEBHOOK_BYTES) return null;
  if (!sameString(await todoistSignature(body, secret), signature.trim())) return null;
  let payload: { user_id?: unknown; event_name?: unknown };
  try {
    payload = JSON.parse(body) as typeof payload;
  } catch {
    return null;
  }
  const userId = payload.user_id;
  if ((typeof userId !== "string" && typeof userId !== "number") || userId === "") return null;
  return {
    userId: String(userId),
    event: typeof payload.event_name === "string" ? payload.event_name : "",
  };
}
