// Which transcripts on this computer are the project's.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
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

test("Antigravity conversations are the project's by the folder its own list gives, without helper agents'", () => {
  const home = mkdtempSync(join(tmpdir(), "boardchief-sync-"));
  const root = join(home, ".gemini/antigravity-cli");
  mkdirSync(root, { recursive: true });
  const db = new DatabaseSync(join(root, "conversation_summaries.db"));
  db.exec("CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, workspace_uris TEXT, parent_conversation_id TEXT)");
  const add = (id: string, title: string, folder: string, parent = "") => {
    db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)").run(id, title, JSON.stringify([`file://${folder}`]), parent);
    mkdirSync(join(root, "brain", id, ".system_generated/logs"), { recursive: true });
    writeFileSync(join(root, "brain", id, ".system_generated/logs/transcript_full.jsonl"), "{}\n");
  };
  add("named", "Fix the door", "/work/board");
  add("helper", "", "/work/board", "named");
  add("other", "", "/work/board-old");
  db.close();
  const found = findTranscripts("/work/board", { capture: 2, files: {} }, { HOME: home });
  assert.deepEqual(found.map(({ agent, sessionId, cwd, name }) => ({ agent, sessionId, cwd, name })), [{ agent: "antigravity", sessionId: "named", cwd: "/work/board", name: "Fix the door" }]);
});
