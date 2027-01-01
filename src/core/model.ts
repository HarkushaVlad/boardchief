// The words BoardChief uses, as types. docs/CONTEXT.md explains each one.

export const STATUSES = ["backlog", "todo", "in-progress", "review", "done", "archived"] as const;
export type Status = (typeof STATUSES)[number];

export const STATUS_LABELS: Record<Status, string> = {
  backlog: "Backlog",
  todo: "Todo",
  "in-progress": "In Progress",
  review: "Review",
  done: "Done",
  archived: "Archived",
};

export const ACTORS = ["owner", "agent"] as const;
export type Actor = (typeof ACTORS)[number];

export interface Board {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface Decision {
  id: string;
  cardId: string;
  at: string;
  by: Actor;
  text: string;
  /** What was set aside and why. */
  rejected: string | null;
  commits: string[];
  /** The agent that recorded it (claude-code, codex, …); null for the owner's and older ones. */
  agent: string | null;
}

/**
 * A note in a board's Unsorted: what the owner jotted down (ideas, fixes, pictures) for an agent to
 * sort into cards later. Sorted, it names the cards it went into.
 */
export interface UnsortedNote {
  id: string;
  text: string;
  media: Media[];
  createdAt: string;
  sortedAt: string | null;
  sortedInto: string[];
}

/** A picture, video or document attached to a card, a review or an Unsorted note, served at /api/boards/<board>/media/<id>. */
export interface Media {
  id: string;
  name: string;
  type: string;
  size: number;
  /** What it shows, in a few words. */
  caption?: string | null;
  /** Pixel size of a picture, as stored. */
  width?: number;
  height?: number;
  /** A picture also kept small, for previews. */
  thumb?: boolean;
}

export interface ReviewQuestion {
  id: string;
  prompt: string;
  kind: "choice" | "yes-no" | "text";
  options?: string[];
  answer: string | null;
  /** Answered but not sent yet: kept as the owner gave it, still theirs to change. */
  saved?: boolean;
  /** The variants to choose between, or what the question is about. */
  media?: Media[];
}

export interface ReviewCheck {
  id: string;
  text: string;
  done: boolean;
  /** What the owner found wrong when the step failed. */
  problem?: string | null;
  /** Tried but not sent yet. */
  saved?: boolean;
  /** What it should look like. */
  media?: Media[];
}

export interface ReviewTurn {
  at: string;
  by: Actor;
  kind: "note" | "answered" | "approved" | "changes-requested" | "moved";
  text: string | null;
  /** Pictures or videos on the turn: the agent's proof of the work, or what the owner sees. */
  media?: Media[];
  /** The owner said it in a conversation with the agent, which recorded it here. */
  inChat?: true;
  /** The agent that posted this turn (claude-code, codex, …); absent for the owner's and older ones. */
  agent?: string | null;
}

/** The conversation between the agent and the owner on a card in Review. */
export interface Review {
  waitingOn: Actor | null;
  questions: ReviewQuestion[];
  checks: ReviewCheck[];
  thread: ReviewTurn[];
}

export const CARD_COLORS = ["red", "orange", "yellow", "green", "blue", "purple"] as const;
export type CardColor = (typeof CARD_COLORS)[number];
export const CARD_COLOR_LABELS: Record<CardColor, string> = {
  red: "Red",
  orange: "Orange",
  yellow: "Yellow",
  green: "Green",
  blue: "Blue",
  purple: "Purple",
};

export const CARD_TYPES = ["feature", "bug", "refactor", "chore", "docs", "idea"] as const;
export type CardType = (typeof CARD_TYPES)[number];
export const CARD_TYPE_LABELS: Record<CardType, string> = {
  feature: "Feature",
  bug: "Bug",
  refactor: "Refactor",
  chore: "Chore",
  docs: "Docs",
  idea: "Idea",
};

export interface Card {
  id: string;
  boardId: string;
  title: string;
  status: Status;
  /** Manual order within its column: a fractional key. */
  rank: string;
  /** What the card is for, set once. */
  goal: string | null;
  /** Acceptance criteria, one checkable statement each. */
  doneWhen: string[];
  /** Where the work stands now. */
  statusNote: string | null;
  nextStep: string | null;
  /** Markdown for anything longer: measurements, links, notes. */
  details: string;
  /** Pictures, videos or documents attached directly to the card. */
  media: Media[];
  tags: string[];
  /** Kind of work the card represents (feature, bug, refactor, chore, docs, idea). */
  type: CardType | null;
  /** Optional card color for visual grouping on the board. */
  color: CardColor | null;
  blockedBy: string | null;
  /** Git branch the card's work lives on, when not on the default branch. */
  branch: string | null;
  /** Commit hashes linked directly to this card. */
  commits: string[];
  review: Review | null;
  createdAt: string;
  updatedAt: string;
  completedAt: string | null;
}

export interface CardWithDecisions extends Card {
  decisions: Decision[];
}

export function cardReference(boardId: string, card: Pick<Card, "id" | "title">): string {
  return `“${card.title}” · boardchief:${boardId}/${card.id}`;
}

export interface BoardEvent {
  id: number;
  boardId: string;
  cardId: string | null;
  at: string;
  actor: Actor;
  kind: string;
  summary: string;
}

export function isStatus(value: unknown): value is Status {
  return typeof value === "string" && (STATUSES as readonly string[]).includes(value);
}

export function isCardColor(value: unknown): value is CardColor {
  return typeof value === "string" && (CARD_COLORS as readonly string[]).includes(value);
}

export function isCardType(value: unknown): value is CardType {
  return typeof value === "string" && (CARD_TYPES as readonly string[]).includes(value);
}
