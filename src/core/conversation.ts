// The shapes of archived agent conversations, shared by the server (sessions.ts) and the page.

export const SESSION_AGENTS = ["claude-code", "codex", "antigravity", "opencode"] as const;

export type SessionAgent = (typeof SESSION_AGENTS)[number];

export interface SessionMeta {
  agent: SessionAgent;
  sessionId: string;
  title: string | null;
  /** The name the agent's program gave it, where it keeps the name outside the transcript (Antigravity). */
  name?: string | null | undefined;
  cwd: string | null;
  startedAt: string | null;
  updatedAt: string | null;
  /** Models and effort levels used, in the order they first appeared. */
  models?: string[] | undefined;
  efforts?: string[] | undefined;
  /** The agent program's version and the git branch it worked on. */
  agentVersion?: string | null | undefined;
  gitBranch?: string | null | undefined;
  /** Tokens the session used, where the agent records them. */
  tokens?: { input: number; output: number } | null | undefined;
  /** Bytes of the source transcript received so far; the next upload starts here. */
  sourceOffset: number;
  /** What the uploader keeps of a transcript (plugin/capture.ts CAPTURE) when this one was sent. */
  capture?: number | undefined;
  /** How the archive was read when the title and links were made (sessions.ts READING). */
  reading?: number | undefined;
  entries: number;
}

/** peer: another Claude session or a helper agent that wrote into this one. */
export type SessionRole = "user" | "assistant" | "peer" | "thinking" | "tool" | "note";

/** One message of a conversation as the board shows it. */
export interface SessionMessage {
  i: number;
  at: string | null;
  role: SessionRole;
  text: string;
  /** On a peer's message: who wrote it. */
  from?: string | undefined;
  /** On a long note: what it is; the text opens under it. */
  title?: string | undefined;
  /** On the agent's messages: the model and effort it ran with. */
  model?: string | undefined;
  effort?: string | undefined;
  tool?: { name: string; input: string; result: string | null; callId: string | null } | undefined;
  /** On a boardchief_record_decision call: the decision it recorded. */
  decisionId?: string | undefined;
}

export interface DecisionLink {
  agent: SessionAgent;
  sessionId: string;
  /** The message that recorded the decision. */
  message: number;
  /** The model and effort the agent ran with when it recorded it. */
  model?: string | undefined;
  effort?: string | undefined;
  /** Commits made in the same session for the same card after it. */
  commits: string[];
}

/** A session that worked with a card: it called a boardchief tool on it. */
export interface CardSessionLink {
  agent: SessionAgent;
  sessionId: string;
  /** The board the calls named, where they named one. */
  board: string | null;
  /** The session's last message about the card. */
  message: number;
  at: string | null;
  /** Commits made in this session with a BoardChief-Card trailer naming the card. */
  commits?: string[] | undefined;
}
