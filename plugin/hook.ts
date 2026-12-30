// The hooks of the BoardChief plugin for Claude Code and Codex (plugin/hooks/hooks.json) and for
// Antigravity (plugin/hooks.json). The agent passes the event as JSON on stdin. In a project with a board:
//   SessionStart        prints a short orientation (stdout joins the session's context)
//                       and starts uploading the project's conversations
//   UserPromptSubmit    also tells the session what the owner answered on the board since it last
//                       heard (stdout joins the context), so answers given on a card reach a
//                       conversation still going on
//   UserPromptSubmit, PostToolUse, Stop, SessionEnd
//                       upload the conversation so far, in the background (the board shows it live)
// Antigravity has no event for a prompt: PreInvocation, before each call to the model, is one when it is
// the turn's first. It reads JSON from stdout, where the others read text.
// In any other folder it does nothing.
import { readFileSync } from "node:fs";
import { findProject } from "./connection.ts";
import { orientation, ownerNews } from "./context.ts";
import { syncInBackground } from "./sync.ts";

interface Input {
  // Claude Code and Codex
  hook_event_name?: string; session_id?: string;
  // Antigravity
  hookEventName?: string; conversationId?: string; rootConversationId?: string; invocationNum?: number;
  cwd?: string;
}

const input = (() => {
  const raw = readFileSync(0, "utf8").trim();
  return (raw ? JSON.parse(raw) : {}) as Input;
})();
const antigravity = input.hookEventName !== undefined;

const event = antigravity ? { name: antigravityEvent(input), session: input.conversationId } : { name: input.hook_event_name, session: input.session_id };

/** Antigravity's event by the others' names; its helper agents are told nothing, as in the others. */
function antigravityEvent({ hookEventName, conversationId, rootConversationId, invocationNum }: Input) {
  if (rootConversationId && rootConversationId !== conversationId) return "Helper";
  if (hookEventName === "PreInvocation") return invocationNum ? "PostToolUse" : "UserPromptSubmit";
  return hookEventName;
}

/** Answers the agent; `text` joins the session's context. */
function say(text: string | null) {
  if (!antigravity) process.stdout.write(text ? `${text}\n` : "");
  else if (input.hookEventName === "Stop") process.stdout.write('{"decision":""}\n');
  else process.stdout.write(`${JSON.stringify(text ? { injectSteps: [{ systemMessage: { systemMessage: text } }] } : {})}\n`);
}

// Last: everything above must be defined before the top-level awaits run.
const cwd = input.cwd ?? process.cwd();
const project = findProject(cwd);
if (project) syncInBackground(project.dir);
if (project && event.name === "SessionStart") say(await orientation(project.board, cwd, event.session));
else if (project && event.name === "UserPromptSubmit") say(await ownerNews(project.board, cwd, event.session).catch(() => null));
else say(null);
