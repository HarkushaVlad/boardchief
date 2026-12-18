// The review deck: everything waiting on the owner, one step at a time. Swipe (or press an arrow)
// to answer: right is yes / works / done, left is no / problem / send back, up is later.
import { ArrowLeft, ArrowRight, ArrowUp, Check, ExternalLink, Undo2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import type { Card } from "../core/model.ts";
import { boardPath, cardApi, cardPath, send, useBoard } from "./api.ts";
import { draftSaysSomething, emptyDraft, latestAgentNote, stepsFor, waitsOnOwner, type ReviewDraft, type ReviewStep } from "./review.ts";
import { sortCards } from "./sorting.ts";

type Direction = "left" | "right" | "up";
type Verdict = "done" | "send-back" | "save";

const UNDO_MS = 5000;

interface Pending {
  card: Card;
  verdict: Verdict;
  draft: ReviewDraft;
  timer: number;
}

export function ReviewDeck({ boardId }: { boardId: string }) {
  const { data, reload } = useBoard(boardId);
  const navigate = useNavigate();
  // Cards are taken once: the deck does not reshuffle while the owner works through it.
  const [queue, setQueue] = useState<Card[] | null>(null);
  const [cardIndex, setCardIndex] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);
  const [draft, setDraft] = useState<ReviewDraft>(emptyDraft);
  const [pending, setPending] = useState<Pending | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [writing, setWriting] = useState<null | { kind: "problem"; checkId: string } | { kind: "comment" }>(null);
  const [text, setText] = useState("");
  const [done, setDone] = useState({ approved: 0, sentBack: 0, later: 0 });

  useEffect(() => {
    if (data && !queue) setQueue(sortCards(data.cards.filter(waitsOnOwner), "manual"));
  }, [data, queue]);

  const card = queue?.[cardIndex] ?? null;
  const steps = useMemo(() => (card ? stepsFor(card) : []), [card]);
  const step: ReviewStep | null = steps[stepIndex] ?? null;

  const commit = useCallback(async (entry: Pending) => {
    window.clearTimeout(entry.timer);
    try {
      await send(cardApi(boardId, entry.card.id, "/review/respond"), "POST", {
        verdict: entry.verdict,
        answers: entry.draft.answers,
        checks: entry.draft.checks,
        comment: entry.draft.comment.trim() || null,
      });
    } catch (failure) {
      setProblem(`${entry.card.title}: ${failure instanceof Error ? failure.message : String(failure)}`);
    }
    reload();
  }, [boardId, reload]);

  // A decision waits a few seconds so it can be undone, then goes to the server.
  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;
  useEffect(() => () => { if (pendingRef.current) void commit(pendingRef.current); }, [commit]);

  function nextCard() {
    setCardIndex((index) => index + 1);
    setStepIndex(0);
    setDraft(emptyDraft());
    setWriting(null);
    setText("");
  }

  function decide(verdict: Verdict, finalDraft: ReviewDraft) {
    if (!card) return;
    if (pending) void commit(pending);
    const entry: Pending = { card, verdict, draft: finalDraft, timer: 0 };
    entry.timer = window.setTimeout(() => { setPending((current) => (current === entry ? null : current)); void commit(entry); }, UNDO_MS);
    setPending(entry);
    setDone((value) => ({
      approved: value.approved + (verdict === "done" ? 1 : 0),
      sentBack: value.sentBack + (verdict === "send-back" ? 1 : 0),
      later: value.later + (verdict === "save" ? 1 : 0),
    }));
    nextCard();
  }

  function undo() {
    if (!pending || !queue) return;
    window.clearTimeout(pending.timer);
    const index = queue.indexOf(pending.card);
    setDone((value) => ({
      approved: value.approved - (pending.verdict === "done" ? 1 : 0),
      sentBack: value.sentBack - (pending.verdict === "send-back" ? 1 : 0),
      later: value.later - (pending.verdict === "save" ? 1 : 0),
    }));
    setPending(null);
    setCardIndex(index);
    setStepIndex(stepsFor(pending.card).length - 1);
    setDraft(pending.draft);
  }

  function advance(nextDraft: ReviewDraft) {
    setDraft(nextDraft);
    setStepIndex((index) => index + 1);
    setWriting(null);
    setText("");
  }

  /** What a swipe means on this step; null when that direction does nothing here. */
  function onSwipe(direction: Direction) {
    if (!card || !step || writing) return;
    if (direction === "up") {
      if (step.kind === "verdict") {
        if (Object.keys(draft.answers).length || Object.keys(draft.checks).length) decide("save", draft);
        else {
          setDone((value) => ({ ...value, later: value.later + 1 }));
          nextCard();
        }
      } else advance(draft);
      return;
    }
    if (step.kind === "question" && step.question.kind === "yes-no") {
      advance({ ...draft, answers: { ...draft.answers, [step.question.id]: direction === "right" ? "yes" : "no" } });
    } else if (step.kind === "check") {
      if (direction === "right") advance({ ...draft, checks: { ...draft.checks, [step.check.id]: true } });
      else setWriting({ kind: "problem", checkId: step.check.id });
    } else if (step.kind === "verdict") {
      if (direction === "right") decide("done", draft);
      else if (draftSaysSomething(draft)) decide("send-back", draft);
      else setWriting({ kind: "comment" });
    }
  }

  function submitWriting() {
    if (!writing) return;
    const value = text.trim();
    if (!value) return;
    if (writing.kind === "problem") advance({ ...draft, checks: { ...draft.checks, [writing.checkId]: value } });
    else {
      const finalDraft = { ...draft, comment: value };
      setWriting(null);
      setText("");
      decide("send-back", finalDraft);
    }
  }

  const swipeable = Boolean(step && !writing && !(step.kind === "question" && step.question.kind !== "yes-no"));
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement | null)?.closest("input, textarea")) return;
      if (event.key === "z" && pending) { event.preventDefault(); undo(); return; }
      if (event.key === "Escape") { navigate(boardPath(boardId)); return; }
      if (step?.kind === "question" && step.question.kind === "choice" && /^[1-9]$/u.test(event.key)) {
        const option = step.question.options?.[Number(event.key) - 1];
        if (option) { event.preventDefault(); advance({ ...draft, answers: { ...draft.answers, [step.question.id]: option } }); }
        return;
      }
      const direction = ({ ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up" } as Record<string, Direction>)[event.key];
      if (!direction) return;
      event.preventDefault();
      if (direction === "up" || swipeable) onSwipe(direction);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (!queue) return <main className="page-message"><p>Loading the review…</p></main>;

  const labels = step ? directionLabels(step, draft) : null;
  return (
    <main className="deck-page">
      <header className="deck-header">
        <Link to={boardPath(boardId)} className="icon-button" aria-label="Back to the board"><ArrowLeft size={18} /></Link>
        <h1>Review</h1>
        {card ? <span className="deck-progress">{cardIndex + 1} of {queue.length}</span> : null}
        <div className="deck-progress-bar" aria-hidden="true"><span style={{ width: `${queue.length ? (Math.min(cardIndex, queue.length) / queue.length) * 100 : 100}%` }} /></div>
      </header>
      {problem ? <p className="board-problem" role="alert">{problem}<button type="button" onClick={() => setProblem(null)}>Dismiss</button></p> : null}

      {card && step ? (
        <div className="deck-stage">
          <SwipeCard key={`${card.id}-${stepIndex}`} enabled={swipeable} upEnabled={!writing} labels={labels!} onSwipe={onSwipe}>
            <p className="deck-card-title">
              <Link to={cardPath(boardId, card.id)} onClick={(event) => event.stopPropagation()}>{card.title}<ExternalLink size={12} aria-hidden="true" /></Link>
              <span>{stepLabel(steps, stepIndex)}</span>
            </p>
            <StepBody card={card} step={step} draft={draft} onAnswer={(answer) => step.kind === "question" && advance({ ...draft, answers: { ...draft.answers, [step.question.id]: answer } })} />
            {writing ? (
              <form className="deck-writing" onSubmit={(event) => { event.preventDefault(); submitWriting(); }}>
                <label htmlFor="deck-text">{writing.kind === "problem" ? "What is wrong?" : "What should the agent change?"}</label>
                <textarea id="deck-text" rows={3} autoFocus value={text} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => {
                  if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submitWriting(); }
                  if (event.key === "Escape") { event.stopPropagation(); setWriting(null); setText(""); }
                }} />
                <div className="form-actions">
                  <button type="submit" className="primary-button" disabled={!text.trim()}>{writing.kind === "problem" ? "Next" : "Send back"}</button>
                  <button type="button" className="text-button" onClick={() => { setWriting(null); setText(""); }}>Cancel</button>
                </div>
              </form>
            ) : null}
          </SwipeCard>
          {!writing && labels ? (
            <div className="deck-actions">
              {swipeable ? <button type="button" className="deck-action is-left" onClick={() => onSwipe("left")}><ArrowLeft size={16} aria-hidden="true" />{labels.left}</button> : <span />}
              <button type="button" className="deck-action is-up" onClick={() => onSwipe("up")}><ArrowUp size={16} aria-hidden="true" />{labels.up}</button>
              {swipeable ? <button type="button" className="deck-action is-right" onClick={() => onSwipe("right")}>{labels.right}<ArrowRight size={16} aria-hidden="true" /></button> : <span />}
            </div>
          ) : null}
          <p className="deck-keys">{swipeable ? "← → ↑ or swipe" : step.kind === "question" && step.question.kind === "choice" ? "1–9 picks · ↑ skips" : "↑ skips"} · Z undoes · Esc leaves</p>
        </div>
      ) : (
        <div className="deck-empty">
          <Check size={28} aria-hidden="true" />
          <h2>{queue.length ? "All reviewed" : "Nothing waits on you"}</h2>
          {queue.length ? <p>{done.approved} done · {done.sentBack} sent back · {done.later} for later</p> : null}
          <Link className="primary-button" to={boardPath(boardId)}>Back to the board</Link>
        </div>
      )}

      {pending ? (
        <div className="deck-toast" role="status">
          <span>{pending.verdict === "done" ? "Marked done" : pending.verdict === "send-back" ? "Sent back to the agent" : "Saved for later"}: {pending.card.title}</span>
          <button type="button" onClick={undo}><Undo2 size={14} aria-hidden="true" />Undo</button>
        </div>
      ) : null}
    </main>
  );
}

function stepLabel(steps: ReviewStep[], index: number) {
  const step = steps[index]!;
  if (step.kind === "verdict") return "Decide";
  const count = steps.length - 1;
  return `Step ${index + 1} of ${count}`;
}

function directionLabels(step: ReviewStep, draft: ReviewDraft): { left: string; right: string; up: string } {
  if (step.kind === "question") return step.question.kind === "yes-no" ? { left: "No", right: "Yes", up: "Skip" } : { left: "", right: "", up: "Skip" };
  if (step.kind === "check") return { left: "Problem", right: "Works", up: "Skip" };
  const failed = Object.values(draft.checks).some((value) => value !== true);
  return { left: draftSaysSomething(draft) ? "Send back" : "Send back…", right: failed ? "Done anyway" : "Done", up: "Later" };
}

function StepBody({ card, step, draft, onAnswer }: { card: Card; step: ReviewStep; draft: ReviewDraft; onAnswer: (answer: string) => void }) {
  const [text, setText] = useState("");
  if (step.kind === "question") {
    const question = step.question;
    return (
      <div className="deck-body">
        <p className="deck-kicker">The agent asks</p>
        <h2 className="deck-prompt">{question.prompt}</h2>
        {question.kind === "choice" ? (
          <div className="deck-options">{question.options?.map((option, index) => <button type="button" key={option} className="deck-option" onClick={() => onAnswer(option)}><kbd>{index + 1}</kbd>{option}</button>)}</div>
        ) : null}
        {question.kind === "text" ? (
          <form className="deck-writing" onSubmit={(event) => { event.preventDefault(); if (text.trim()) onAnswer(text.trim()); }}>
            <textarea rows={3} autoFocus value={text} placeholder="Your answer" onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); if (text.trim()) onAnswer(text.trim()); } }} />
            <div className="form-actions"><button type="submit" className="primary-button" disabled={!text.trim()}>Next</button></div>
          </form>
        ) : null}
      </div>
    );
  }
  if (step.kind === "check") {
    return (
      <div className="deck-body">
        <p className="deck-kicker">Try this</p>
        <h2 className="deck-prompt">{step.check.text}</h2>
      </div>
    );
  }
  const note = latestAgentNote(card);
  const answered = card.review?.questions.filter((question) => draft.answers[question.id] ?? question.answer) ?? [];
  const failed = card.review?.checks.filter((check) => typeof draft.checks[check.id] === "string" || (draft.checks[check.id] === undefined && check.problem)) ?? [];
  return (
    <div className="deck-body">
      {note ? <><p className="deck-kicker">The agent says</p><p className="deck-note">{note}</p></> : null}
      {card.statusNote ? <><p className="deck-kicker">Status</p><p className="deck-text">{card.statusNote}</p></> : null}
      {card.doneWhen.length ? (
        <>
          <p className="deck-kicker">Done when</p>
          <ul className="deck-list">{card.doneWhen.map((line) => <li key={line}>{line}</li>)}</ul>
        </>
      ) : null}
      {answered.length || failed.length ? (
        <>
          <p className="deck-kicker">Your answers</p>
          <ul className="deck-list">
            {answered.map((question) => <li key={question.id}>{question.prompt} → <b>{draft.answers[question.id] ?? question.answer}</b></li>)}
            {failed.map((check) => <li key={check.id} className="is-problem"><X size={12} aria-hidden="true" />{check.text}: {String(draft.checks[check.id] ?? check.problem)}</li>)}
          </ul>
        </>
      ) : null}
    </div>
  );
}

/** A card the owner throws left, right or up. Buttons and arrow keys do the same. */
function SwipeCard({ enabled, upEnabled, labels, onSwipe, children }: {
  enabled: boolean;
  upEnabled: boolean;
  labels: { left: string; right: string; up: string };
  onSwipe: (direction: Direction) => void;
  children: ReactNode;
}) {
  const [offset, setOffset] = useState({ x: 0, y: 0 });
  const [leaving, setLeaving] = useState<Direction | null>(null);
  const start = useRef<{ x: number; y: number; t: number; id: number } | null>(null);

  const direction: Direction | null = leaving ?? (Math.abs(offset.x) > Math.abs(offset.y)
    ? (offset.x > 40 ? "right" : offset.x < -40 ? "left" : null)
    : offset.y < -40 ? "up" : null);
  const strength = Math.min(1, Math.max(Math.abs(offset.x), Math.abs(offset.y)) / 140);

  function finish(chosen: Direction) {
    setLeaving(chosen);
    window.setTimeout(() => onSwipe(chosen), 160);
  }

  return (
    <article
      className={`deck-card ${leaving ? `is-leaving-${leaving}` : ""} ${start.current ? "is-held" : ""}`}
      style={leaving ? undefined : { transform: `translate(${offset.x}px, ${Math.min(0, offset.y)}px) rotate(${offset.x / 22}deg)` }}
      onPointerDown={(event) => {
        if ((event.target as HTMLElement).closest("button, a, textarea, input")) return;
        if (!enabled && !upEnabled) return;
        start.current = { x: event.clientX, y: event.clientY, t: performance.now(), id: event.pointerId };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!start.current || start.current.id !== event.pointerId) return;
        const x = enabled ? event.clientX - start.current.x : 0;
        const y = upEnabled ? event.clientY - start.current.y : 0;
        setOffset({ x, y });
      }}
      onPointerUp={(event) => {
        if (!start.current) return;
        const elapsed = Math.max(1, performance.now() - start.current.t);
        const fast = Math.abs(offset.x) / elapsed > 0.6;
        start.current = null;
        if (enabled && (Math.abs(offset.x) > 120 || (fast && Math.abs(offset.x) > 40)) && Math.abs(offset.x) > Math.abs(offset.y)) finish(offset.x > 0 ? "right" : "left");
        else if (upEnabled && offset.y < -110) finish("up");
        else setOffset({ x: 0, y: 0 });
        event.currentTarget.releasePointerCapture(event.pointerId);
      }}
      onPointerCancel={() => { start.current = null; setOffset({ x: 0, y: 0 }); }}
    >
      {direction && labels[direction] ? <span className={`deck-stamp is-${direction}`} style={{ opacity: leaving ? 1 : strength }}>{labels[direction]}</span> : null}
      {children}
    </article>
  );
}
