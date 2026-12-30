// What of an agent's transcript goes to the board: the conversation only (messages, thinking, tool
// calls and their results), slimmed (no telemetry, no images, long outputs cut) and with secrets
// masked. It runs on the agent's computer, before anything leaves it.

/** Raised when more of a transcript is kept: the board then takes each transcript again from its start. */
export const CAPTURE = 2;

const OUTPUT_LIMIT = 30_000;

/** Token shapes masked before upload. Each keeps what names the secret and hides the value. */
const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----.*?-----END [A-Z ]*PRIVATE KEY-----/gsu, "[private key]"],
  [/\bsk-(?:ant-|proj-)?[A-Za-z0-9_-]{20,}/gu, "[secret]"],
  [/\bgh[pousr]_[A-Za-z0-9]{30,}/gu, "[secret]"],
  [/\bgithub_pat_[A-Za-z0-9_]{40,}/gu, "[secret]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/gu, "[secret]"],
  [/\bAKIA[0-9A-Z]{16}\b/gu, "[secret]"],
  [/\bAIza[0-9A-Za-z_-]{35}\b/gu, "[secret]"],
  [/\b\d{8,10}:AA[A-Za-z0-9_-]{33}\b/gu, "[secret]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/gu, "[secret]"],
  [/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{20,}/gu, "$1 [secret]"],
  [/\b((?:api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret|secret[_-]?key|password|passwd|token|secret)(?:\\"|")?\s*[:=]\s*(?:\\"|"|')?)([^\s"'\\,;]{8,})/giu, "$1[secret]"],
];

export function maskSecrets(text: string): string {
  let masked = text;
  for (const [pattern, replacement] of SECRET_PATTERNS) masked = masked.replace(pattern, replacement);
  return masked;
}

function cut(text: unknown) {
  return typeof text === "string" && text.length > OUTPUT_LIMIT
    ? `${text.slice(0, OUTPUT_LIMIT)}\n… ${text.length - OUTPUT_LIMIT} more characters not kept`
    : text;
}

// Transcript entries are other programs' JSON: read loosely, keep only known fields.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = any;

function slimBlocks(content: Loose): Loose {
  if (typeof content === "string") return cut(content);
  if (!Array.isArray(content)) return content;
  return content.map((block: Loose) => {
    if (!block || typeof block !== "object") return block;
    if (block.type === "image" || block.type === "input_image" || block.type === "document") return { type: "text", text: "[image]" };
    if (block.type === "thinking") return { type: "thinking", thinking: block.thinking ?? "" };
    if (block.type === "redacted_thinking") return null;
    if (block.type === "text") return { type: "text", text: cut(block.text ?? "") };
    if (block.type === "tool_result") return { type: "tool_result", tool_use_id: block.tool_use_id, content: slimBlocks(block.content) };
    return block;
  }).filter(Boolean);
}

/**
 * A message that came while the agent was working: Claude Code records it as an attachment, not as a
 * user turn. Archived as the user turn it is; `origin` says when it is not the owner's.
 */
function captureQueued(entry: Loose): Loose {
  const queued = entry.attachment;
  if (queued?.type !== "queued_command" || entry.isSidechain) return null;
  return {
    type: "user",
    timestamp: entry.timestamp,
    uuid: entry.uuid,
    ...(queued.isMeta || (queued.origin && queued.origin.kind !== "human") ? { isMeta: true } : {}),
    message: { role: "user", content: slimBlocks(queued.prompt) },
  };
}

/** A Claude Code transcript entry as archived, or null when it is not part of the conversation. */
export function captureClaudeEntry(entry: Loose): Loose {
  if (!entry || typeof entry !== "object") return null;
  if (entry.type === "custom-title") return { type: entry.type, customTitle: entry.customTitle };
  if (entry.type === "ai-title") return { type: entry.type, aiTitle: entry.aiTitle };
  if (entry.type === "attachment") return captureQueued(entry);
  if (entry.type === "system") return entry.subtype === "compact_boundary" ? { type: "system", subtype: entry.subtype, timestamp: entry.timestamp } : null;
  if (entry.type !== "user" && entry.type !== "assistant") return null;
  if (entry.isSidechain) return null;
  const message = entry.message ?? {};
  // How the turn ran: model, effort, Claude Code's version, branch, tokens, thinking time.
  const meta = Object.fromEntries(Object.entries({
    version: entry.version,
    gitBranch: entry.gitBranch,
    effort: entry.effort,
    thinkingDurationMs: entry.thinkingDurationMs,
  }).filter(([, value]) => value !== undefined && value !== null && value !== ""));
  const usage = message.usage
    ? Object.fromEntries(["input_tokens", "output_tokens", "cache_read_input_tokens", "cache_creation_input_tokens"].filter((key) => typeof message.usage[key] === "number").map((key) => [key, message.usage[key]]))
    : null;
  return {
    type: entry.type,
    timestamp: entry.timestamp,
    uuid: entry.uuid,
    ...meta,
    ...(entry.isMeta ? { isMeta: true } : {}),
    ...(entry.isCompactSummary ? { isCompactSummary: true } : {}),
    ...(entry.cwd ? { cwd: entry.cwd } : {}),
    message: {
      role: message.role,
      ...(message.model ? { model: message.model } : {}),
      ...(usage && Object.keys(usage).length ? { usage } : {}),
      content: slimBlocks(message.content),
    },
  };
}

const CODEX_ITEMS = new Set(["message", "function_call", "function_call_output", "custom_tool_call", "custom_tool_call_output", "reasoning"]);

/** A Codex rollout entry as archived, or null when it is not part of the conversation. */
export function captureCodexEntry(entry: Loose): Loose {
  if (!entry || typeof entry !== "object") return null;
  const payload = entry.payload ?? {};
  if (entry.type === "session_meta") {
    return {
      timestamp: entry.timestamp,
      type: entry.type,
      payload: { id: payload.id, cwd: payload.cwd, timestamp: payload.timestamp, cli_version: payload.cli_version, originator: payload.originator, model_provider: payload.model_provider, git: payload.git ? { branch: payload.git.branch, commit_hash: payload.git.commit_hash } : undefined },
    };
  }
  // How each turn ran: model, effort, approvals and sandbox.
  if (entry.type === "turn_context") {
    return {
      timestamp: entry.timestamp,
      type: entry.type,
      payload: { turn_id: payload.turn_id, model: payload.model, effort: payload.effort ?? payload.reasoning_effort ?? null, summary: payload.summary, cwd: payload.cwd, approval_policy: payload.approval_policy, sandbox: payload.sandbox_policy?.type ?? payload.sandbox_policy?.mode ?? null },
    };
  }
  if (entry.type === "event_msg" && payload.type === "token_count") {
    const total = payload.info?.total_token_usage;
    return total ? { timestamp: entry.timestamp, type: entry.type, payload: { type: "token_count", total } } : null;
  }
  if (entry.type === "compacted") return { timestamp: entry.timestamp, type: entry.type, payload: {} };
  if (entry.type === "event_msg") {
    const item = payload.item;
    if (payload.type !== "item_completed" || item?.type !== "McpToolCall") return null;
    return {
      timestamp: entry.timestamp,
      type: entry.type,
      payload: { type: payload.type, item: { type: item.type, id: item.id, server: item.server, tool: item.tool, arguments: item.arguments, result: { content: slimBlocks(item.result?.content) } } },
    };
  }
  if (entry.type !== "response_item" || !CODEX_ITEMS.has(payload.type)) return null;
  if (payload.type === "message" && payload.role !== "user" && payload.role !== "assistant") return null;
  if (payload.type === "reasoning") {
    const summary = Array.isArray(payload.summary) ? payload.summary.filter((part: Loose) => part?.text) : [];
    return summary.length ? { timestamp: entry.timestamp, type: entry.type, payload: { type: "reasoning", summary } } : null;
  }
  const slim = { ...payload };
  if ("content" in slim) slim.content = slimBlocks(slim.content);
  if ("output" in slim) slim.output = typeof slim.output === "string" ? cut(slim.output) : slimBlocks(slim.output);
  delete slim.encrypted_content;
  return { timestamp: entry.timestamp, type: entry.type, payload: slim };
}

const ANTIGRAVITY_STEPS = new Set(["USER_INPUT", "PLANNER_RESPONSE", "GENERIC", "SYSTEM_MESSAGE", "ERROR_MESSAGE", "CHECKPOINT"]);

/** An Antigravity step as archived, or null when it is not part of the conversation. */
export function captureAntigravityEntry(entry: Loose): Loose {
  if (!entry || typeof entry !== "object" || !ANTIGRAVITY_STEPS.has(entry.type)) return null;
  const kept = ["step_index", "source", "type", "created_at", "model", "input_tokens", "cache_read_tokens", "output_tokens", "thinking", "tool_calls"];
  return {
    ...Object.fromEntries(kept.filter((key) => entry[key] !== undefined).map((key) => [key, entry[key]])),
    ...(entry.content === undefined ? {} : { content: cut(entry.content) }),
  };
}

function slimOpenCodeFiles(files: Loose): Loose {
  if (!Array.isArray(files)) return undefined;
  const kept = files
    .filter((file: Loose) => file && typeof file === "object")
    .map((file: Loose) => ({
      ...(typeof file.mime === "string" ? { mime: file.mime } : {}),
      ...(typeof file.filename === "string" ? { filename: file.filename } : {}),
      ...(typeof file.name === "string" ? { name: file.name } : {}),
    }))
    .filter((file: Record<string, string>) => Object.keys(file).length > 0);
  return kept.length ? kept : undefined;
}

function slimOpenCodeToolContent(content: Loose): Loose {
  if (typeof content === "string") return cut(content);
  if (!Array.isArray(content)) return content;
  return content.map((block: Loose) => {
    if (!block || typeof block !== "object") return block;
    if (block.type === "text") return { type: "text", text: cut(block.text ?? "") };
    if (block.type === "image") return { type: "image", mime: block.mime ?? "image/*" };
    if (block.type === "file") {
      return {
        type: "file",
        ...(typeof block.mime === "string" ? { mime: block.mime } : {}),
        ...(typeof block.filename === "string" ? { filename: block.filename } : {}),
        ...(typeof block.name === "string" ? { name: block.name } : {}),
      };
    }
    return block;
  });
}

function slimOpenCodePart(part: Loose): Loose {
  if (!part || typeof part !== "object") return null;
  if (part.type === "text") return { type: "text", text: cut(part.text ?? "") };
  if (part.type === "reasoning") return { type: "reasoning", text: cut(part.text ?? "") };
  if (part.type === "tool") {
    const state = part.state && typeof part.state === "object" ? part.state : {};
    return {
      type: "tool",
      id: part.id,
      name: part.name,
      state: {
        status: state.status,
        ...(state.input !== undefined ? { input: state.input } : {}),
        ...(state.content !== undefined ? { content: slimOpenCodeToolContent(state.content) } : {}),
        ...(state.output !== undefined ? { output: typeof state.output === "string" ? cut(state.output) : slimOpenCodeToolContent(state.output) } : {}),
        ...(state.error !== undefined ? { error: typeof state.error === "string" ? cut(state.error) : state.error } : {}),
      },
    };
  }
  return null;
}

/** An OpenCode v2 session message as archived, or null when it is not part of the conversation. */
export function captureOpenCodeEntry(entry: Loose): Loose {
  if (!entry || typeof entry !== "object") return null;
  if (entry.type === "session_meta") {
    return {
      type: "session_meta",
      ...(typeof entry.version === "string" ? { version: entry.version } : {}),
      ...(typeof entry.cwd === "string" ? { cwd: entry.cwd } : {}),
    };
  }
  if (entry.type === "user") {
    const files = slimOpenCodeFiles(entry.files);
    return {
      type: "user",
      ...(entry.time ? { time: entry.time } : {}),
      text: cut(entry.text ?? ""),
      ...(files ? { files } : {}),
    };
  }
  if (entry.type === "assistant") {
    const content = Array.isArray(entry.content) ? entry.content.map(slimOpenCodePart).filter(Boolean) : [];
    return {
      type: "assistant",
      ...(entry.time ? { time: entry.time } : {}),
      ...(entry.model ? { model: entry.model } : {}),
      ...(entry.tokens ? { tokens: entry.tokens } : {}),
      content,
    };
  }
  if (entry.type === "shell") {
    return {
      type: "shell",
      ...(entry.shellID ? { shellID: entry.shellID } : {}),
      command: cut(entry.command ?? ""),
      ...(entry.status ? { status: entry.status } : {}),
      ...(entry.exit !== undefined ? { exit: entry.exit } : {}),
      ...(entry.output !== undefined ? { output: cut(entry.output) } : {}),
      ...(entry.time ? { time: entry.time } : {}),
    };
  }
  if (entry.type === "skill") {
    return {
      type: "skill",
      ...(typeof entry.name === "string" ? { name: entry.name } : {}),
      text: cut(entry.text ?? ""),
      ...(entry.time ? { time: entry.time } : {}),
    };
  }
  if (entry.type === "compaction") {
    if (entry.status !== "completed") return null;
    return {
      type: "compaction",
      status: entry.status,
      ...(entry.reason ? { reason: entry.reason } : {}),
      summary: cut(entry.summary ?? ""),
      ...(entry.time ? { time: entry.time } : {}),
    };
  }
  if (entry.type === "idle" && entry.outcome === "interrupted") {
    return { type: "idle", outcome: entry.outcome, ...(entry.time ? { time: entry.time } : {}) };
  }
  return null;
}

const CAPTURES = { "claude-code": captureClaudeEntry, codex: captureCodexEntry, antigravity: captureAntigravityEntry, opencode: captureOpenCodeEntry };
export type Agent = keyof typeof CAPTURES;

/** One source line → the archived line, masked; null to leave it out. */
export function captureLine(agent: Agent, line: string): string | null {
  let entry: Loose;
  try {
    entry = JSON.parse(line);
  } catch {
    return null;
  }
  const kept = CAPTURES[agent](entry);
  return kept ? maskSecrets(JSON.stringify(kept)) : null;
}
