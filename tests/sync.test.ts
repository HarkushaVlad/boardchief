// Which transcripts on this computer are the project's.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { findTranscripts } from "../plugin/sync.ts";

test("a Claude Code session in the project's own folder is the project's, even one that started elsewhere", () => {
  const home = mkdtempSync(join(tmpdir(), "boardchief-sync-"));
  const project = "/work/board";
  const line = (sessionId: string, cwd: string) => `${JSON.stringify({ type: "user", sessionId, cwd, message: { role: "user", content: "hi" } })}\n`;
  const own = join(home, ".claude/projects/-work-board");
  const sibling = join(home, ".claude/projects/-work-board-old");
  mkdirSync(own, { recursive: true });
  mkdirSync(sibling, { recursive: true });
  writeFileSync(join(own, "moved.jsonl"), line("moved", "/work/other"));
  writeFileSync(join(own, "here.jsonl"), line("here", project));
  writeFileSync(join(sibling, "old.jsonl"), line("old", "/work/board-old"));
  const found = findTranscripts(project, { capture: 2, files: {} }, { HOME: home });
  assert.deepEqual(found.map((file) => file.sessionId).sort(), ["here", "moved"]);
});
