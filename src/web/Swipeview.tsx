// Swipeview, the quick review: everything waiting on the owner, one step at a time — first what the agent did,
// then each question and step to check, then the decision. Swipe or press an arrow: right is
// yes / works / done, left is no / problem / send back, up is skip or later. C writes a note for the
// agent at any step. Every decision can be undone for a few seconds before it is sent.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { animate, motion, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform } from "motion/react";
import { Link, useNavigate } from "react-router";
import { STATUS_LABELS, type Card, type Decision, type Status } from "../core/model.ts";
import { boardPath, cardApi, cardPath, send, useBoard } from "./api.ts";
import { SWIPEVIEW, draftSaysSomething, emptyDraft, latestAgentNote, stepsFor, waitsOnOwner, type ReviewDraft, type ReviewStep } from "./review.ts";
import { sortCards } from "./sorting.ts";
import { Button } from "@/components/base/buttons/button";
import { LinkButton } from "@/components/base/buttons/link-button";
import { RiArrowGoBackLine, RiArrowLeftLine, RiArrowRightLine, RiArrowUpLine, RiChatNewLine, RiCheckLine, RiCloseLine, RiExternalLinkLine, RiGitCommitLine } from "@remixicon/react";
import { RouteButton } from "./ui.tsx";

type Direction = "left" | "right" | "up";
type Verdict = "done" | "send-back" | "save" | "move";
type Writing = { kind: "problem"; checkId: string } | { kind: "send-back" } | { kind: "note" };

const UNDO_MS = 5000;
const FLY_MS = 220;
const MOVE_TARGETS: Status[] = ["backlog", "todo", "in-progress", "archived"];

interface Pending {
  card: Card;
  verdict: Verdict;
  moveTo: Status | null;
  draft: ReviewDraft;
  timer: number;
}

const buzz = () => navigator.vibrate?.(8);

export function Swipeview({ boardId }: { boardId: string }) {
  const { data, reload } = useBoard(boardId);
  const navigate = useNavigate();
  // Cards are taken once: the deck does not reshuffle while the owner works through it.
  const [queue, setQueue] = useState<Card[] | null>(null);
  const [cardIndex, setCardIndex] = useState(0);
  const [stepIndex, setStepIndex] = useState(0);
  const [draft, setDraft] = useState<ReviewDraft>(emptyDraft);
  const [pending, setPending] = useState<Pending | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [writing, setWriting] = useState<Writing | null>(null);
  const [text, setText] = useState("");
  const [leaving, setLeaving] = useState<Direction | null>(null);
  const [entering, setEntering] = useState<"next" | "back">("next");
  const [tally, setTally] = useState({ done: 0, sentBack: 0, later: 0, moved: 0 });

  useEffect(() => {
    if (data && !queue) setQueue(sortCards(data.cards.filter(waitsOnOwner), "manual"));
  }, [data, queue]);

  const card = queue?.[cardIndex] ?? null;
  const steps = useMemo(() => (card ? stepsFor(card) : []), [card]);
  const step: ReviewStep | null = steps[stepIndex] ?? null;
  const decisions = useMemo(() => (card ? (data?.decisions ?? []).filter((decision) => decision.cardId === card.id && !decision.rejected) : []), [card, data]);

  const commit = useCallback(async (entry: Pending) => {
    window.clearTimeout(entry.timer);
    try {
      await send(cardApi(boardId, entry.card.id, "/review/respond"), "POST", {
        verdict: entry.verdict,
        answers: entry.draft.answers,
        checks: entry.draft.checks,
        comment: entry.draft.comment.trim() || null,
        ...(entry.moveTo ? { moveTo: entry.moveTo } : {}),
      });
    } catch (failure) {
      setProblem(`${entry.card.title}: ${failure instanceof Error ? failure.message : String(failure)}`);
    }
    reload();
  }, [boardId, reload]);

  // A decision waits a few seconds so it can be undone; leaving the page sends it at once.
  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;
  useEffect(() => () => { if (pendingRef.current) void commit(pendingRef.current); }, [commit]);

  function resetStep() {
    setWriting(null);
    setText("");
    setEntering("next");
  }

  function nextCard() {
    setCardIndex((index) => index + 1);
    setStepIndex(0);
    setDraft(emptyDraft());
    resetStep();
  }

  function decide(verdict: Verdict, finalDraft: ReviewDraft, moveTo: Status | null = null) {
    if (!card) return;
    if (pending) void commit(pending);
    const entry: Pending = { card, verdict, moveTo, draft: finalDraft, timer: 0 };
    entry.timer = window.setTimeout(() => { setPending((current) => (current === entry ? null : current)); void commit(entry); }, UNDO_MS);
    setPending(entry);
    setTally((value) => count(value, verdict, 1));
    nextCard();
  }

  function undo() {
    if (!pending || !queue) return;
    window.clearTimeout(pending.timer);
    setTally((value) => count(value, pending.verdict, -1));
    setPending(null);
    setCardIndex(queue.indexOf(pending.card));
    setStepIndex(stepsFor(pending.card).length - 1);
    setDraft(pending.draft);
    setWriting(null);
    setText("");
    setEntering("back");
  }

  function advance(nextDraft: ReviewDraft) {
    setDraft(nextDraft);
    setStepIndex((index) => index + 1);
    resetStep();
  }

  /** What a direction does here: moves on (the card flies), opens a text box, or nothing. */
  function outcome(direction: Direction): "fly" | "write" | null {
    if (!step) return null;
    if (direction === "up") return "fly";
    if (step.kind === "question") return step.question.kind === "yes-no" ? "fly" : null;
    if (step.kind === "check") return direction === "right" ? "fly" : "write";
    if (step.kind === "results") return direction === "right" ? "fly" : "write";
    return direction === "right" || draftSaysSomething(draft) ? "fly" : "write";
  }

  function apply(direction: Direction) {
    if (!card || !step) return;
    if (direction === "up") {
      if (step.kind !== "verdict") return advance(draft);
      if (Object.keys(draft.answers).length || Object.keys(draft.checks).length || draft.comment.trim()) return decide("save", draft);
      setTally((value) => ({ ...value, later: value.later + 1 }));
      return nextCard();
    }
    if (step.kind === "results") {
      if (direction === "right") advance(draft);
      else setWriting({ kind: "send-back" });
    } else if (step.kind === "question") {
      advance({ ...draft, answers: { ...draft.answers, [step.question.id]: direction === "right" ? "yes" : "no" } });
    } else if (step.kind === "check") {
      if (direction === "right") advance({ ...draft, checks: { ...draft.checks, [step.check.id]: true } });
      else setWriting({ kind: "problem", checkId: step.check.id });
    } else if (direction === "right") decide("done", draft);
    else if (draftSaysSomething(draft)) decide("send-back", draft);
    else setWriting({ kind: "send-back" });
  }

  /** Every way of answering — swipe, button, key — goes through here, so they all animate alike. */
  function go(direction: Direction) {
    if (leaving || writing) return;
    const result = outcome(direction);
    if (!result) return;
    buzz();
    if (result === "write") return apply(direction);
    setLeaving(direction);
    window.setTimeout(() => {
      setLeaving(null);
      apply(direction);
    }, FLY_MS);
  }

  function submitWriting() {
    if (!writing) return;
    const value = text.trim();
    if (!value) return;
    if (writing.kind === "problem") return advance({ ...draft, checks: { ...draft.checks, [writing.checkId]: value } });
    const comment = [draft.comment.trim(), value].filter(Boolean).join("\n");
    if (writing.kind === "note") {
      setDraft({ ...draft, comment });
      setWriting(null);
      setText("");
      return;
    }
    // Sending back from the results: the note is kept and the owner goes on through the questions.
    if (step?.kind === "results") return advance({ ...draft, comment });
    setWriting(null);
    setText("");
    setLeaving("left");
    window.setTimeout(() => { setLeaving(null); decide("send-back", { ...draft, comment }); }, FLY_MS);
  }

  const swipeable = Boolean(step && !writing && (outcome("left") || outcome("right")));
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if ((event.target as HTMLElement | null)?.closest("input, textarea, select")) return;
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      if (event.key === "z" && pending) { event.preventDefault(); undo(); return; }
      if (event.key === "Escape") { navigate(boardPath(boardId)); return; }
      if (event.key === "c" && step && !writing) { event.preventDefault(); setWriting({ kind: "note" }); return; }
      if (step?.kind === "question" && step.question.kind === "choice" && /^[1-9]$/u.test(event.key)) {
        const option = step.question.options?.[Number(event.key) - 1];
        if (option) { event.preventDefault(); pick(option); }
        return;
      }
      const direction = ({ ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up" } as Record<string, Direction>)[event.key];
      if (!direction) return;
      event.preventDefault();
      go(direction);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  function pick(answer: string) {
    if (step?.kind !== "question" || leaving) return;
    buzz();
    const id = step.question.id;
    setLeaving("right");
    window.setTimeout(() => { setLeaving(null); advance({ ...draft, answers: { ...draft.answers, [id]: answer } }); }, FLY_MS);
  }

  function move(status: Status) {
    if (leaving) return;
    buzz();
    setLeaving("up");
    window.setTimeout(() => { setLeaving(null); decide("move", draft, status); }, FLY_MS);
  }

  if (!queue) return <main className="page-message"><p>Loading the review…</p></main>;

  const labels = step ? directionLabels(step, draft) : null;
  const remaining = queue.length - cardIndex;
  return (
    <main className="deck-page">
      <header className="deck-header">
        <RouteButton variant="secondary" size="small" iconOnly leadingIcon={RiArrowLeftLine} aria-label="Back to the board" to={boardPath(boardId)} />
        <h1>{SWIPEVIEW}</h1>
        {card ? <span className="deck-progress">{cardIndex + 1} of {queue.length}</span> : null}
        <div className="deck-progress-bar" aria-hidden="true"><span style={{ width: `${queue.length ? (Math.min(cardIndex, queue.length) / queue.length) * 100 : 100}%` }} /></div>
      </header>
      {problem ? <p className="board-problem" role="alert">{problem}<button type="button" onClick={() => setProblem(null)}>Dismiss</button></p> : null}

      {card && step && labels ? (
        <div className="deck-stage">
          <div className="deck-pile">
            {remaining > 2 || steps.length - stepIndex > 2 ? <div className="deck-ghost is-far" aria-hidden="true" /> : null}
            {remaining > 1 || steps.length - stepIndex > 1 ? <div className="deck-ghost" aria-hidden="true" /> : null}
            <SwipeCard key={`${card.id}-${stepIndex}`} entering={entering} leaving={leaving} canSide={swipeable} canUp={!writing} labels={labels} onSwipe={go}>
              <p className="deck-card-title">
                <Link to={cardPath(boardId, card.id)}>{card.title}<RiExternalLinkLine size={12} aria-hidden="true" /></Link>
                <span>{stepLabel(steps, stepIndex)}</span>
              </p>
              <StepBody card={card} step={step} draft={draft} decisions={decisions} onPick={pick} onMove={move} />
              {writing ? (
                <form className="deck-writing" onSubmit={(event) => { event.preventDefault(); submitWriting(); }}>
                  <label htmlFor="deck-text">{writing.kind === "problem" ? "What is wrong?" : writing.kind === "note" ? "A note for the agent" : "What should the agent change?"}</label>
                  <textarea id="deck-text" rows={3} autoFocus value={text} onChange={(event) => setText(event.target.value)} onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submitWriting(); }
                    if (event.key === "Escape") { event.stopPropagation(); setWriting(null); setText(""); }
                  }} />
                  <div className="form-actions">
                    <Button type="submit" size="small" disabled={!text.trim()}>{writing.kind === "send-back" && step.kind === "verdict" ? "Send back" : writing.kind === "note" ? "Add" : "Next"}</Button>
                    <LinkButton variant="secondary" size="small" className="px-2" onClick={() => { setWriting(null); setText(""); }}>Cancel</LinkButton>
                  </div>
                </form>
              ) : draft.comment ? (
                <p className="deck-my-note"><RiChatNewLine size={13} aria-hidden="true" />{draft.comment}</p>
              ) : null}
            </SwipeCard>
          </div>
          {!writing ? (
            <div className="deck-actions">
              {swipeable && outcome("left") ? <button type="button" className="deck-action is-left" onClick={() => go("left")}><RiArrowLeftLine size={16} aria-hidden="true" />{labels.left}</button> : <span />}
              <button type="button" className="deck-action is-up" onClick={() => go("up")}><RiArrowUpLine size={16} aria-hidden="true" />{labels.up}</button>
              {swipeable && outcome("right") ? <button type="button" className="deck-action is-right" onClick={() => go("right")}>{labels.right}<RiArrowRightLine size={16} aria-hidden="true" /></button> : <span />}
            </div>
          ) : null}
          {!writing ? (
            <p className="deck-keys">
              <LinkButton variant="secondary" size="small" leadingIcon={RiChatNewLine} onClick={() => setWriting({ kind: "note" })}>Note for the agent</LinkButton>
              <span>{step.kind === "question" && step.question.kind === "choice" ? "1–9 picks" : "← → ↑ or swipe"} · C note · Z undo · Esc leave</span>
            </p>
          ) : null}
        </div>
      ) : (
        <div className="deck-empty">
          <span className="deck-empty-mark"><RiCheckLine size={30} aria-hidden="true" /></span>
          <h2>{queue.length ? "All reviewed" : "Nothing waits on you"}</h2>
          {queue.length ? <p>{[tally.done && `${tally.done} done`, tally.sentBack && `${tally.sentBack} sent back`, tally.moved && `${tally.moved} moved`, tally.later && `${tally.later} for later`].filter(Boolean).join(" · ") || "Nothing decided"}</p> : null}
          <RouteButton to={boardPath(boardId)}>Back to the board</RouteButton>
        </div>
      )}

      {pending ? (
        <div className="deck-toast" role="status" key={pending.timer}>
          <span>{toastText(pending)}: {pending.card.title}</span>
          <button type="button" onClick={undo}><RiArrowGoBackLine size={14} aria-hidden="true" />Undo</button>
          <i className="deck-toast-timer" style={{ animationDuration: `${UNDO_MS}ms` }} aria-hidden="true" />
        </div>
      ) : null}
    </main>
  );
}

function count(value: { done: number; sentBack: number; later: number; moved: number }, verdict: Verdict, by: 1 | -1) {
  return {
    done: value.done + (verdict === "done" ? by : 0),
    sentBack: value.sentBack + (verdict === "send-back" ? by : 0),
    later: value.later + (verdict === "save" ? by : 0),
    moved: value.moved + (verdict === "move" ? by : 0),
  };
}

function toastText(pending: Pending) {
  if (pending.verdict === "done") return "Marked done";
  if (pending.verdict === "send-back") return "Sent back to the agent";
  if (pending.verdict === "move" && pending.moveTo) return `Moved to ${STATUS_LABELS[pending.moveTo]}`;
  return "Saved for later";
}

function stepLabel(steps: ReviewStep[], index: number) {
  const step = steps[index]!;
  if (step.kind === "verdict") return "Decide";
  if (step.kind === "results") return "What was done";
  return `${index} of ${steps.length - 2}`;
}

function directionLabels(step: ReviewStep, draft: ReviewDraft): { left: string; right: string; up: string } {
  if (step.kind === "results") return { left: "Needs changes", right: "Go through it", up: "Skip to decide" };
  if (step.kind === "question") return step.question.kind === "yes-no" ? { left: "No", right: "Yes", up: "Skip" } : { left: "", right: "Picked", up: "Skip" };
  if (step.kind === "check") return { left: "Problem", right: "Works", up: "Skip" };
  const failed = Object.values(draft.checks).some((value) => value !== true);
  return { left: draftSaysSomething(draft) ? "Send back" : "Send back…", right: failed ? "Done anyway" : "Done", up: "Later" };
}

function Results({ card, decisions }: { card: Card; decisions: Decision[] }) {
  const note = latestAgentNote(card);
  return (
    <>
      {note ? <><p className="deck-kicker">The agent says</p><p className="deck-note">{note}</p></> : null}
      {card.statusNote ? <><p className="deck-kicker">Status</p><p className="deck-text">{card.statusNote}</p></> : null}
      {card.doneWhen.length ? (
        <>
          <p className="deck-kicker">Done when</p>
          <ul className="deck-list">{card.doneWhen.map((line) => <li key={line}>{line}</li>)}</ul>
        </>
      ) : null}
      {decisions.length ? (
        <>
          <p className="deck-kicker">Decisions</p>
          <ul className="deck-list">
            {decisions.slice(-3).map((decision) => (
              <li key={decision.id}>{decision.text}{decision.commits.length ? <span className="deck-commits"><RiGitCommitLine size={12} aria-hidden="true" />{decision.commits.map((sha) => sha.slice(0, 7)).join(", ")}</span> : null}</li>
            ))}
          </ul>
        </>
      ) : null}
      {!note && !card.statusNote && !card.doneWhen.length && !decisions.length ? <p className="deck-text">The agent left no summary. Open the card to see everything.</p> : null}
    </>
  );
}

function StepBody({ card, step, draft, decisions, onPick, onMove }: {
  card: Card;
  step: ReviewStep;
  draft: ReviewDraft;
  decisions: Decision[];
  onPick: (answer: string) => void;
  onMove: (status: Status) => void;
}) {
  const [text, setText] = useState("");
  if (step.kind === "results") return <div className="deck-body"><Results card={card} decisions={decisions} /></div>;
  if (step.kind === "question") {
    const question = step.question;
    return (
      <div className="deck-body">
        <p className="deck-kicker">The agent asks</p>
        <h2 className="deck-prompt">{question.prompt}</h2>
        {question.kind === "choice" ? (
          <div className="deck-options">{question.options?.map((option, index) => <button type="button" key={option} className="deck-option" onClick={() => onPick(option)}><kbd>{index + 1}</kbd>{option}</button>)}</div>
        ) : null}
        {question.kind === "text" ? (
          <form className="deck-writing" onSubmit={(event) => { event.preventDefault(); if (text.trim()) onPick(text.trim()); }}>
            <textarea rows={3} autoFocus value={text} placeholder="Your answer" onChange={(event) => setText(event.target.value)} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); if (text.trim()) onPick(text.trim()); } }} />
            <div className="form-actions"><Button type="submit" size="small" disabled={!text.trim()}>Next</Button></div>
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
  const asked = card.review?.questions.length || card.review?.checks.length;
  const answered = card.review?.questions.filter((question) => draft.answers[question.id] ?? question.answer) ?? [];
  const checks = card.review?.checks.filter((check) => draft.checks[check.id] !== undefined || check.done || check.problem) ?? [];
  return (
    <div className="deck-body">
      {asked ? (
        <>
          <p className="deck-kicker">Your answers</p>
          {answered.length || checks.length ? (
            <ul className="deck-list deck-answers">
              {answered.map((question) => <li key={question.id}>{question.prompt} → <b>{draft.answers[question.id] ?? question.answer}</b></li>)}
              {checks.map((check) => {
                const value = draft.checks[check.id] ?? (check.done ? true : check.problem ?? true);
                return value === true
                  ? <li key={check.id} className="is-ok"><RiCheckLine size={12} aria-hidden="true" />{check.text}</li>
                  : <li key={check.id} className="is-problem"><RiCloseLine size={12} aria-hidden="true" />{check.text}: {value}</li>;
              })}
            </ul>
          ) : <p className="deck-text">You skipped everything.</p>}
        </>
      ) : <Results card={card} decisions={decisions} />}
      <div className="deck-move">
        <span>Move to</span>
        {MOVE_TARGETS.map((status) => <button type="button" key={status} className="chip" onClick={() => onMove(status)}>{STATUS_LABELS[status]}</button>)}
      </div>
    </div>
  );
}

/** A card the owner throws left, right or up. Buttons and keys throw it the same way (`leaving`). */
function SwipeCard({ entering, leaving, canSide, canUp, labels, onSwipe, children }: {
  entering: "next" | "back";
  leaving: Direction | null;
  canSide: boolean;
  canUp: boolean;
  labels: { left: string; right: string; up: string };
  onSwipe: (direction: Direction) => void;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const rotate = useTransform(x, [-300, 0, 300], [-14, 0, 14]);
  const [lean, setLean] = useState<{ direction: Direction | null; strength: number }>({ direction: null, strength: 0 });

  useMotionValueEvent(x, "change", () => setLean(leanOf(x.get(), y.get())));
  useMotionValueEvent(y, "change", () => setLean(leanOf(x.get(), y.get())));

  // Thrown by a button or a key: fly the same way a swipe would.
  useEffect(() => {
    if (!leaving) return;
    const width = window.innerWidth;
    const spec = reduce ? { duration: 0 } : { duration: FLY_MS / 1000, ease: [0.32, 0, 0.67, 0] as const };
    if (leaving === "up") void animate(y, -window.innerHeight, spec);
    else void animate(x, leaving === "right" ? width : -width, spec);
  }, [leaving, reduce, x, y]);

  const direction = leaving ?? lean.direction;
  const strength = leaving ? 1 : lean.strength;
  return (
    <motion.article
      className="deck-card"
      style={{ x, y, rotate }}
      initial={reduce ? false : entering === "back" ? { x: -window.innerWidth / 2, rotate: -12, opacity: 0 } : { scale: 0.94, y: 14, opacity: 0.5 }}
      animate={{ scale: 1, opacity: 1, ...(entering === "back" ? { x: 0, rotate: 0 } : { y: 0 }) }}
      transition={{ type: "spring", stiffness: 420, damping: 32 }}
      drag={canSide && canUp ? true : canSide ? "x" : canUp ? "y" : false}
      dragSnapToOrigin
      dragElastic={0.9}
      dragConstraints={{ top: 0, bottom: 0, left: 0, right: 0 }}
      whileDrag={{ cursor: "grabbing", scale: 1.02 }}
      onDragEnd={(_, info) => {
        const sideways = Math.abs(info.offset.x) > Math.abs(info.offset.y);
        if (canSide && sideways && (Math.abs(info.offset.x) > 110 || Math.abs(info.velocity.x) > 600)) onSwipe(info.offset.x > 0 ? "right" : "left");
        else if (canUp && !sideways && (info.offset.y < -100 || info.velocity.y < -600)) onSwipe("up");
      }}
    >
      {direction && labels[direction] ? <span className={`deck-stamp is-${direction}`} style={{ opacity: strength }}>{labels[direction]}</span> : null}
      {children}
    </motion.article>
  );
}

function leanOf(x: number, y: number): { direction: Direction | null; strength: number } {
  const direction: Direction | null = Math.abs(x) > Math.abs(y) ? (x > 30 ? "right" : x < -30 ? "left" : null) : y < -30 ? "up" : null;
  return { direction, strength: Math.min(1, Math.max(Math.abs(x), Math.abs(y)) / 130) };
}
