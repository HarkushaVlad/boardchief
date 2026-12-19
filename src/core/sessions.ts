// The archive of agent conversations (Claude Code and Codex), so a card's Decisions can open the place
// where each one was discussed. The agent's computer uploads its transcripts (src/agent/sync.ts): only
// the conversation, slimmed and with secrets masked, appended as the session grows. Here they are
// stored beside the database, read back as plain messages, and searched for the bookmarks: every
// boardchief_record_decision call marks where a decision was made, and a commit whose message names
// the card (a BoardChief-Card trailer) is linked to the decisions before it.
//
// One archive serves every board: decision ids are unique, and a card that moves between boards keeps
// its links.
//
//   <root>/<agent>/<sessionId>.jsonl       the archived entries, one per line
//   <root>/<agent>/<sessionId>.meta.json   title, times, how much of the source arrived
//   <root>/links.json                      decision id → session and message
import { SESSION_AGENTS, type CardSessionLink, type DecisionLink, type SessionAgent, type SessionMessage, type SessionMeta, type SessionRole } from "./conversation.ts";
export { SESSION_AGENTS, type CardSessionLink, type DecisionLink, type SessionAgent, type SessionMessage, type SessionMeta, type SessionRole };
import { appendFile, mkdir, readdir, readFile, rename, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";


const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{5,80}$/u;
const DECISION_TOOL = /boardchief_record_decision$/u;
const BOARDCHIEF_TOOL = /boardchief_[a-z_]+$/u;
const DECISION_ID = /\b(d-[0-9a-f]{6})\b/u;
const COMMIT_LINE = /\[[^\]\s]+(?: \([^)]*\))? ([0-9a-f]{7,40})\]/u;
const CARD_TRAILER = /BoardChief-Card:\s*([a-z0-9][a-z0-9-]*)/u;
const RESULT_LIMIT = 4_000;


export interface SessionBatch {
  agent: SessionAgent;
  sessionId: string;
  /** Where in the source transcript these lines start, and where the next upload starts. */
  offset: number;
  nextOffset: number;
  lines: string[];
  cwd?: string | null | undefined;
}




interface LinksFile {
  version: 1;
  decisions: Record<string, DecisionLink>;
  /** Card id → the sessions that worked with it. */
  cards?: Record<string, CardSessionLink[]>;
}

export function isSessionAgent(value: unknown): value is SessionAgent {
  return typeof value === "string" && (SESSION_AGENTS as readonly string[]).includes(value);
}

function sessionPaths(root: string, agent: SessionAgent, sessionId: string) {
  if (!isSessionAgent(agent)) throw new Error(`Unknown agent: ${String(agent)}`);
  if (!SESSION_ID.test(sessionId)) throw new Error(`Not a session id: ${sessionId}`);
  const dir = join(root, agent);
  return { dir, lines: join(dir, `${sessionId}.jsonl`), meta: join(dir, `${sessionId}.meta.json`) };
}

async function readJsonFile<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, "utf8")) as T;
  } catch {
    return null;
  }
}

async function writeJsonFile(path: string, value: unknown) {
  const temp = `${path}.${process.pid}.tmp`;
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`);
  await rename(temp, path);
}

export async function readSessionMeta(root: string, agent: SessionAgent, sessionId: string): Promise<SessionMeta | null> {
  return readJsonFile<SessionMeta>(sessionPaths(root, agent, sessionId).meta);
}

/** How much of each source transcript the board already has, so uploads send only the rest. */
export async function sessionOffsets(root: string, sessions: { agent: SessionAgent; sessionId: string }[]) {
  const offsets: Record<string, number> = {};
  for (const { agent, sessionId } of sessions) {
    offsets[`${agent}/${sessionId}`] = (await readSessionMeta(root, agent, sessionId))?.sourceOffset ?? 0;
  }
  return offsets;
}

/**
 * Append one upload. It must start where the last one ended; otherwise nothing is written and the
 * answer says where to start. Returns the decision links found in the session.
 */
export async function appendSessionBatch(root: string, batch: SessionBatch): Promise<{ ok: boolean; offset: number; linked: number }> {
  const paths = sessionPaths(root, batch.agent, batch.sessionId);
  const meta = await readJsonFile<SessionMeta>(paths.meta);
  const have = meta?.sourceOffset ?? 0;
  if (batch.offset !== have || batch.nextOffset < batch.offset) return { ok: false, offset: have, linked: 0 };
  await mkdir(paths.dir, { recursive: true });
  const lines = batch.lines.filter((line) => line.trim() && !line.includes("\n"));
  if (lines.length) await appendFile(paths.lines, `${lines.join("\n")}\n`);
  const messages = await readSessionMessages(root, batch.agent, batch.sessionId);
  const entries = await readEntries(paths.lines);
  const details = sessionDetails(batch.agent, entries, messages);
  const next: SessionMeta = {
    agent: batch.agent,
    sessionId: batch.sessionId,
    title: sessionTitle(batch.agent, entries, messages) ?? meta?.title ?? null,
    cwd: batch.cwd ?? meta?.cwd ?? null,
    startedAt: messages.find((message) => message.at)?.at ?? meta?.startedAt ?? null,
    updatedAt: [...messages].reverse().find((message) => message.at)?.at ?? meta?.updatedAt ?? null,
    ...details,
    sourceOffset: batch.nextOffset,
    entries: (meta?.entries ?? 0) + lines.length,
  };
  await writeJsonFile(paths.meta, next);
  const linked = await updateLinks(root, batch.agent, batch.sessionId, messages);
  return { ok: true, offset: next.sourceOffset, linked };
}

async function readEntries(path: string): Promise<unknown[]> {
  let raw: string;
  try {
    raw = await readFile(path, "utf8");
  } catch {
    return [];
  }
  const entries: unknown[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      entries.push(JSON.parse(line));
    } catch {
      // A damaged line is skipped; the rest of the conversation still reads.
    }
  }
  return entries;
}

const messageCache = new Map<string, { size: number; mtimeMs: number; messages: SessionMessage[] }>();

/** The whole conversation as plain messages, cached until the archive grows. */
export async function readSessionMessages(root: string, agent: SessionAgent, sessionId: string): Promise<SessionMessage[]> {
  const paths = sessionPaths(root, agent, sessionId);
  let info;
  try {
    info = await stat(paths.lines);
  } catch {
    return [];
  }
  const cached = messageCache.get(paths.lines);
  if (cached && cached.size === info.size && cached.mtimeMs === info.mtimeMs) return cached.messages;
  const entries = await readEntries(paths.lines);
  const messages = agent === "claude-code" ? claudeMessages(entries) : codexMessages(entries);
  messageCache.set(paths.lines, { size: info.size, mtimeMs: info.mtimeMs, messages });
  if (messageCache.size > 6) messageCache.delete(messageCache.keys().next().value!);
  return messages;
}

/** A stretch of a conversation: by default the talk that led to a message and a little after. */
export async function readSessionWindow(
  root: string,
  agent: SessionAgent,
  sessionId: string,
  options: { from?: number | undefined; to?: number | undefined; around?: number | undefined; last?: number | undefined; before?: string | undefined },
) {
  const meta = await readSessionMeta(root, agent, sessionId);
  const all = await readSessionMessages(root, agent, sessionId);
  // `before`: only what was said before then (a session the board took over has its start here).
  const messages = options.before ? all.filter((message) => !message.at || message.at < options.before!) : all;
  const total = messages.length;
  let from = options.from ?? (options.last !== undefined ? total - options.last : 0);
  let to = options.to ?? total;
  if (options.around !== undefined && options.from === undefined && options.to === undefined) {
    from = options.around - 60;
    to = options.around + 21;
  }
  from = Math.max(0, Math.min(from, total));
  to = Math.max(from, Math.min(to, total));
  return { meta, total, from, to, messages: messages.slice(from, to) };
}

export async function readDecisionLinks(root: string): Promise<Record<string, DecisionLink>> {
  return (await readJsonFile<LinksFile>(join(root, "links.json")))?.decisions ?? {};
}

/** The sessions that worked with each card. */
export async function readCardLinks(root: string): Promise<Record<string, CardSessionLink[]>> {
  return (await readJsonFile<LinksFile>(join(root, "links.json")))?.cards ?? {};
}

/**
 * Finds the cards of every archived session again: for an archive from before cards were linked.
 * Runs once; later uploads keep the links current.
 */
export async function linkArchivedCards(root: string) {
  const file = await readJsonFile<LinksFile>(join(root, "links.json"));
  if (file?.cards) return;
  for (const meta of await listSessions(root)) await updateLinks(root, meta.agent, meta.sessionId, await readSessionMessages(root, meta.agent, meta.sessionId));
  const after = (await readJsonFile<LinksFile>(join(root, "links.json"))) ?? { version: 1 as const, decisions: {} };
  if (after.cards) return;
  await mkdir(root, { recursive: true });
  await writeJsonFile(join(root, "links.json"), { ...after, cards: {} });
}

/** Every archived session's meta, newest first. */
export async function listSessions(root: string): Promise<SessionMeta[]> {
  const metas: SessionMeta[] = [];
  for (const agent of SESSION_AGENTS) {
    let names: string[] = [];
    try {
      names = await readdir(join(root, agent));
    } catch {
      continue;
    }
    for (const name of names.filter((entry) => entry.endsWith(".meta.json"))) {
      const meta = await readJsonFile<SessionMeta>(join(root, agent, name));
      if (meta) metas.push(meta);
    }
  }
  return metas.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
}

async function updateLinks(root: string, agent: SessionAgent, sessionId: string, messages: SessionMessage[]) {
  const path = join(root, "links.json");
  const file = (await readJsonFile<LinksFile>(path)) ?? { version: 1, decisions: {} };
  const found = sessionLinks(messages);
  let changed = false;
  const cards = sessionCards(messages);
  file.cards ??= {};
  for (const [cardId, link] of Object.entries(cards)) {
    const next: CardSessionLink = { agent, sessionId, ...link };
    const others = (file.cards[cardId] ?? []).filter((entry) => !(entry.agent === agent && entry.sessionId === sessionId));
    const before = (file.cards[cardId] ?? []).find((entry) => entry.agent === agent && entry.sessionId === sessionId);
    if (JSON.stringify(before) === JSON.stringify(next)) continue;
    file.cards[cardId] = [...others, next];
    changed = true;
  }
  for (const [decisionId, link] of Object.entries(found)) {
    const next: DecisionLink = { agent, sessionId, ...link };
    if (JSON.stringify(file.decisions[decisionId]) !== JSON.stringify(next)) {
      file.decisions[decisionId] = next;
      changed = true;
    }
  }
  if (changed) {
    await mkdir(root, { recursive: true });
    await writeJsonFile(path, file);
  }
  return Object.keys(found).length;
}

/**
 * The bookmarks in one conversation: where each decision was recorded (the first call that added
 * it; later calls only amend it), and the commits made afterwards whose message names the same card.
 */
export function sessionLinks(messages: SessionMessage[]): Record<string, { message: number; commits: string[]; model?: string; effort?: string }> {
  const links: Record<string, { message: number; commits: string[]; model?: string; effort?: string }> = {};
  // Decisions of each card waiting for the card's next commit.
  const open = new Map<string, string[]>();
  for (const message of messages) {
    if (!message.tool) continue;
    if (message.decisionId && !links[message.decisionId]) {
      links[message.decisionId] = { message: message.i, commits: [], ...(message.model ? { model: message.model } : {}), ...(message.effort ? { effort: message.effort } : {}) };
      const cardId = toolInputField(message.tool.input, "cardId");
      if (cardId) open.set(cardId, [...(open.get(cardId) ?? []), message.decisionId]);
      continue;
    }
    if (!message.tool.input.includes("git commit") || !message.tool.result) continue;
    const card = CARD_TRAILER.exec(message.tool.input)?.[1];
    const commit = COMMIT_LINE.exec(message.tool.result)?.[1];
    if (!card || !commit) continue;
    for (const decisionId of open.get(card) ?? []) {
      const link = links[decisionId]!;
      if (!link.commits.includes(commit)) link.commits.push(commit);
    }
  }
  return links;
}

/** The cards a conversation worked with: each boardchief tool call that named one, the last one kept. */
export function sessionCards(messages: SessionMessage[]): Record<string, Omit<CardSessionLink, "agent" | "sessionId">> {
  const cards: Record<string, Omit<CardSessionLink, "agent" | "sessionId">> = {};
  for (const message of messages) {
    if (!message.tool || !BOARDCHIEF_TOOL.test(message.tool.name)) continue;
    const raw = toolInputField(message.tool.input, "cardId");
    if (!raw) continue;
    // A reference names its board: boardchief:<board>/<card>.
    const reference = /^boardchief:([^/\s]+)\/([^#\s]+)/u.exec(raw);
    const cardId = reference?.[2] ?? raw;
    const board = reference?.[1] ?? toolInputField(message.tool.input, "board");
    cards[cardId] = { board: board ?? cards[cardId]?.board ?? null, message: message.i, at: message.at };
  }
  return cards;
}

function toolInputField(input: string, field: string): string | null {
  try {
    const value = (JSON.parse(input) as Record<string, unknown>)[field];
    return typeof value === "string" ? value : null;
  } catch {
    return new RegExp(`"${field}"\\s*:\\s*"([^"]+)"`, "u").exec(input)?.[1] ?? null;
  }
}

function sessionDetails(agent: SessionAgent, entries: unknown[], messages: SessionMessage[]) {
  const models: string[] = [];
  const efforts: string[] = [];
  for (const message of messages) {
    if (message.model && !models.includes(message.model)) models.push(message.model);
    if (message.effort && !efforts.includes(message.effort)) efforts.push(message.effort);
  }
  let agentVersion: string | null = null;
  let gitBranch: string | null = null;
  let tokens: { input: number; output: number } | null = null;
  for (const raw of entries) {
    const entry = raw as Record<string, any>;
    if (agent === "claude-code") {
      if (typeof entry.version === "string") agentVersion = entry.version;
      if (typeof entry.gitBranch === "string" && entry.gitBranch) gitBranch = entry.gitBranch;
      const usage = entry.message?.usage;
      if (entry.type === "assistant" && usage) {
        tokens ??= { input: 0, output: 0 };
        tokens.input += (usage.input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
        tokens.output += usage.output_tokens ?? 0;
      }
    } else {
      if (entry.type === "session_meta") {
        if (typeof entry.payload?.cli_version === "string") agentVersion = entry.payload.cli_version;
        if (typeof entry.payload?.git?.branch === "string") gitBranch = entry.payload.git.branch;
      }
      if (entry.type === "event_msg" && entry.payload?.type === "token_count" && entry.payload.total) {
        const total = entry.payload.total;
        tokens = { input: total.input_tokens ?? 0, output: (total.output_tokens ?? 0) + (total.reasoning_output_tokens ?? 0) };
      }
    }
  }
  return { models, efforts, agentVersion, gitBranch, tokens };
}

function sessionTitle(agent: SessionAgent, entries: unknown[], messages: SessionMessage[]): string | null {
  if (agent === "claude-code") {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index] as { type?: string; customTitle?: string; summary?: string };
      if (entry.type === "custom-title" && entry.customTitle) return entry.customTitle;
    }
  }
  const first = messages.find((message) => message.role === "user");
  return first ? oneLine(first.text, 90) : null;
}

function oneLine(text: string, max: number) {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function clip(text: string, max = RESULT_LIMIT) {
  return text.length > max ? `${text.slice(0, max)}\n… ${text.length - max} more characters` : text;
}

function stringify(value: unknown): string {
  if (typeof value === "string") return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((block: { type?: string; text?: string }) => {
    if (block?.type === "text" || block?.type === "input_text" || block?.type === "output_text") return block.text ?? "";
    if (block?.type === "image" || block?.type === "input_image") return "[image]";
    return "";
  }).filter(Boolean).join("\n");
}

/** Text a harness adds to a user turn (reminders, command output) reads as a note, not as the person. */
function harnessText(text: string) {
  return /^\s*<(system-reminder|command-name|command-message|local-command-stdout|local-command-caveat|environment_context|user_instructions|turn_aborted)\b/u.test(text)
    || /^# AGENTS\.md instructions/u.test(text);
}

function decisionFrom(name: string, input: string, result: string | null): string | undefined {
  if (!DECISION_TOOL.test(name) || !result) return undefined;
  // Amending an earlier decision is not where it was made.
  if (toolInputField(input, "decisionId")) return undefined;
  return DECISION_ID.exec(result)?.[1];
}

function claudeMessages(entries: unknown[]): SessionMessage[] {
  const messages: SessionMessage[] = [];
  const calls = new Map<string, SessionMessage>();
  const push = (message: Omit<SessionMessage, "i">) => {
    const full = { ...message, i: messages.length } as SessionMessage;
    messages.push(full);
    return full;
  };
  for (const raw of entries) {
    const entry = raw as {
      type?: string; subtype?: string; timestamp?: string; isSidechain?: boolean; isMeta?: boolean; effort?: string;
      isCompactSummary?: boolean; content?: string; message?: { role?: string; model?: string; content?: unknown };
    };
    if (entry.isSidechain) continue;
    const at = entry.timestamp ?? null;
    if (entry.type === "system") {
      if (entry.subtype === "compact_boundary") push({ at, role: "note", text: "The conversation was compacted here." });
      continue;
    }
    if (entry.type !== "user" && entry.type !== "assistant") continue;
    const content = entry.message?.content;
    if (entry.type === "user") {
      if (entry.isCompactSummary) {
        push({ at, role: "note", text: `Summary carried over after compaction:\n${contentText(content)}` });
        continue;
      }
      if (typeof content === "string") {
        if (content.trim()) push({ at, role: entry.isMeta || harnessText(content) ? "note" : "user", text: content });
        continue;
      }
      if (!Array.isArray(content)) continue;
      const text: string[] = [];
      for (const block of content as { type?: string; text?: string; tool_use_id?: string; content?: unknown }[]) {
        if (block.type === "tool_result") {
          const call = block.tool_use_id ? calls.get(block.tool_use_id) : undefined;
          if (call?.tool) {
            call.tool.result = clip(contentText(block.content) || stringify(block.content));
            call.decisionId = decisionFrom(call.tool.name, call.tool.input, call.tool.result);
          }
        } else if (block.type === "text" && block.text?.trim()) {
          text.push(block.text);
        } else if (block.type === "image") {
          text.push("[image]");
        }
      }
      const joined = text.join("\n").trim();
      if (joined) push({ at, role: entry.isMeta || harnessText(joined) ? "note" : "user", text: joined });
      continue;
    }
    if (!Array.isArray(content)) continue;
    const ran = {
      ...(entry.message?.model && !entry.message.model.startsWith("<") ? { model: entry.message.model } : {}),
      ...(entry.effort ? { effort: entry.effort } : {}),
    };
    for (const block of content as { type?: string; text?: string; thinking?: string; id?: string; name?: string; input?: unknown }[]) {
      if (block.type === "text" && block.text?.trim()) push({ at, role: "assistant", text: block.text, ...ran });
      else if (block.type === "thinking" && block.thinking?.trim()) push({ at, role: "thinking", text: block.thinking, ...ran });
      else if (block.type === "tool_use") {
        const call = push({ at, role: "tool", text: "", tool: { name: block.name ?? "tool", input: stringify(block.input ?? {}), result: null, callId: block.id ?? null }, ...ran });
        if (block.id) calls.set(block.id, call);
      }
    }
  }
  return messages;
}

function codexMessages(entries: unknown[]): SessionMessage[] {
  const messages: SessionMessage[] = [];
  const calls = new Map<string, SessionMessage>();
  const push = (message: Omit<SessionMessage, "i">) => {
    const full = { ...message, i: messages.length } as SessionMessage;
    messages.push(full);
    return full;
  };
  // The model and effort come from the latest turn context and hold for the turn's messages.
  let ran: { model?: string; effort?: string } = {};
  for (const raw of entries) {
    const entry = raw as { timestamp?: string; type?: string; payload?: Record<string, unknown> };
    const at = entry.timestamp ?? null;
    const payload = entry.payload ?? {};
    if (entry.type === "turn_context") {
      ran = {
        ...(typeof payload.model === "string" ? { model: payload.model } : {}),
        ...(typeof payload.effort === "string" ? { effort: payload.effort } : {}),
      };
      continue;
    }
    if (entry.type === "compacted") {
      push({ at, role: "note", text: "The conversation was compacted here." });
      continue;
    }
    if (entry.type === "event_msg" && payload.type === "item_completed") {
      const item = payload.item as { type?: string; id?: string; server?: string; tool?: string; arguments?: unknown; result?: { content?: unknown } } | undefined;
      if (item?.type !== "McpToolCall") continue;
      const name = `mcp__${item.server ?? "mcp"}__${item.tool ?? "tool"}`;
      const input = stringify(item.arguments ?? {});
      const result = clip(contentText(item.result?.content) || stringify(item.result ?? ""));
      push({ at, role: "tool", text: "", tool: { name, input, result, callId: item.id ?? null }, decisionId: decisionFrom(name, input, result), ...ran });
      continue;
    }
    if (entry.type !== "response_item") continue;
    if (payload.type === "message") {
      const role = payload.role;
      const text = contentText(payload.content).trim();
      if (!text || (role !== "user" && role !== "assistant")) continue;
      push({ at, role: role === "user" && harnessText(text) ? "note" : role, text, ...(role === "assistant" ? ran : {}) });
    } else if (payload.type === "reasoning") {
      const summary = Array.isArray(payload.summary) ? (payload.summary as { text?: string }[]).map((part) => part.text ?? "").join("\n").trim() : "";
      if (summary) push({ at, role: "thinking", text: summary, ...ran });
    } else if (payload.type === "function_call" || payload.type === "custom_tool_call") {
      const callId = typeof payload.call_id === "string" ? payload.call_id : null;
      const input = stringify(payload.type === "function_call" ? payload.arguments : payload.input);
      const call = push({ at, role: "tool", text: "", tool: { name: String(payload.name ?? "tool"), input, result: null, callId }, ...ran });
      if (callId) calls.set(callId, call);
    } else if (payload.type === "function_call_output" || payload.type === "custom_tool_call_output") {
      const call = typeof payload.call_id === "string" ? calls.get(payload.call_id) : undefined;
      if (call?.tool) call.tool.result = clip(contentText(payload.output) || stringify(payload.output));
    }
  }
  return messages;
}

/**
 * A decision's conversation as plain text for an agent: the talk from the previous bookmark in the
 * same session (or `before` messages back) up to `after` messages past this one. Thinking is left out
 * unless asked for; tool calls are one line each with a short result.
 */
export function excerptText(messages: SessionMessage[], anchor: number, options: { before?: number | undefined; after?: number | undefined; thinking?: boolean | undefined } = {}) {
  const before = options.before ?? 40;
  const after = options.after ?? 6;
  const previous = [...messages.slice(0, anchor)].reverse().find((message) => message.decisionId)?.i;
  const from = Math.max(0, previous !== undefined && anchor - previous <= before ? previous + 1 : anchor - before);
  const to = Math.min(messages.length, anchor + after + 1);
  const lines: string[] = [];
  for (const message of messages.slice(from, to)) {
    if (message.role === "thinking" && !options.thinking) continue;
    const mark = message.i === anchor ? "  ← the decision was recorded here" : "";
    if (message.role === "tool" && message.tool) {
      const result = message.tool.result ? ` → ${oneLine(message.tool.result, 300)}` : "";
      lines.push(`[${message.i}] tool ${message.tool.name}(${oneLine(message.tool.input, 300)})${result}${mark}`);
    } else {
      lines.push(`[${message.i}] ${message.role}: ${message.role === "note" ? oneLine(message.text, 300) : message.text}${mark}`);
    }
  }
  return { from, to, text: lines.join("\n\n") };
}
