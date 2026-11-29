import { convexTest } from "convex-test";
import { expect, test } from "vitest";

import { internal } from "../../../convex/_generated/api";
import { MAX_BLOCK_TEXT, MAX_BLOCKS_PER_MESSAGE } from "../../../convex/domains/assistant/budget";
import { monthlyUsageAt } from "../../../convex/domains/assistant/data";
import schema from "../../../convex/schema";

import { modules } from "../../testModules";

test("monthly quota rollover uses caller-materialized time", () => {
  const start = 1_000;
  const thirtyDays = 30 * 24 * 60 * 60 * 1000;
  const state = { monthWindowStartMs: start, monthCount: 7 };
  expect(monthlyUsageAt(state, start + thirtyDays - 1)).toBe(7);
  expect(monthlyUsageAt(state, start + thirtyDays)).toBe(0);
});

test("stale assistant attempts cannot settle or reopen a newer claim", async () => {
  const t = convexTest(schema, modules);
  const userId = "assistant-fence-user";
  const threadId = await t.run((ctx) =>
    ctx.db.insert("assistantThreads", {
      userId,
      title: "Test",
      createdAt: 1,
      lastMessageAt: 1,
    }),
  );
  const actionId = await t.mutation(internal.domains.assistant.data.recordProposal, {
    threadId,
    userId,
    toolCallId: "tool-call",
    tool: "create_event",
    input: "{}",
    preview: "Create event",
  });
  const first = await t.mutation(internal.domains.assistant.data.claimAction, {
    actionId,
    userId,
  });
  const expiredAt = Date.now() - 1;
  await t.run((ctx) =>
    ctx.db.patch(actionId, { applyLeaseExpiresAt: expiredAt }),
  );
  await t.mutation(internal.domains.assistant.data.releaseStaleAction, {
    actionId,
    attemptId: first!.attemptId,
    applyLeaseExpiresAt: expiredAt,
  });
  const second = await t.mutation(internal.domains.assistant.data.claimAction, {
    actionId,
    userId,
  });
  expect(second?.attemptId).not.toBe(first?.attemptId);

  await t.mutation(internal.domains.assistant.data.settleClaimedAction, {
    actionId,
    attemptId: first!.attemptId,
    status: "failed",
    resultSummary: "stale failure",
  });
  await t.mutation(internal.domains.assistant.data.retryClaimedAction, {
    actionId,
    attemptId: first!.attemptId,
    resultSummary: "stale retry",
  });
  expect(await t.run((ctx) => ctx.db.get(actionId))).toMatchObject({
    status: "applying",
    attemptId: second!.attemptId,
  });

  await t.mutation(internal.domains.assistant.data.settleClaimedAction, {
    actionId,
    attemptId: second!.attemptId,
    status: "applied",
    resultSummary: "applied",
  });
  expect(await t.run((ctx) => ctx.db.get(actionId))).toMatchObject({
    status: "applied",
    resultSummary: "applied",
  });
});

test("an already-stored legacy applying action remains recoverable", async () => {
  const t = convexTest(schema, modules);
  const expiredAt = Date.now() - 1;
  const actionId = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("assistantThreads", {
      userId: "legacy-assistant",
      title: "Legacy",
      createdAt: 1,
      lastMessageAt: 1,
    });
    return await ctx.db.insert("assistantActions", {
      threadId,
      userId: "legacy-assistant",
      toolCallId: "legacy",
      tool: "create_event",
      input: "{}",
      preview: "Legacy action",
      status: "applying",
      applyLeaseExpiresAt: expiredAt,
      createdAt: 1,
    });
  });
  await t.mutation(internal.domains.assistant.data.releaseStaleAction, {
    actionId,
    applyLeaseExpiresAt: expiredAt,
  });
  expect((await t.run((ctx) => ctx.db.get(actionId)))?.status).toBe("pending");
});

test("a reply records results and proposals even when full, and refuses new calls", async () => {
  const t = convexTest(schema, modules);
  const userId = "assistant-full-user";
  const { threadId, messageId } = await t.run(async (ctx) => {
    const threadId = await ctx.db.insert("assistantThreads", {
      userId,
      title: "Bulk",
      createdAt: 1,
      lastMessageAt: 1,
    });
    const messageId = await ctx.db.insert("assistantMessages", {
      threadId,
      userId,
      role: "assistant",
      status: "streaming",
      blocks: Array.from({ length: MAX_BLOCKS_PER_MESSAGE }, (_, i) => ({
        type: "tool_call" as const,
        toolCallId: `call-${i}`,
        name: "create_event",
        arguments: "{}",
      })),
      createdAt: 1,
    });
    return { threadId, messageId };
  });
  expect(threadId).toBeDefined();

  expect(
    await t.query(internal.domains.assistant.data.blockRoom, { messageId }),
  ).toEqual({ blocks: MAX_BLOCKS_PER_MESSAGE, chars: 2 * MAX_BLOCKS_PER_MESSAGE });

  // A result for a call that already ran is kept, outsized content trimmed.
  await t.mutation(internal.domains.assistant.data.appendBlock, {
    messageId,
    block: {
      type: "tool_result",
      toolCallId: "call-0",
      content: "x".repeat(MAX_BLOCK_TEXT + 500),
    },
  });
  // A closing note with no room is dropped rather than failing the turn.
  await t.mutation(internal.domains.assistant.data.appendBlock, {
    messageId,
    block: { type: "text", text: "done" },
  });
  // A new call is refused before it can run.
  await expect(
    t.mutation(internal.domains.assistant.data.appendBlock, {
      messageId,
      block: { type: "tool_call", toolCallId: "late", name: "create_event", arguments: "{}" },
    }),
  ).rejects.toThrow("ASSISTANT_RESPONSE_TOO_LONG");

  const message = await t.run((ctx) => ctx.db.get(messageId));
  expect(message?.blocks).toHaveLength(MAX_BLOCKS_PER_MESSAGE + 1);
  const last = message?.blocks[message.blocks.length - 1];
  expect(last?.type === "tool_result" && last.content.length).toBe(MAX_BLOCK_TEXT);
});
