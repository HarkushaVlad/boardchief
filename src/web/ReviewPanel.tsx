import { useState } from "react";
import { Button } from "@/components/base/buttons/button";
import { LinkButton } from "@/components/base/buttons/link-button";
import { RiCheckLine, RiCloseLine, RiRobot2Line, RiStackLine, RiUserLine } from "@remixicon/react";
import { RouteButton } from "./ui.tsx";
import type { Card, ReviewTurn } from "../core/model.ts";
import { SWIPEVIEW, draftSaysSomething, emptyDraft, waitsOnOwner, type ReviewDraft } from "./review.ts";

const TURN_LABELS: Record<ReviewTurn["kind"], string | null> = { note: null, answered: "Answered", approved: "Marked done", "changes-requested": "Sent back", moved: "Moved" };

function time(iso: string) {
  return new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** The owner's last turn and the agent's latest note after it; earlier turns fold away. */
function recentTurns(thread: ReviewTurn[]): ReviewTurn[] {
  const ownerIndex = thread.map((turn) => turn.by).lastIndexOf("owner");
  const last = thread.at(-1);
  if (!last) return [];
  if (ownerIndex < 0) return [last];
  return ownerIndex === thread.length - 1 ? [last] : [thread[ownerIndex]!, last];
}

export function ReviewPanel({ card, deckPath, onRespond }: {
  card: Card;
  deckPath: string;
  onRespond: (verdict: "done" | "send-back" | "answer" | "save", draft: ReviewDraft) => Promise<void>;
}) {
  const review = card.review;
  const [draft, setDraft] = useState<ReviewDraft>(emptyDraft);
  const [showEarlier, setShowEarlier] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!review || (!review.thread.length && !review.questions.length && !review.checks.length)) return null;

  const mine = waitsOnOwner(card);
  const recent = recentTurns(review.thread);
  const earlier = review.thread.length - recent.length;
  const turns = showEarlier ? review.thread : recent;
  const say = draftSaysSomething(draft);

  async function send(verdict: "done" | "send-back" | "answer" | "save") {
    setBusy(true);
    try {
      await onRespond(verdict, draft);
      setDraft(emptyDraft());
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className={`panel review-panel ${mine ? "is-mine" : ""}`}>
      <header className="panel-header">
        <h2>Review {mine ? <span className="badge is-turn">Your turn</span> : review.waitingOn === "agent" ? <span className="badge">Waiting on the agent</span> : null}</h2>
        {mine ? <RouteButton variant="secondary" size="small" leadingIcon={RiStackLine} to={deckPath}>{SWIPEVIEW}</RouteButton> : null}
      </header>
      {turns.length ? (
        <ol className="review-thread">
          {earlier > 0 ? <li><LinkButton variant="secondary" size="small" onClick={() => setShowEarlier((value) => !value)}>{showEarlier ? "Hide earlier turns" : `${earlier} earlier ${earlier === 1 ? "turn" : "turns"}`}</LinkButton></li> : null}
          {turns.map((turn, index) => (
            <li key={`${turn.at}-${index}`} className={`review-turn by-${turn.by}`}>
              <span className="review-turn-who">{turn.by === "agent" ? <RiRobot2Line size={13} aria-hidden="true" /> : <RiUserLine size={13} aria-hidden="true" />}{turn.by === "agent" ? "Agent" : "You"}{TURN_LABELS[turn.kind] ? <em>{TURN_LABELS[turn.kind]}</em> : null}<time>{time(turn.at)}</time></span>
              {turn.text ? <p>{turn.text}</p> : null}
            </li>
          ))}
        </ol>
      ) : null}

      {review.questions.length ? (
        <div className="review-block">
          <h3>Questions</h3>
          {review.questions.map((question) => {
            const value = draft.answers[question.id] ?? question.answer ?? "";
            const set = (answer: string) => setDraft({ ...draft, answers: { ...draft.answers, [question.id]: answer } });
            const options = question.kind === "yes-no" ? ["yes", "no"] : question.options ?? [];
            return (
              <fieldset key={question.id} className="review-question" disabled={!mine}>
                <legend>{question.prompt}</legend>
                {question.kind === "text"
                  ? <textarea rows={2} value={value} placeholder="Your answer" onChange={(event) => set(event.target.value)} />
                  : <div className="chips">{options.map((option) => <button type="button" key={option} className={`chip ${value === option ? "is-on" : ""}`} aria-pressed={value === option} onClick={() => set(option)}>{option}</button>)}</div>}
              </fieldset>
            );
          })}
        </div>
      ) : null}

      {review.checks.length ? (
        <div className="review-block">
          <h3>Steps to check</h3>
          <ul className="review-checks">
            {review.checks.map((check) => {
              const value = draft.checks[check.id];
              const works = value === true || (value === undefined && check.done);
              const problem = typeof value === "string" ? value : value === undefined ? check.problem ?? null : null;
              return (
                <li key={check.id} className={works ? "is-ok" : problem !== null ? "is-problem" : ""}>
                  <span className="review-check-text">{check.text}</span>
                  {mine ? (
                    <span className="review-check-actions">
                      <button type="button" className={`chip ${works ? "is-on is-ok" : ""}`} aria-pressed={works} onClick={() => setDraft({ ...draft, checks: { ...draft.checks, [check.id]: true } })}><RiCheckLine size={13} aria-hidden="true" />Works</button>
                      <button type="button" className={`chip ${problem !== null ? "is-on is-problem" : ""}`} aria-pressed={problem !== null} onClick={() => setDraft({ ...draft, checks: { ...draft.checks, [check.id]: problem ?? "" } })}><RiCloseLine size={13} aria-hidden="true" />Problem</button>
                    </span>
                  ) : null}
                  {problem !== null ? (
                    mine
                      ? <textarea rows={2} value={problem} placeholder="What is wrong?" onChange={(event) => setDraft({ ...draft, checks: { ...draft.checks, [check.id]: event.target.value } })} />
                      : <p className="review-check-problem">{problem}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {mine ? (
        <div className="review-block">
          <h3>For the agent</h3>
          <textarea rows={2} value={draft.comment} placeholder="What to change, or anything the agent should know" onChange={(event) => setDraft({ ...draft, comment: event.target.value })} />
          <div className="form-actions">
            <Button size="small" leadingIcon={RiCheckLine} disabled={busy} onClick={() => void send("done")}>Mark done</Button>
            <Button variant="secondary" size="small" disabled={busy || !say} title={say ? undefined : "Write a comment, answer a question or mark a step as a problem first"} onClick={() => void send("send-back")}>Send back to the agent</Button>
            <LinkButton variant="secondary" size="small" className="px-2" disabled={busy || (!Object.keys(draft.answers).length && !Object.keys(draft.checks).length)} onClick={() => void send("save")}>Save answers</LinkButton>
          </div>
        </div>
      ) : null}
    </section>
  );
}
