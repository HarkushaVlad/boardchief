// An Antigravity transcript, from its own lines to what the board shows.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { captureLine } from "../plugin/capture.ts";
import { appendSessionBatch, readDecisionLinks, readSessionMessages, readSessionMeta } from "../src/core/sessions.ts";

const system = (text: string) => `The following is a <SYSTEM_MESSAGE> not actually sent by the user.\n\n<SYSTEM_MESSAGE>\n${text}\n</SYSTEM_MESSAGE>`;
const ran = (text: string) => `Created At: 2026-12-28T11:10:47+01:00\nCompleted At: 2026-12-28T11:10:48+01:00\n${text}`;
const STEPS = [
  { step_index: 0, source: "USER_EXPLICIT", type: "USER_INPUT", content: "<USER_REQUEST>\nPaint the door\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe time.\n</ADDITIONAL_METADATA>" },
  { step_index: 1, source: "SYSTEM_SDK", type: "SYSTEM_MESSAGE", content: system("The following system message was injected by a SessionStart hook:\nThis project plans its work on a board.") },
  // A quick result is written before the step that asked for it.
  { step_index: 3, source: "MODEL", type: "GENERIC", content: ran("white") },
  { step_index: 2, source: "MODEL", type: "PLANNER_RESPONSE", model: "gemini-4", input_tokens: 10, cache_read_tokens: 5, output_tokens: 2, thinking: "Look first.", tool_calls: [
    { name: "read_file", args: { Path: "/p/door.txt" } },
    { name: "call_mcp_tool", args: { ServerName: "boardchief", ToolName: "boardchief_record_decision", Arguments: { cardId: "door", text: "Blue" } } },
  ] },
  { step_index: 4, source: "MODEL", type: "GENERIC", content: ran("Recorded d-59a0e7 · boardchief:toy/door#d-59a0e7.") },
  { step_index: 5, source: "SYSTEM", type: "SYSTEM_MESSAGE", content: system("[Message] timestamp=2026-12-28T10:00:00Z sender=abc/task-27 priority=HIGH content=Exited with 0\n[Message] timestamp=2026-12-28T10:00:01Z sender=def priority=HIGH content=The frame is done") },
  { step_index: 6, source: "MODEL", type: "PLANNER_RESPONSE", model: "gemini-4", content: "It is blue." },
].map((step) => JSON.stringify({ status: "DONE", created_at: "2026-12-28T10:00:00Z", ...step }));

test("an Antigravity conversation reads as a chat, with its decision linked", async () => {
  const root = mkdtempSync(join(tmpdir(), "boardchief-antigravity-"));
  const lines = STEPS.map((line) => captureLine("antigravity", line)!);
  const batch = { agent: "antigravity" as const, sessionId: "conversation-1", offset: 0, nextOffset: 100, lines, capture: 2, cwd: "/p" };
  await appendSessionBatch(root, batch);
  const messages = await readSessionMessages(root, "antigravity", "conversation-1");
  assert.deepEqual(messages.map(({ role, text, tool, from }) => [role, tool?.name ?? from ?? text, tool?.result]), [
    ["user", "Paint the door", undefined],
    ["thinking", "Look first.", undefined],
    ["tool", "read_file", "white"],
    ["tool", "mcp__boardchief__boardchief_record_decision", "Recorded d-59a0e7 · boardchief:toy/door#d-59a0e7."],
    ["note", "Exited with 0", undefined],
    ["peer", "Helper agent", undefined],
    ["assistant", "It is blue.", undefined],
  ]);
  assert.equal((await readDecisionLinks(root))["d-59a0e7"]?.message, 3);
  const meta = (await readSessionMeta(root, "antigravity", "conversation-1"))!;
  assert.deepEqual([meta.title, meta.models, meta.tokens], ["Paint the door", ["gemini-4"], { input: 15, output: 2 }]);

  // Antigravity names the conversation a little later, outside the transcript.
  await appendSessionBatch(root, { ...batch, offset: 100, nextOffset: 120, lines: [], name: "Blue door" });
  await appendSessionBatch(root, { ...batch, offset: 120, nextOffset: 140, lines: [] });
  assert.equal((await readSessionMeta(root, "antigravity", "conversation-1"))!.title, "Blue door");
});
