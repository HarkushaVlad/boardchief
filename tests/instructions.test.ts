// Claude Code shows an agent only the first 4,096 characters of a server's instructions and of a
// description that loads upfront, and says nothing about the rest.
import assert from "node:assert/strict";
import { test } from "node:test";

const LIMIT = 4096;

test("the agents' instructions fit what Claude Code reads, with the card language near the start", async () => {
  process.env.BOARDCHIEF_CARD_LANGUAGE = "Ukrainian";
  const { INSTRUCTIONS } = await import("../src/agent/instructions.ts");
  assert.ok(INSTRUCTIONS.length <= LIMIT, `${INSTRUCTIONS.length} characters: the last ${INSTRUCTIONS.length - LIMIT} would be cut`);
  assert.ok(INSTRUCTIONS.indexOf("Write cards in Ukrainian") < 400);
});
