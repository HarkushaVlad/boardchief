// What the owner still has to do on a card in review, as steps. The card page shows them as one
// form; Swipeview shows them one at a time.

/** The quick review mode: one step at a time, swiped. */
export const SWIPEVIEW = "Swipeview";

export const swipeviewPath = (boardId: string) => `/b/${encodeURIComponent(boardId)}/swipeview`;
import type { Card, ReviewCheck, ReviewQuestion } from "../core/model.ts";

export type ReviewStep =
  | { kind: "results" }
  | { kind: "question"; question: ReviewQuestion }
  | { kind: "check"; check: ReviewCheck }
  | { kind: "verdict" };

/** The owner's answers before they are sent. */
export interface ReviewDraft {
  answers: Record<string, string>;
  checks: Record<string, true | string>;
  comment: string;
}

export const emptyDraft = (): ReviewDraft => ({ answers: {}, checks: {}, comment: "" });

export function waitsOnOwner(card: Card): boolean {
  return card.status === "review" && card.review?.waitingOn === "owner";
}

export function stepsFor(card: Card): ReviewStep[] {
  const review = card.review;
  if (!review) return [{ kind: "verdict" }];
  const open = [
    ...review.questions.filter((question) => !question.answer).map((question) => ({ kind: "question" as const, question })),
    ...review.checks.filter((check) => !check.done && !check.problem).map((check) => ({ kind: "check" as const, check })),
  ];
  // With nothing to answer, the results sit on the decision itself.
  return open.length ? [{ kind: "results" }, ...open, { kind: "verdict" }] : [{ kind: "verdict" }];
}

/** Whether sending back says anything: the agent must get a comment, an answer or a failed step. */
export function draftSaysSomething(draft: ReviewDraft): boolean {
  return Boolean(draft.comment.trim()) || Object.values(draft.answers).some((answer) => answer.trim()) || Object.values(draft.checks).some((value) => value !== true);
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
