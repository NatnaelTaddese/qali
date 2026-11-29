/** How much one assistant reply may hold, and how many of a step's tool calls
 * still fit in it. Pure, so the loop can ask before running anything: a tool
 * that changes the calendar must never run unless its result can be recorded,
 * or the turn fails after the change and the model forgets it made it. */

/** Blocks (text, tool call, tool result, proposal) in one reply. */
export const MAX_BLOCKS_PER_MESSAGE = 128;
/** Characters in one block's text, call arguments or result. */
export const MAX_BLOCK_TEXT = 8_000;
/** Characters across all of a reply's blocks, well under Convex's 1 MB
 * document limit. */
export const MAX_MESSAGE_CHARS = 600_000;

/** Kept back for the closing note when a step is cut short. */
const CLOSING_BLOCKS = 1;
/** A call's worst case: its call, its result and a proposal card. */
const BLOCKS_PER_CALL = 3;

export type BlockRoom = { blocks: number; chars: number };

type SizedBlock =
  | { type: "text"; text: string }
  | { type: "tool_call"; arguments: string }
  | { type: "tool_result"; content: string }
  | { type: "proposal" };

/** The characters a stored block counts against MAX_MESSAGE_CHARS. */
export function blockChars(block: SizedBlock): number {
  switch (block.type) {
    case "text":
      return block.text.length;
    case "tool_call":
      return block.arguments.length;
    case "tool_result":
      return block.content.length;
    case "proposal":
      return 0;
  }
}

/** How many of a step's calls, in order, fit in what the reply has left,
 * keeping room for each one's result and proposal and for a closing note.
 * `argLengths` are the calls' argument lengths. */
export function callsThatFit(used: BlockRoom, argLengths: number[]): number {
  let blocks = used.blocks + CLOSING_BLOCKS;
  let chars = used.chars + MAX_BLOCK_TEXT;
  let fit = 0;
  for (const length of argLengths) {
    blocks += BLOCKS_PER_CALL;
    chars += Math.min(length, MAX_BLOCK_TEXT) + MAX_BLOCK_TEXT;
    if (blocks > MAX_BLOCKS_PER_MESSAGE || chars > MAX_MESSAGE_CHARS) break;
    fit += 1;
  }
  return fit;
}
