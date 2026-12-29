// What the owner still has to do on a card in review, as steps. The card page shows them as one
// form; Swipeview shows them one at a time.

/** The quick review mode: one card's questions and steps, one at a time, swiped. */
export const SWIPEVIEW = "Swipeview";

/** Every card waiting on the owner, one after another. */
export const swipeviewPath = (boardId: string) => `/b/${encodeURIComponent(boardId)}/swipeview`;
/** One card's review. */
/** Swipeview over every board: this board's deck, then the next board's; `done` the boards already gone through. */
export const allSwipeviewPath = (boardId: string, done: string[]) => `${swipeviewPath(boardId)}?all=${done.map(encodeURIComponent).join(",")}`;

export const cardSwipeviewPath = (boardId: string, cardId: string) => `/b/${encodeURIComponent(boardId)}/c/${encodeURIComponent(cardId)}/swipeview`;
import type { Card, Media, ReviewCheck, ReviewQuestion } from "../core/model.ts";
import { apiUrl } from "./api.ts";

export type ReviewStep =
  | { kind: "question"; question: ReviewQuestion }
  | { kind: "check"; check: ReviewCheck }
  | { kind: "verdict" };

/** The owner's answers before they are sent. */
/** What the owner answered but has not sent. false and null take back what was saved before. */
export interface ReviewDraft {
  answers: Record<string, string | null>;
  checks: Record<string, true | false | string>;
  comment: string;
  /** Pictures or videos the owner attaches to the answer. */
  media: Media[];
}

export const emptyDraft = (): ReviewDraft => ({ answers: {}, checks: {}, comment: "", media: [] });

/** What the server takes for a response. */
export function responseBody(verdict: string, draft: ReviewDraft, moveTo?: string | null) {
  return {
    verdict,
    answers: draft.answers,
    checks: draft.checks,
    comment: draft.comment.trim() || null,
    ...(draft.media.length ? { media: draft.media.map((item) => item.id) } : {}),
    ...(moveTo ? { moveTo } : {}),
  };
}

/** The steps that have a problem, as the draft leaves them: while any does, the card is not done. */
export function failingChecks(card: Card, draft: ReviewDraft): string[] {
  return (card.review?.checks ?? []).filter((check) => {
    const value = draft.checks[check.id];
    return value === undefined ? Boolean(check.problem) : typeof value === "string";
  }).map((check) => check.text);
}

export function waitsOnOwner(card: Card): boolean {
  return card.status === "review" && card.review?.waitingOn === "owner";
}

/**
 * A card's review as steps: each open question, each step to check, then the decision. What the
 * agent says is not a step: Swipeview shows it at the top of the card.
 */
export function stepsFor(card: Card): ReviewStep[] {
  const review = card.review;
  if (!review) return [{ kind: "verdict" }];
  return [
    // Answers already sent are behind the owner; saved ones are still theirs to change.
    ...review.questions.filter((question) => !question.answer || question.saved).map((question) => ({ kind: "question" as const, question })),
    ...review.checks.filter((check) => (!check.done && !check.problem) || check.saved).map((check) => ({ kind: "check" as const, check })),
    { kind: "verdict" as const },
  ];
}

/** What the agent attached to its last note. */
export function latestAgentMedia(card: Card): Media[] {
  const thread = card.review?.thread ?? [];
  for (let index = thread.length - 1; index >= 0; index -= 1) {
    const turn = thread[index]!;
    if (turn.by === "owner") return [];
    if (turn.media?.length) return turn.media;
  }
  return [];
}

/** A file's address; small asks for its preview copy, where the picture has one. */
export const mediaUrl = (boardId: string, media: Media, small = false) => `${apiUrl("")}/boards/${encodeURIComponent(boardId)}/media/${encodeURIComponent(media.id)}${small && media.thumb ? "?thumb" : ""}`;

/** Whether sending back says anything: the agent must get a comment, an answer or a failed step. */
export function draftSaysSomething(draft: ReviewDraft): boolean {
  return Boolean(draft.comment.trim()) || draft.media.length > 0 || Object.values(draft.answers).some((answer) => answer?.trim()) || Object.values(draft.checks).some((value) => typeof value === "string");
}

/**
 * An answer the owner has started and not sent, kept in this browser so it survives leaving the
 * card: the choices, the text, the pictures. It belongs to the agent's latest round: a new round
 * starts clean. kind tells the card page's draft from Swipeview's.
 */
const roundOf = (card: Card) => card.review?.thread.findLast((turn) => turn.by === "agent")?.at ?? "";
const keptKey = (kind: string, card: Card) => `review-draft:${kind}:${card.boardId}:${card.id}`;

export function keptDraft<T>(kind: string, card: Card): T | null {
  const saved = localStorage.getItem(keptKey(kind, card));
  if (!saved) return null;
  const { round, value } = JSON.parse(saved) as { round: string; value: T };
  return round === roundOf(card) ? value : null;
}

/** Keeps the draft, or forgets it (null). */
export function keepDraft(kind: string, card: Card, value: unknown): void {
  if (value === null) localStorage.removeItem(keptKey(kind, card));
  else localStorage.setItem(keptKey(kind, card), JSON.stringify({ round: roundOf(card), value }));
}

export function latestAgentNote(card: Card): string | null {
  const thread = card.review?.thread ?? [];
  for (let index = thread.length - 1; index >= 0; index -= 1) {
    const turn = thread[index]!;
    if (turn.by === "owner") return null;
    if (turn.text) return turn.text;
  }
  return null;
}

/** Which agent posted the latest agent turn in this review, if recorded. */
export function latestAgent(card: Card): string | null {
  const thread = card.review?.thread ?? [];
  for (let index = thread.length - 1; index >= 0; index -= 1) {
    const turn = thread[index]!;
    if (turn.by === "owner") return null;
    if (turn.agent) return turn.agent;
  }
  return null;
}
