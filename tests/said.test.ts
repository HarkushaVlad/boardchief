// What a "user" turn of a transcript reads as: the owner's words, messages from others, short notes.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { captureClaudeEntry } from "../plugin/capture.ts";
import { readSaid, readSummary } from "../src/core/said.ts";
import { appendSessionBatch, readSessionMessages, readSessionMeta, sessionOffsets } from "../src/core/sessions.ts";

const relay = (inner: string, reason = "") => `<relay from="coordinator" session="session_1" current-time="2026-12-28T08:05:30Z"${reason}>
  The messages below are picked by the coordinator session.
${inner}
</relay>`;
const cited = (id: string, text: string, author = "user") => `  <cited id="${id}" author="${author}" name="Vlad" at="2026-12-28T08:05:22Z" where="timeline">\n      ${text}\n  </cited>`;

test("a relayed message reads as the owner's own words, the coordinator's note as the coordinator's", () => {
  const said = readSaid(relay(`${cited("cmsg_1", "&lt;!-- reply 1 --&gt;\n      &gt; The $0.04 ran out.\n      &gt; - None in 110.\n      \n      solve &amp; report\n      ")}
  The note below was written by the coordinator session, a Claude session, not by your user.
  <note>
      The owner wants both solved:
      - the check
        of the other half
  </note>`));
  assert.deepEqual(said, [
    { role: "user", text: "> The $0.04 ran out.\n> - None in 110.\n\nsolve & report", id: "cmsg_1" },
    { role: "peer", from: "Coordinator", text: "The owner wants both solved:\n- the check\n  of the other half" },
  ]);
});

test("a mention in a thread reads as its message, with the files attached to it", () => {
  const said = readSaid(`@"/home/me/uploads/a.png" <wake reason="mention" current-time="2026-12-26T17:47:12Z">
  <project id="chan_1" type="project">
    <thread ts="cmsg_0">
      <message trigger="true" from="human" id="cmsg_2" sent-at="2026-12-26T17:47:12Z" has-attachments="true">the hair is off
        <attachment kind="image" name="image.png" id="file_1"></attachment>
        <attachment kind="file" name="plan.pdf" id="file_2"></attachment>
      </message>
    </thread>
  </project>
  <system-note>Send one reply first.</system-note>
</wake>`);
  assert.deepEqual(said, [{ role: "user", text: "the hair is off\n[image]\n[file: plan.pdf]", id: "cmsg_2" }]);
});

test("other sessions, helpers, finished work and commands are named; what is only for the agent goes", () => {
  assert.deepEqual(readSaid(`Another Claude session sent a message:\n<cross-session-message from="uds:/x" from-name="Animations" from-mode="prompting">\nNo collision.\n</cross-session-message>`, true), [{ role: "peer", from: "Animations", text: "No collision." }]);
  assert.deepEqual(readSaid(`<agent-message from="a1">\n[Subagent hand-back] The report follows:\n  Five pages read.\n  - one\n</agent-message>`), [{ role: "peer", from: "Helper agent", text: "Five pages read.\n- one" }]);
  assert.deepEqual(readSaid("<task-notification>\n<status>completed</status>\n<summary>Background command \"a &gt; b\" completed</summary>\n</task-notification>"), [{ role: "note", text: 'Background command "a > b" completed' }]);
  assert.deepEqual(readSaid("<command-name>/model</command-name>\n<command-args>opus</command-args>"), [{ role: "note", text: "/model opus" }]);
  assert.deepEqual(readSaid("<system-reminder>\nBe brief.\n</system-reminder>"), []);
  assert.deepEqual(readSaid("[Your previous response had no visible output.]", true), []);
  assert.deepEqual(readSaid("# AGENTS.md instructions for /p\n\n<INSTRUCTIONS>\nx\n</INSTRUCTIONS>\n<environment_context>\n  <cwd>/p</cwd>\n</environment_context>"), []);
  assert.equal(readSaid("Base directory for this skill: /home/me/.claude/skills/unslop\n\n# Unslop", true)[0]!.title, "Instructions of the unslop skill");
  assert.equal(readSummary("This session is being continued from a previous conversation.\n\nSummary:\nGoal").text, "Goal");
});

test("wrappers the owner pasted into a message stay their paste, a quote", () => {
  const said = readSaid(`fix this\n\n<pasted_content id="2e00">\nWaiting.\n${relay(cited("cmsg_9", "hi"))}\n</pasted_content id="2e00">`);
  assert.equal(said.length, 1);
  assert.match(said[0]!.text, /^fix this\n\n+> Waiting\.\n> <relay /u);
});

const user = (text: string) => JSON.stringify({ type: "user", timestamp: "2026-12-28T08:00:00Z", message: { role: "user", content: text } });
const tool = (name: string, input: object) => JSON.stringify({ type: "assistant", timestamp: "2026-12-28T08:01:00Z", message: { role: "assistant", content: [{ type: "tool_use", id: name, name, input }] } });

test("a thread is named by its checklist, posts read as messages, and a message passed on twice shows once", async () => {
  const root = mkdtempSync(join(tmpdir(), "boardchief-said-"));
  const batch = { agent: "claude-code" as const, sessionId: "thread-1", offset: 0, cwd: "/p", capture: 1 };
  const opening = [user(relay(`${cited("cmsg_1", "do it")}\n  <note>\n      Trial of the voice. Keep it small.\n  </note>`, ' reason="spawn"'))];
  await appendSessionBatch(root, { ...batch, nextOffset: 10, lines: opening });
  assert.equal((await readSessionMeta(root, "claude-code", "thread-1"))!.title, "Trial of the voice");
  await appendSessionBatch(root, { ...batch, offset: 10, nextOffset: 20, lines: [
    tool("mcp__hearthbot__update_progress_checklist", { text: "Voice trial\n\n○ Listen" }),
    tool("mcp__hearthbot__post_message", { text: "It **works**." }),
    user(relay(cited("cmsg_1", "do it"))),
  ] });
  assert.equal((await readSessionMeta(root, "claude-code", "thread-1"))!.title, "Voice trial");
  const messages = await readSessionMessages(root, "claude-code", "thread-1");
  assert.deepEqual(messages.map(({ role, text }) => [role, text]), [["user", "do it"], ["peer", "Trial of the voice. Keep it small."], ["tool", ""], ["assistant", "It **works**."]]);

  // An uploader that keeps more sends the transcript again from its start, unless it has less of it now.
  const offsets = async (size: number, capture: number) => (await sessionOffsets(root, [{ agent: "claude-code", sessionId: "thread-1", size }], capture))["claude-code/thread-1"];
  assert.deepEqual([await offsets(20, 1), await offsets(20, 2), await offsets(5, 2)], [20, 0, 20]);
  await appendSessionBatch(root, { ...batch, capture: 2, nextOffset: 30, lines: [...opening, user("and this")] });
  assert.equal((await readSessionMessages(root, "claude-code", "thread-1")).length, 3);
  assert.equal(await offsets(30, 2), 30);
});

test("a message sent while the agent was working is kept", () => {
  const queued = (attachment: object) => captureClaudeEntry({ type: "attachment", timestamp: "2026-12-28T08:00:00Z", uuid: "u", attachment: { type: "queued_command", ...attachment } });
  assert.deepEqual(queued({ prompt: "also the title", origin: { kind: "human" } }), { type: "user", timestamp: "2026-12-28T08:00:00Z", uuid: "u", message: { role: "user", content: "also the title" } });
  assert.equal(queued({ prompt: "x", origin: { kind: "peer" } }).isMeta, true);
  assert.equal(captureClaudeEntry({ type: "attachment", attachment: { type: "environment" } }), null);
});
