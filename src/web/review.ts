// What the owner still has to do on a card in review, as steps. The card page shows them as one
// form; Swipeview shows them one at a time.

/** The quick review mode: one card's questions and steps, one at a time, swiped. */
export const SWIPEVIEW = "Swipeview";

/** Every card waiting on the owner, one after another. */
export const swipeviewPath = (boardId: string) => `/b/${encodeURIComponent(boardId)}/swipeview`;
/** One card's review. */
export const cardSwipeviewPath = (boardId: string, cardId: string) => `/b/${encodeURIComponent(boardId)}/c/${encodeURIComponent(cardId)}/swipeview`;
import type { Card, Media, ReviewCheck, ReviewQuestion } from "../core/model.ts";

export type ReviewStep =
  | { kind: "results"; note: string | null; media: Media[] }
  | { kind: "question"; question: ReviewQuestion }
  | { kind: "check"; check: ReviewCheck }
  | { kind: "verdict" };

/** The owner's answers before they are sent. */
/** What the owner answered but has not sent. false and null take back what was saved before. */
export interface ReviewDraft {
  answers: Record<string, string | null>;
  checks: Record<string, true | false | string>;
  comment: string;
}

export const emptyDraft = (): ReviewDraft => ({ answers: {}, checks: {}, comment: "" });

export function waitsOnOwner(card: Card): boolean {
  return card.status === "review" && card.review?.waitingOn === "owner";
}

/**
 * A card's review as steps: what the agent says (when it says something), each open question,
 * each step to check, then the decision.
 */
export function stepsFor(card: Card): ReviewStep[] {
  const review = card.review;
  if (!review) return [{ kind: "verdict" }];
  const note = latestAgentNote(card);
  const media = latestAgentMedia(card);
  return [
    ...(note || media.length ? [{ kind: "results" as const, note, media }] : []),
    ...review.questions.filter((question) => !question.answer).map((question) => ({ kind: "question" as const, question })),
    ...review.checks.filter((check) => !check.done && !check.problem).map((check) => ({ kind: "check" as const, check })),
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

export const mediaUrl = (boardId: string, media: Media) => `/api/boards/${encodeURIComponent(boardId)}/media/${encodeURIComponent(media.id)}`;

/** Whether sending back says anything: the agent must get a comment, an answer or a failed step. */
export function draftSaysSomething(draft: ReviewDraft): boolean {
  return Boolean(draft.comment.trim()) || Object.values(draft.answers).some((answer) => answer?.trim()) || Object.values(draft.checks).some((value) => typeof value === "string");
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
