// What the owner still has to do on a card in review, as steps. The card page shows them as one
// form; Swipeview shows them one at a time.

/** The quick review mode: one card's questions and steps, one at a time, swiped. */
export const SWIPEVIEW = "Swipeview";

/** Every card waiting on the owner, one after another. */
export const swipeviewPath = (boardId: string) => `/b/${encodeURIComponent(boardId)}/swipeview`;
/** One card's review. */
export const cardSwipeviewPath = (boardId: string, cardId: string) => `/b/${encodeURIComponent(boardId)}/c/${encodeURIComponent(cardId)}/swipeview`;
import type { SessionAgent } from "../core/conversation.ts";
import type { Card, Media, ReviewCheck, ReviewQuestion } from "../core/model.ts";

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
/**
 * Where a card sent back is fixed: in a conversation of the card (`run`), in a terminal session it
 * continues (`agent` + `sessionId`), or in a new conversation (`agent` alone).
 */
export type FixIn = { run: string } | { agent: SessionAgent; sessionId?: string };

export function responseBody(verdict: string, draft: ReviewDraft, moveTo?: string | null, to?: FixIn) {
  return {
    verdict,
    answers: draft.answers,
    checks: draft.checks,
    comment: draft.comment.trim() || null,
    ...(draft.media.length ? { media: draft.media.map((item) => item.id) } : {}),
    ...(moveTo ? { moveTo } : {}),
    ...(to ? { to } : {}),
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
export const mediaUrl = (boardId: string, media: Media, small = false) => `/api/boards/${encodeURIComponent(boardId)}/media/${encodeURIComponent(media.id)}${small && media.thumb ? "?thumb" : ""}`;

/** Whether sending back says anything: the agent must get a comment, an answer or a failed step. */
export function draftSaysSomething(draft: ReviewDraft): boolean {
  return Boolean(draft.comment.trim()) || draft.media.length > 0 || Object.values(draft.answers).some((answer) => answer?.trim()) || Object.values(draft.checks).some((value) => typeof value === "string");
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
