// The shapes of archived agent conversations, shared by the server (sessions.ts) and the page.

export const SESSION_AGENTS = ["claude-code", "codex"] as const;

export type SessionAgent = (typeof SESSION_AGENTS)[number];

export interface SessionMeta {
  agent: SessionAgent;
  sessionId: string;
  title: string | null;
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
  entries: number;
}

export type SessionRole = "user" | "assistant" | "thinking" | "tool" | "note";

/** One message of a conversation as the board shows it. */
export interface SessionMessage {
  i: number;
  at: string | null;
  role: SessionRole;
  text: string;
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
}
