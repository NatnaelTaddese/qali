// @ts-expect-error Bun supplies its test module at runtime.
import { describe, expect, test } from "bun:test";

import { todoistSignature, verifyTodoistWebhook } from "../../../convex/integrations/todoist/webhook";

const SECRET = "client-secret";
const body = JSON.stringify({ event_name: "item:added", user_id: "2671355", event_data: { id: "x" } });

describe("verifyTodoistWebhook", () => {
  test("accepts a delivery signed with the client secret", async () => {
    const signature = await todoistSignature(body, SECRET);
    expect(await verifyTodoistWebhook(body, signature, SECRET)).toEqual({
      userId: "2671355",
      event: "item:added",
    });
  });

  test("matches Todoist's base64 HMAC-SHA256 of the raw body", async () => {
    // HMAC-SHA256("key", "The quick brown fox jumps over the lazy dog").
    expect(await todoistSignature("The quick brown fox jumps over the lazy dog", "key")).toBe(
      "97yD9DBThCSxMpjmqm+xQ+9NWaFJRhdZl0edvC0aPNg=",
    );
  });

  test("refuses a wrong, missing or other-secret signature", async () => {
    expect(await verifyTodoistWebhook(body, null, SECRET)).toBeNull();
    expect(await verifyTodoistWebhook(body, "nope", SECRET)).toBeNull();
    const other = await todoistSignature(body, "another-secret");
    expect(await verifyTodoistWebhook(body, other, SECRET)).toBeNull();
  });

  test("refuses a body changed after signing", async () => {
    const signature = await todoistSignature(body, SECRET);
    const changed = body.replace("2671355", "9999999");
    expect(await verifyTodoistWebhook(changed, signature, SECRET)).toBeNull();
  });

  test("refuses signed bodies with no user", async () => {
    const empty = JSON.stringify({ event_name: "item:added" });
    expect(await verifyTodoistWebhook(empty, await todoistSignature(empty, SECRET), SECRET)).toBeNull();
    const notJson = "hello";
    expect(await verifyTodoistWebhook(notJson, await todoistSignature(notJson, SECRET), SECRET)).toBeNull();
  });

  test("accepts a numeric user id", async () => {
    const numeric = JSON.stringify({ event_name: "item:updated", user_id: 42 });
    const result = await verifyTodoistWebhook(numeric, await todoistSignature(numeric, SECRET), SECRET);
    expect(result?.userId).toBe("42");
  });
});
