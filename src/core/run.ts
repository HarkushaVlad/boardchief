// A conversation started from the board: the shapes the server keeps and the page shows, and how the
// agent's ACP updates (Agent Client Protocol, session/update) fold into its items. Shared by the
// server (runs.ts) and the page.
//
// An item is one thing in the conversation: the owner's message, the agent's text or thinking, a
// tool call with its status and output, the plan, a permission the agent asks for, a notice. Items
// change while they stream (text grows, a tool call completes); every change gives the item the
// run's next rev, so a page that saw rev N asks only for what changed after it.
import type { SessionAgent } from "./conversation.ts";
import type { Media } from "./model.ts";

export type RunState =
  /** Sent to the computer, the agent not answering yet. */
  | "starting"
  | "working"
  /** The agent waits for the owner: a permission it asked for. */
  | "waiting"
  /** The turn ended; a new message starts the next one. */
  | "idle"
  | "failed";

export interface Run {
  id: string;
  boardId: string;
  cardId: string;
  agent: SessionAgent;
  /** The agent's own session id: the same conversation as its transcript on the computer. */
  sessionId: string | null;
  /** It took over a session begun in a terminal; what came before is in the conversation archive. */
  continues: boolean;
  title: string | null;
  cwd: string | null;
  state: RunState;
  /** Why it failed, or the last turn's problem. */
  error: string | null;
  /** The agent's own settings for the session (model, effort, mode), as it reported them. */
  config: RunConfigOption[];
  /** Context used and its size, in tokens; the cost so far, where the agent reports one. */
  usage: { used: number; size: number; cost: number | null } | null;
  rev: number;
  createdAt: string;
  updatedAt: string;
}

export interface RunConfigOption {
  id: string;
  name: string;
  category: string | null;
  value: string;
  options: Array<{ value: string; name: string }>;
}

export type RunItemKind = "user" | "assistant" | "thinking" | "tool" | "plan" | "permission" | "notice";

export interface ToolItem {
  title: string;
  /** ACP's kind: read, edit, delete, move, search, execute, think, fetch, other. */
  toolKind: string;
  status: "pending" | "in_progress" | "completed" | "failed";
  input: string | null;
  output: string | null;
  paths: string[];
}

export interface PlanEntry {
  content: string;
  status: "pending" | "in_progress" | "completed";
}

export interface PermissionItem {
  title: string;
  toolKind: string | null;
  input: string | null;
  options: Array<{ id: string; name: string; kind: string }>;
  /** The option the owner chose, or "cancelled" when the turn ended first. */
  answer: string | null;
}

export interface RunItem {
  /** Order in the conversation. */
  seq: number;
  /** Stable within the run: a message id, a tool call id, "plan", a permission request id. */
  key: string;
  kind: RunItemKind;
  at: string;
  rev: number;
  text?: string;
  tool?: ToolItem;
  plan?: PlanEntry[];
  permission?: PermissionItem;
  /** On the owner's message: the pictures and files sent with it. */
  attachments?: Attachment[];
}

/** A picture is kept on the board (media) and shown; a file goes to the agent only, so only its name stays. */
export type Attachment =
  | { kind: "picture"; media: Media }
  | { kind: "file"; name: string; type: string; size: number };

/** A file the owner sends with a message: the computer saves it where the agent can read it. */
export interface SentFile {
  name: string;
  type: string;
  /** The bytes, base64. */
  data: string;
}

/** What the owner sends: words, project files named with @, pictures (stored on the board), files. */
export interface OutgoingMessage {
  text: string;
  /** Paths in the project, relative to its folder. */
  mentions: string[];
  pictures: Media[];
  files: SentFile[];
}

/** A slash command the agent offers. */
export interface AgentCommand {
  name: string;
  description: string;
  /** What to write after it, where it takes input. */
  hint: string | null;
}

/** What one update changes: items to put (new or replaced) and run fields. */
export interface Fold {
  items: Array<Omit<RunItem, "seq" | "rev">>;
  run: Partial<Pick<Run, "title" | "usage" | "config">>;
}

const OUTPUT_LIMIT = 6_000;

type Update = Record<string, unknown> & { sessionUpdate: string };

const clip = (text: string) => (text.length > OUTPUT_LIMIT ? `${text.slice(0, OUTPUT_LIMIT)}\n…` : text);

function contentText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content.map((entry) => {
    const block = entry as { type?: string; content?: { type?: string; text?: string }; path?: string; oldText?: string | null; newText?: string };
    // Agents wrap output in a Markdown code fence; the board shows it as code already.
    if (block.type === "content" && block.content?.type === "text") return (block.content.text ?? "").replace(/^```[\w-]*\n([\s\S]*?)\n?```$/u, "$1");
    if (block.type === "diff") return `${block.path ?? ""}\n${diffText(block.oldText ?? "", block.newText ?? "")}`;
    return "";
  }).filter(Boolean).join("\n");
}

/** A short line diff: enough to see what changed, not a patch. */
function diffText(before: string, after: string): string {
  const old = before ? before.split("\n") : [];
  const next = after.split("\n");
  let start = 0;
  while (start < old.length && start < next.length && old[start] === next[start]) start += 1;
  let end = 0;
  while (end < old.length - start && end < next.length - start && old[old.length - 1 - end] === next[next.length - 1 - end]) end += 1;
  return [...old.slice(start, old.length - end).map((line) => `- ${line}`), ...next.slice(start, next.length - end).map((line) => `+ ${line}`)].join("\n");
}

function inputText(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw === "object" && Object.keys(raw).length === 0) return null;
  const value = raw as Record<string, unknown>;
  // The one field that says what the call does, where there is one; the rest as JSON.
  for (const field of ["command", "cmd", "file_path", "path", "pattern", "url", "query"]) {
    if (typeof value[field] === "string") return clip(value[field] as string);
  }
  return clip(JSON.stringify(raw, null, 2));
}

/**
 * Folds one ACP session/update into the run, given the items it already has (by key) and the key of
 * its last item (text chunks of one message join the item before them).
 */
export function foldUpdate(update: Update, items: Map<string, RunItem>, last: RunItem | null, at: string): Fold {
  const fold: Fold = { items: [], run: {} };
  switch (update.sessionUpdate) {
    // The owner's own messages are kept as the board sent them; an agent that echoes them adds nothing.
    case "agent_message_chunk":
    case "agent_thought_chunk": {
      const content = update.content as { type?: string; text?: string } | undefined;
      if (content?.type !== "text" || !content.text) break;
      const kind: RunItemKind = update.sessionUpdate === "agent_message_chunk" ? "assistant" : "thinking";
      const messageId = typeof update.messageId === "string" ? update.messageId : null;
      // A chunk continues the item before it when it is the same kind of text and, where the agent
      // names its messages, the same message.
      if (last && last.kind === kind && (!messageId || last.key === `${kind}:${messageId}`)) {
        fold.items.push({ key: last.key, kind, at: last.at, text: `${last.text ?? ""}${content.text}` });
      } else {
        fold.items.push({ key: `${kind}:${messageId ?? `${at}:${items.size}`}`, kind, at, text: content.text });
      }
      break;
    }
    case "tool_call":
    case "tool_call_update": {
      const id = String(update.toolCallId ?? "");
      if (!id) break;
      const before = items.get(`tool:${id}`)?.tool;
      const output = contentText(update.content) || (typeof update.rawOutput === "string" ? update.rawOutput : "");
      const tool: ToolItem = {
        title: typeof update.title === "string" && update.title ? update.title : before?.title ?? "Tool",
        toolKind: typeof update.kind === "string" ? update.kind : before?.toolKind ?? "other",
        status: (["pending", "in_progress", "completed", "failed"] as const).find((status) => status === update.status) ?? before?.status ?? "pending",
        input: inputText(update.rawInput) ?? before?.input ?? null,
        output: output ? clip(output) : before?.output ?? null,
        paths: Array.isArray(update.locations) && update.locations.length ? (update.locations as Array<{ path: string }>).map((location) => location.path) : before?.paths ?? [],
      };
      fold.items.push({ key: `tool:${id}`, kind: "tool", at: items.get(`tool:${id}`)?.at ?? at, tool });
      break;
    }
    case "plan": {
      const entries = Array.isArray(update.entries) ? (update.entries as Array<{ content: string; status: PlanEntry["status"] }>).map(({ content, status }) => ({ content, status })) : [];
      fold.items.push({ key: "plan", kind: "plan", at: items.get("plan")?.at ?? at, plan: entries });
      break;
    }
    case "session_info_update":
      if (typeof update.title === "string" && update.title) fold.run.title = update.title;
      break;
    case "usage_update": {
      const cost = update.cost as { amount?: number } | undefined;
      if (typeof update.used === "number" && typeof update.size === "number") fold.run.usage = { used: update.used, size: update.size, cost: typeof cost?.amount === "number" ? cost.amount : null };
      break;
    }
    case "config_option_update":
      if (Array.isArray(update.configOptions)) fold.run.config = configOptions(update.configOptions);
      break;
    case "notice": {
      const text = typeof update.message === "string" ? update.message : typeof update.text === "string" ? update.text : null;
      if (text) fold.items.push({ key: `notice:${at}:${items.size}`, kind: "notice", at, text });
      break;
    }
    default:
      break;
  }
  return fold;
}

/** The agent's select options (model, effort, mode) as the board keeps them. */
export function configOptions(raw: unknown[]): RunConfigOption[] {
  return raw.flatMap((entry) => {
    const option = entry as { id?: string; name?: string; category?: string; type?: string; currentValue?: unknown; options?: Array<{ value?: unknown; name?: string }> };
    if (option.type !== "select" || typeof option.id !== "string" || !Array.isArray(option.options)) return [];
    return [{
      id: option.id,
      name: option.name ?? option.id,
      category: option.category ?? null,
      value: String(option.currentValue ?? ""),
      options: option.options.filter((choice) => typeof choice.value === "string").map((choice) => ({ value: String(choice.value), name: choice.name ?? String(choice.value) })),
    }];
  });
}

/** The permission request as an item, from ACP's session/request_permission params. */
export function permissionItem(requestId: string, request: { toolCall?: Record<string, unknown>; options?: Array<{ optionId: string; name: string; kind: string }> }, at: string): Omit<RunItem, "seq" | "rev"> {
  const call = request.toolCall ?? {};
  return {
    key: `permission:${requestId}`,
    kind: "permission",
    at,
    permission: {
      title: typeof call.title === "string" && call.title ? call.title : "Use a tool",
      toolKind: typeof call.kind === "string" ? call.kind : null,
      input: inputText(call.rawInput),
      options: (request.options ?? []).map((option) => ({ id: option.optionId, name: option.name, kind: option.kind })),
      answer: null,
    },
  };
}

// ---------- between the board and the computer ----------

/** The board to the computer. */
export type ToComputer =
  | ({ type: "prompt"; run: string; agent: SessionAgent; sessionId: string | null; cwd: string; card: string; board: string } & OutgoingMessage)
  | { type: "cancel"; run: string }
  | { type: "permission"; run: string; requestId: string; optionId: string | null }
  | { type: "config"; run: string; configId: string; value: string };

/** The computer to the board. */
export type FromComputer =
  | { type: "hello"; computer: string; boards: Array<{ board: string; dir: string }>; agents: SessionAgent[] }
  | { type: "session"; run: string; sessionId: string; cwd: string; config: RunConfigOption[] }
  | { type: "update"; run: string; update: Update }
  | { type: "permission"; run: string; requestId: string; request: { toolCall?: Record<string, unknown>; options?: Array<{ optionId: string; name: string; kind: string }> } }
  | { type: "turn"; run: string; stopReason: string }
  | { type: "failed"; run: string; error: string }
  /** The slash commands an agent offers, as it last said. */
  | { type: "commands"; agent: SessionAgent; commands: AgentCommand[] }
  /** The files of a board's project, for @ in the message field. */
  | { type: "files"; board: string; paths: string[] };
