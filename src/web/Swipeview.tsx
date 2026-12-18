// Swipeview, the quick review: everything waiting on the owner, one step at a time — first what the agent did,
// then each question and step to check, then the decision. Swipe or press an arrow: right is
// yes / works / done, left is no / problem / send back, up is skip or later. C writes a note for the
// agent at any step. Every decision can be undone for a few seconds before it is sent.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { animate, motion, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform } from "motion/react";
import { Link, useNavigate } from "react-router";
import { Chip } from "@/components/base/badges/chip";
import { Kbd } from "@/components/base/kbd/kbd";
import { ProgressTrack } from "@/components/base/progress/progress";
import { Textarea } from "@/components/base/textarea/textarea";
import { toast } from "@/components/base/toast/toast";
import { cx } from "@/utils/cx";
import { STATUS_LABELS, type Card, type Decision, type Status } from "../core/model.ts";
import { boardPath, cardApi, cardPath, send, useBoard } from "./api.ts";
import { SWIPEVIEW, draftSaysSomething, emptyDraft, latestAgentNote, stepsFor, waitsOnOwner, type ReviewDraft, type ReviewStep } from "./review.ts";
import { sortCards } from "./sorting.ts";
import { Button } from "@/components/base/buttons/button";
import { LinkButton } from "@/components/base/buttons/link-button";
import { RiArrowLeftLine, RiArrowRightLine, RiArrowUpLine, RiChatNewLine, RiCheckLine, RiCloseLine, RiExternalLinkLine, RiGitCommitLine } from "@remixicon/react";
import { linkClassName, PageMessage, reportProblem, RouteButton, SectionLabel, useShortcuts } from "./ui.tsx";

type Direction = "left" | "right" | "up";
type Verdict = "done" | "send-back" | "save" | "move";
type Writing = { kind: "problem"; checkId: string } | { kind: "send-back" } | { kind: "note" };

const UNDO_MS = 5000;
const FLY_MS = 220;
const UNDO_TOAST = "swipeview-undo";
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
      reportProblem(failure, `${entry.card.title}: not sent`);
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
    entry.timer = window.setTimeout(() => {
      if (pendingRef.current === entry) toast.dismiss(UNDO_TOAST);
      setPending((current) => (current === entry ? null : current));
      void commit(entry);
    }, UNDO_MS);
    setPending(entry);
    toast(toastText(entry), { id: UNDO_TOAST, description: card.title, duration: UNDO_MS, actions: [{ label: "Undo", variant: "secondary", onClick: () => undoRef.current() }] });
    setTally((value) => count(value, verdict, 1));
    nextCard();
  }

  function undo() {
    if (!pending || !queue) return;
    window.clearTimeout(pending.timer);
    toast.dismiss(UNDO_TOAST);
    setTally((value) => count(value, pending.verdict, -1));
    setPending(null);
    setCardIndex(queue.indexOf(pending.card));
    setStepIndex(stepsFor(pending.card).length - 1);
    setDraft(pending.draft);
    setWriting(null);
    setText("");
    setEntering("back");
  }

  const undoRef = useRef(undo);
  undoRef.current = undo;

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
  useShortcuts((event) => {
    if (event.key === "z" && pending) { undo(); return true; }
    if (event.key === "Escape") { navigate(boardPath(boardId)); return true; }
    if (event.key === "c" && step && !writing) { setWriting({ kind: "note" }); return true; }
    if (step?.kind === "question" && step.question.kind === "choice" && /^[1-9]$/u.test(event.key)) {
      const option = step.question.options?.[Number(event.key) - 1];
      if (option) pick(option);
      return Boolean(option);
    }
    const direction = ({ ArrowLeft: "left", ArrowRight: "right", ArrowUp: "up" } as Record<string, Direction>)[event.key];
    if (!direction) return false;
    go(direction);
    return true;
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

  if (!queue) return <PageMessage>Loading the review…</PageMessage>;

  const labels = step ? directionLabels(step, draft) : null;
  const remaining = queue.length - cardIndex;
  const actionClass = "h-12 justify-center rounded-2xl";
  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-180 flex-col gap-4 p-4">
      <header className="flex flex-wrap items-center gap-3">
        <RouteButton variant="secondary" size="small" iconOnly leadingIcon={RiArrowLeftLine} aria-label="Back to the board" to={boardPath(boardId)} />
        <h1 className="text-title-3-semibold text-text-primary">{SWIPEVIEW}</h1>
        {card ? <span className="ms-auto text-body-2-regular text-text-secondary tabular-nums">{cardIndex + 1} of {queue.length}</span> : null}
        <ProgressTrack size="sm" className="basis-full" percentage={queue.length ? (Math.min(cardIndex, queue.length) / queue.length) * 100 : 100} />
      </header>

      {card && step && labels ? (
        <div className="flex flex-1 flex-col gap-4">
          <div className="relative grid h-[min(540px,60dvh)] pb-5 max-md:h-auto max-md:flex-1">
            {remaining > 2 || steps.length - stepIndex > 2 ? <Ghost far /> : null}
            {remaining > 1 || steps.length - stepIndex > 1 ? <Ghost /> : null}
            <SwipeCard key={`${card.id}-${stepIndex}`} entering={entering} leaving={leaving} canSide={swipeable} canUp={!writing} labels={labels} onSwipe={go}>
              <p className="mb-4 flex justify-between gap-3 text-body-2-regular">
                <Link to={cardPath(boardId, card.id)} className={cx(linkClassName, "inline-flex items-center gap-1.5 text-body-2-semibold")}>{card.title}<RiExternalLinkLine size={12} aria-hidden="true" /></Link>
                <span className="whitespace-nowrap text-text-tertiary">{stepLabel(steps, stepIndex)}</span>
              </p>
              <StepBody card={card} step={step} draft={draft} decisions={decisions} onPick={pick} onMove={move} />
              {writing ? (
                <form className="mt-4 grid gap-2" onSubmit={(event) => { event.preventDefault(); submitWriting(); }}>
                  <Textarea
                    label={writing.kind === "problem" ? "What is wrong?" : writing.kind === "note" ? "A note for the agent" : "What should the agent change?"}
                    rows={3}
                    autoResize
                    autoFocus
                    value={text}
                    onChange={setText}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); submitWriting(); }
                      if (event.key === "Escape") { setWriting(null); setText(""); }
                    }}
                  />
                  <div className="flex gap-1.5">
                    <Button type="submit" size="small" disabled={!text.trim()}>{writing.kind === "send-back" && step.kind === "verdict" ? "Send back" : writing.kind === "note" ? "Add" : "Next"}</Button>
                    <LinkButton variant="secondary" size="small" className="px-2" onClick={() => { setWriting(null); setText(""); }}>Cancel</LinkButton>
                  </div>
                </form>
              ) : draft.comment ? (
                <p className="mt-4 flex items-baseline gap-2 rounded-2lg bg-accent-500/10 px-3 py-2 text-body-regular whitespace-pre-wrap text-text-primary"><RiChatNewLine size={13} aria-hidden="true" className="shrink-0" />{draft.comment}</p>
              ) : null}
            </SwipeCard>
          </div>
          {!writing ? (
            <div className="grid grid-cols-2 gap-2.5 max-md:mt-auto max-md:pb-[env(safe-area-inset-bottom)] md:grid-cols-[1fr_auto_1fr]">
              {swipeable && outcome("left") ? <Button variant="secondary" className={actionClass} leadingIcon={RiArrowLeftLine} onClick={() => go("left")}>{labels.left}</Button> : <span />}
              <Button variant="secondary" className={cx(actionClass, "max-md:order-last max-md:col-span-2")} leadingIcon={RiArrowUpLine} onClick={() => go("up")}>{labels.up}</Button>
              {swipeable && outcome("right") ? <Button className={actionClass} trailingIcon={RiArrowRightLine} onClick={() => go("right")}>{labels.right}</Button> : <span />}
            </div>
          ) : null}
          {!writing ? (
            <div className="flex flex-wrap items-center justify-between gap-3">
              <LinkButton variant="secondary" size="small" leadingIcon={RiChatNewLine} onClick={() => setWriting({ kind: "note" })}>Note for the agent</LinkButton>
              <p className="flex flex-wrap items-center gap-1 text-caption-1-regular text-text-tertiary pointer-coarse:hidden">
                {step.kind === "question" && step.question.kind === "choice" ? <><Kbd>1–9</Kbd> picks</> : <><Kbd>←</Kbd><Kbd>→</Kbd><Kbd>↑</Kbd> or swipe</>}
                {" · "}<Kbd>C</Kbd> note · <Kbd>Z</Kbd> undo · <Kbd>Esc</Kbd> leave
              </p>
            </div>
          ) : null}
        </div>
      ) : (
        <div className="grid flex-1 place-content-center justify-items-center gap-3 text-center">
          <motion.span
            className="grid size-16 place-items-center rounded-full bg-status-lime-background text-status-lime-text"
            initial={{ scale: 0.4, opacity: 0 }}
            animate={{ scale: 1, opacity: 1 }}
            transition={{ type: "spring", stiffness: 420, damping: 18 }}
          >
            <RiCheckLine size={30} aria-hidden="true" />
          </motion.span>
          <h2 className="text-title-3-semibold text-text-primary">{queue.length ? "All reviewed" : "Nothing waits on you"}</h2>
          {queue.length ? <p className="text-body-regular text-text-secondary">{[tally.done && `${tally.done} done`, tally.sentBack && `${tally.sentBack} sent back`, tally.moved && `${tally.moved} moved`, tally.later && `${tally.later} for later`].filter(Boolean).join(" · ") || "Nothing decided"}</p> : null}
          <RouteButton to={boardPath(boardId)}>Back to the board</RouteButton>
        </div>
      )}
    </main>
  );
}

/** The next cards in the pile, peeking out under the one in hand. */
function Ghost({ far = false }: { far?: boolean }) {
  return (
    <div
      aria-hidden="true"
      className={cx(
        "col-start-1 row-start-1 origin-bottom rounded-3xl border border-separator-border bg-background-secondary-default",
        far ? "z-0 translate-y-5 scale-92 opacity-40" : "z-1 translate-y-2.5 scale-96 opacity-70",
      )}
    />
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

const kicker = "mt-2.5";
const bodyText = "text-body-regular whitespace-pre-wrap text-text-secondary";
const listClass = "grid list-disc gap-1 ps-4.5 text-body-regular text-text-secondary";

function Results({ card, decisions }: { card: Card; decisions: Decision[] }) {
  const note = latestAgentNote(card);
  return (
    <>
      {note ? <><SectionLabel className={kicker}>The agent says</SectionLabel><p className="text-headline-regular whitespace-pre-wrap text-text-primary">{note}</p></> : null}
      {card.statusNote ? <><SectionLabel className={kicker}>Status</SectionLabel><p className={bodyText}>{card.statusNote}</p></> : null}
      {card.doneWhen.length ? (
        <>
          <SectionLabel className={kicker}>Done when</SectionLabel>
          <ul className={listClass}>{card.doneWhen.map((line) => <li key={line}>{line}</li>)}</ul>
        </>
      ) : null}
      {decisions.length ? (
        <>
          <SectionLabel className={kicker}>Decisions</SectionLabel>
          <ul className={listClass}>
            {decisions.slice(-3).map((decision) => (
              <li key={decision.id}>
                {decision.text}
                {decision.commits.length ? <Chip variant="caption" color="soft" className="ms-2 gap-1 font-mono"><RiGitCommitLine size={12} aria-hidden="true" />{decision.commits.map((sha) => sha.slice(0, 7)).join(", ")}</Chip> : null}
              </li>
            ))}
          </ul>
        </>
      ) : null}
      {!note && !card.statusNote && !card.doneWhen.length && !decisions.length ? <p className={bodyText}>The agent left no summary. Open the card to see everything.</p> : null}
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
  const prompt = "mt-1 text-title-2-semibold text-pretty text-text-primary";
  if (step.kind === "results") return <div className="grid gap-2"><Results card={card} decisions={decisions} /></div>;
  if (step.kind === "question") {
    const question = step.question;
    return (
      <div className="grid gap-2">
        <SectionLabel className={kicker}>The agent asks</SectionLabel>
        <h2 className={prompt}>{question.prompt}</h2>
        {question.kind === "choice" ? (
          <div className="mt-3 grid gap-2">
            {question.options?.map((option, index) => (
              <button
                type="button"
                key={option}
                className="flex items-center gap-3 rounded-2xl border border-border-button-default bg-background-primary-default px-3.5 py-3 text-start text-body-medium text-text-primary outline-none transition-colors duration-150 hover:border-accent-500 hover:bg-background-primary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                onClick={() => onPick(option)}
              >
                <Kbd className="min-w-5 pointer-coarse:hidden">{index + 1}</Kbd>{option}
              </button>
            ))}
          </div>
        ) : null}
        {question.kind === "text" ? (
          <form className="mt-3 grid gap-2" onSubmit={(event) => { event.preventDefault(); if (text.trim()) onPick(text.trim()); }}>
            <Textarea aria-label={question.prompt} rows={3} autoResize autoFocus value={text} placeholder="Your answer" onChange={setText} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); if (text.trim()) onPick(text.trim()); } }} />
            <div className="flex"><Button type="submit" size="small" disabled={!text.trim()}>Next</Button></div>
          </form>
        ) : null}
      </div>
    );
  }
  if (step.kind === "check") {
    return (
      <div className="grid gap-2">
        <SectionLabel className={kicker}>Try this</SectionLabel>
        <h2 className={prompt}>{step.check.text}</h2>
      </div>
    );
  }
  const asked = card.review?.questions.length || card.review?.checks.length;
  const answered = card.review?.questions.filter((question) => draft.answers[question.id] ?? question.answer) ?? [];
  const checks = card.review?.checks.filter((check) => draft.checks[check.id] !== undefined || check.done || check.problem) ?? [];
  return (
    <div className="grid gap-2">
      {asked ? (
        <>
          <SectionLabel className={kicker}>Your answers</SectionLabel>
          {answered.length || checks.length ? (
            <ul className="grid gap-1 text-body-regular text-text-secondary">
              {answered.map((question) => <li key={question.id}>{question.prompt} → <b className="text-body-semibold text-text-primary">{draft.answers[question.id] ?? question.answer}</b></li>)}
              {checks.map((check) => {
                const value = draft.checks[check.id] ?? (check.done ? true : check.problem ?? true);
                return value === true
                  ? <li key={check.id} className="flex items-baseline gap-1.5 text-state-success-text"><RiCheckLine size={12} aria-hidden="true" className="shrink-0" />{check.text}</li>
                  : <li key={check.id} className="flex items-baseline gap-1.5 text-text-error-primary"><RiCloseLine size={12} aria-hidden="true" className="shrink-0" />{check.text}: {value}</li>;
              })}
            </ul>
          ) : <p className={bodyText}>You skipped everything.</p>}
        </>
      ) : <Results card={card} decisions={decisions} />}
      <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t border-separator-border pt-3.5 text-body-2-regular text-text-tertiary">
        <span className="me-1">Move to</span>
        {MOVE_TARGETS.map((status) => <Button key={status} variant="secondary" size="xs" onClick={() => onMove(status)}>{STATUS_LABELS[status]}</Button>)}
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
      className="relative z-2 col-start-1 row-start-1 h-full cursor-grab touch-none overflow-auto rounded-3xl border border-border-button-default bg-background-secondary-default p-5.5 shadow-lg select-none sm:p-6 [&_a,&_button,&_textarea]:cursor-auto [&_a,&_button,&_textarea]:touch-auto [&_textarea]:select-text"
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
      {direction && labels[direction] ? (
        <span
          className={cx(
            "pointer-events-none absolute top-4.5 z-3 rounded-lg border-2 px-3 py-1 text-title-3-bold uppercase",
            direction === "right" && "end-4.5 rotate-8 text-state-success-text",
            direction === "left" && "start-4.5 -rotate-8 text-text-error-primary",
            direction === "up" && "start-1/2 -translate-x-1/2 text-text-secondary",
          )}
          style={{ opacity: strength }}
        >
          {labels[direction]}
        </span>
      ) : null}
      {children}
    </motion.article>
  );
}

function leanOf(x: number, y: number): { direction: Direction | null; strength: number } {
  const direction: Direction | null = Math.abs(x) > Math.abs(y) ? (x > 30 ? "right" : x < -30 ? "left" : null) : y < -30 ? "up" : null;
  return { direction, strength: Math.min(1, Math.max(Math.abs(x), Math.abs(y)) / 130) };
}
