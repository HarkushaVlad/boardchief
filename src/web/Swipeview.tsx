// Swipeview: one card's review, a step at a time. Left and right answer the step in front of you:
// no / yes, problem / works, skip / send, send back / done. Text goes in the field on the card, and
// the swipe sends it. Back returns to the step before. "Swipeview all" goes through every card that
// waits on the owner: up and down move between them, and finishing one opens the next.
// A decision waits a few seconds before it is sent, so it can be undone.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { animate, motion, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform } from "motion/react";
import { useNavigate } from "react-router";
import { Button } from "@/components/base/buttons/button";
import { ButtonGroup, ButtonGroupItem } from "@/components/base/buttons/button-group";
import { Chip } from "@/components/base/badges/chip";
import { Divider } from "@/components/base/divider/divider";
import { Kbd } from "@/components/base/kbd/kbd";
import { ProgressTrack } from "@/components/base/progress/progress";
import { RadioCard } from "@/components/base/radio/radio-card";
import { RadioGroup } from "@/components/base/radio/radio";
import { Textarea } from "@/components/base/textarea/textarea";
import { toast } from "@/components/base/toast/toast";
import BorderGlow from "@/components/reactbits/border-glow";
import { cx } from "@/utils/cx";
import {
  RiArrowDownSLine, RiArrowGoBackLine, RiArrowLeftLine, RiArrowRightLine, RiArrowUpSLine, RiCheckboxCircleLine,
  RiCheckLine, RiCloseLine, RiExternalLinkLine, RiQuestionLine, RiRobot2Line, RiTestTubeLine,
} from "@remixicon/react";
import { STATUS_LABELS, type Card, type Status } from "../core/model.ts";
import { boardPath, cardApi, cardPath, send, useBoard } from "./api.ts";
import { Markdown } from "./Markdown.tsx";
import { MediaRow } from "./Media.tsx";
import { draftSaysSomething, emptyDraft, stepsFor, waitsOnOwner, type ReviewDraft, type ReviewStep } from "./review.ts";
import { sortCards } from "./sorting.ts";
import { PageMessage, reportProblem, RouteButton, RouteLink, SectionLabel, useShortcuts } from "./ui.tsx";

type Side = "left" | "right";
type Verdict = "done" | "send-back" | "save" | "move";

const UNDO_MS = 5000;
const FLY_MS = 200;
const UNDO_TOAST = "swipeview-undo";
const MOVE_TARGETS: Status[] = ["backlog", "todo", "in-progress", "archived"];

/** Where the owner is in one card's review. */
interface Progress { step: number; draft: ReviewDraft; text: string }

interface Pending { card: Card; verdict: Verdict; moveTo: Status | null; draft: ReviewDraft; timer: number }

const fresh = (): Progress => ({ step: 0, draft: emptyDraft(), text: "" });
const buzz = () => navigator.vibrate?.(8);

export function Swipeview({ boardId, cardId }: { boardId: string; cardId?: string }) {
  const { data, reload } = useBoard(boardId);
  const navigate = useNavigate();
  const all = !cardId;
  // The cards are taken once: the deck does not reshuffle while the owner works through it.
  const [queue, setQueue] = useState<Card[] | null>(null);
  const [index, setIndex] = useState(0);
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const [decided, setDecided] = useState<Record<string, Verdict>>({});
  const [leaving, setLeaving] = useState<Side | "up" | "down" | null>(null);
  const [entering, setEntering] = useState<"next" | "back" | "up" | "down">("next");

  useEffect(() => {
    if (!data || queue) return;
    const waiting = sortCards(data.cards.filter(waitsOnOwner), "manual");
    setQueue(cardId ? waiting.filter((card) => card.id === cardId) : waiting);
  }, [data, queue, cardId]);

  const card = queue?.[index] ?? null;
  const steps = useMemo(() => (card ? stepsFor(card) : []), [card]);
  const here = card ? progress[card.id] ?? fresh() : fresh();
  const step: ReviewStep | null = steps[here.step] ?? null;

  const update = (next: Partial<Progress>) => { if (card) setProgress((value) => ({ ...value, [card.id]: { ...here, ...next } })); };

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

  // Leaving the page sends what waits, and keeps answers given on cards not decided yet.
  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;
  const leftRef = useRef({ progress, decided, queue });
  leftRef.current = { progress, decided, queue };
  useEffect(() => () => {
    if (pendingRef.current) void commit(pendingRef.current);
    const { progress: open, decided: done, queue: cards } = leftRef.current;
    for (const entry of cards ?? []) {
      const answers = open[entry.id]?.draft;
      if (!done[entry.id] && answers && (Object.keys(answers.answers).length || Object.keys(answers.checks).length || answers.comment.trim())) {
        void commit({ card: entry, verdict: "save", moveTo: null, draft: answers, timer: 0 });
      }
    }
  }, [commit]);

  function fly(direction: Side | "up" | "down", then: () => void) {
    if (leaving) return;
    buzz();
    setLeaving(direction);
    window.setTimeout(() => { setLeaving(null); then(); }, FLY_MS);
  }

  function nextStep(draft: ReviewDraft) {
    setEntering("next");
    update({ step: here.step + 1, draft, text: "" });
  }

  function back() {
    if (!card || here.step === 0) return;
    setEntering("back");
    const previous = steps[here.step - 1]!;
    update({ step: here.step - 1, text: textFor(previous, here.draft) });
  }

  function moveTo(next: number, direction: "up" | "down") {
    if (!queue || next < 0 || next >= queue.length) return;
    fly(direction, () => { setEntering(direction); setIndex(next); });
  }

  /** The next card that is not decided yet, or the end. */
  function afterDecision(done: Record<string, Verdict>) {
    if (!queue) return;
    const next = queue.findIndex((entry, position) => position > index && !done[entry.id]);
    setEntering("next");
    setIndex(next === -1 ? queue.length : next);
  }

  function decide(verdict: Verdict, draft: ReviewDraft, moveTo: Status | null = null) {
    if (!card) return;
    if (pending) void commit(pending);
    const entry: Pending = { card, verdict, moveTo, draft, timer: 0 };
    entry.timer = window.setTimeout(() => {
      if (pendingRef.current === entry) toast.dismiss(UNDO_TOAST);
      setPending((current) => (current === entry ? null : current));
      void commit(entry);
    }, UNDO_MS);
    setPending(entry);
    toast(toastText(entry), { id: UNDO_TOAST, description: card.title, duration: UNDO_MS, actions: [{ label: "Undo", variant: "secondary", onClick: () => undoRef.current() }] });
    const done = { ...decided, [card.id]: verdict };
    setDecided(done);
    afterDecision(done);
  }

  function undo() {
    if (!pending || !queue) return;
    window.clearTimeout(pending.timer);
    toast.dismiss(UNDO_TOAST);
    setPending(null);
    setDecided((value) => { const next = { ...value }; delete next[pending.card.id]; return next; });
    setEntering("back");
    setIndex(queue.indexOf(pending.card));
  }
  const undoRef = useRef(undo);
  undoRef.current = undo;

  /** What left and right do on this step; null where a side does nothing. */
  const sides: Sides = step ? sidesOf(step, here) : { left: null, right: null, leftReady: false, rightReady: false };

  function answer(side: Side) {
    if (!step || !(side === "left" ? sides.leftReady : sides.rightReady)) return;
    const draft = here.draft;
    const text = here.text.trim();
    if (step.kind === "results") return fly(side, () => nextStep(draft));
    if (step.kind === "question") {
      const id = step.question.id;
      if (side === "left" && step.question.kind !== "yes-no") return fly("left", () => nextStep(withoutAnswer(draft, id)));
      const value = step.question.kind === "yes-no" ? (side === "right" ? "yes" : "no") : step.question.kind === "text" ? text : draft.answers[id];
      if (!value) return;
      return fly("right", () => nextStep({ ...draft, answers: { ...draft.answers, [id]: value } }));
    }
    if (step.kind === "check") {
      const id = step.check.id;
      return fly(side, () => nextStep({ ...draft, checks: { ...draft.checks, [id]: side === "right" ? true : text } }));
    }
    const comment = text || draft.comment;
    fly(side, () => decide(side === "right" ? "done" : "send-back", { ...draft, comment }));
  }

  function pickOption(option: string) {
    if (step?.kind !== "question") return;
    const id = step.question.id;
    fly("right", () => nextStep({ ...here.draft, answers: { ...here.draft.answers, [id]: option } }));
  }

  useShortcuts((event) => {
    if (event.key === "z" && pending) { undo(); return true; }
    if (event.key === "Escape") { navigate(cardId ? cardPath(boardId, cardId) : boardPath(boardId)); return true; }
    if (event.key === "Backspace") { back(); return true; }
    if (step?.kind === "question" && step.question.kind === "choice" && /^[1-9]$/u.test(event.key)) {
      const option = step.question.options?.[Number(event.key) - 1];
      if (option) pickOption(option);
      return Boolean(option);
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") { answer(event.key === "ArrowLeft" ? "left" : "right"); return true; }
    if (all && event.key === "ArrowUp") { moveTo(index - 1, "down"); return true; }
    if (all && event.key === "ArrowDown") { moveTo(index + 1, "up"); return true; }
    return false;
  });

  if (!queue) return <PageMessage loading>Loading the review…</PageMessage>;
  const exit = cardId ? cardPath(boardId, cardId) : boardPath(boardId);
  const decidedCount = Object.keys(decided).length;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-xl flex-col gap-4 px-4 py-4">
      <header className="flex items-center gap-2">
        <RouteButton variant="secondary" size="small" iconOnly leadingIcon={RiArrowLeftLine} aria-label={cardId ? "Back to the card" : "Back to the board"} to={exit} />
        <h1 className="text-headline-medium text-text-primary">{all ? "Swipeview all" : "Swipeview"}</h1>
        {all && card ? (
          <span className="ms-auto flex items-center gap-1">
            <span className="me-1 text-body-2-regular text-text-secondary tabular-nums">{index + 1} of {queue.length}</span>
            <Button variant="secondary" size="xs" iconOnly leadingIcon={RiArrowUpSLine} aria-label="Previous card" disabled={index === 0} onClick={() => moveTo(index - 1, "down")} />
            <Button variant="secondary" size="xs" iconOnly leadingIcon={RiArrowDownSLine} aria-label="Next card" disabled={index >= queue.length - 1} onClick={() => moveTo(index + 1, "up")} />
          </span>
        ) : null}
      </header>

      {card && step ? (
        <>
          <ProgressTrack size="sm" percentage={(here.step / Math.max(1, steps.length - 1)) * 100} aria-label="Steps of this card" />
          <div className="relative grid">
            <SwipeCard
              key={`${card.id}:${here.step}`}
              entering={entering}
              leaving={leaving}
              canLeft={sides.leftReady}
              canRight={sides.rightReady}
              vertical={all}
              labels={{ left: sides.left ?? "", right: sides.right ?? "" }}
              onSwipe={(direction) => (direction === "left" || direction === "right" ? answer(direction) : moveTo(direction === "up" ? index + 1 : index - 1, direction))}
            >
              <div className="flex items-center gap-2">
                <span className="min-w-0 truncate text-body-2-medium text-text-secondary">{card.title}</span>
                <RouteLink to={cardPath(boardId, card.id)} variant="secondary" size="xs" leadingIcon={RiExternalLinkLine} aria-label="Open the card" />
                <span className="ms-auto shrink-0 text-caption-1-regular text-text-tertiary tabular-nums">{here.step + 1} / {steps.length}</span>
              </div>
              <StepBody boardId={boardId} card={card} step={step} progress={here} onText={(text) => update({ text })} onPick={pickOption} onSubmit={() => answer((step.kind === "check" || step.kind === "verdict") && here.text.trim() ? "left" : "right")} />
              {step.kind === "verdict" ? (
                <>
                  <Divider className="mt-2" />
                  <div className="flex flex-wrap items-center gap-2 text-body-2-regular text-text-tertiary">
                    <Button variant="secondary" size="small" onClick={() => decide("save", here.draft)}>Later</Button>
                    <span className="ms-auto">Move to</span>
                    <ButtonGroup size="small" aria-label="Move to">
                      {MOVE_TARGETS.map((status) => <ButtonGroupItem key={status} size="small" onClick={() => fly("right", () => decide("move", here.draft, status))}>{STATUS_LABELS[status]}</ButtonGroupItem>)}
                    </ButtonGroup>
                  </div>
                </>
              ) : null}
            </SwipeCard>
          </div>

          <div className="grid grid-cols-[auto_1fr_1fr] gap-2.5 max-md:mt-auto max-md:pb-[env(safe-area-inset-bottom)]">
            <Button variant="secondary" className="h-12 rounded-2xl" iconOnly leadingIcon={RiArrowGoBackLine} aria-label="Back a step" disabled={here.step === 0} onClick={back} />
            <Action side="left" label={sides.left} ready={sides.leftReady} onPress={() => answer("left")} />
            <Action side="right" label={sides.right} ready={sides.rightReady} onPress={() => answer("right")} />
          </div>
          <p className="flex flex-wrap items-center justify-center gap-1 text-caption-1-regular text-text-tertiary pointer-coarse:hidden">
            <Kbd>←</Kbd><Kbd>→</Kbd> answer{all ? <> · <Kbd>↑</Kbd><Kbd>↓</Kbd> cards</> : null} · <Kbd>⌫</Kbd> back · <Kbd>Z</Kbd> undo · <Kbd>Esc</Kbd> leave
          </p>
        </>
      ) : (
        <Finished all={all} reviewed={decidedCount} total={queue.length} exit={exit} cardId={cardId} />
      )}
    </main>
  );
}

function Action({ side, label, ready, onPress }: { side: Side; label: string | null; ready: boolean; onPress: () => void }) {
  const Icon = side === "left" ? RiArrowLeftLine : RiArrowRightLine;
  return (
    // React Bits' BorderGlow: the edge nearest the pointer lights up, so the side you are about to
    // pick answers before you press it.
    <BorderGlow
      className={cx(!label && "invisible")}
      backgroundColor="transparent"
      borderRadius={16}
      glowRadius={28}
      glowIntensity={1}
      edgeSensitivity={10}
      coneSpread={30}
      colors={side === "right" ? ["var(--color-accent-300)", "var(--color-accent-500)", "var(--color-accent-100)"] : ["var(--color-accent-400)", "var(--color-accent-700)", "var(--color-accent-300)"]}
      glowColor={side === "right" ? "215 95 75" : "215 60 65"}
    >
      <Button
        variant={side === "right" ? "primary" : "secondary"}
        className="h-12 w-full justify-center rounded-2xl"
        leadingIcon={side === "left" ? Icon : undefined}
        trailingIcon={side === "right" ? Icon : undefined}
        disabled={!ready}
        onClick={onPress}
      >
        {label ?? ""}
      </Button>
    </BorderGlow>
  );
}

function Finished({ all, reviewed, total, exit, cardId }: { all: boolean; reviewed: number; total: number; exit: string; cardId: string | undefined }) {
  return (
    <div className="grid flex-1 place-content-center justify-items-center gap-3 text-center">
      <motion.span className="text-state-success-text" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 0.25, ease: "easeOut" }}>
        <RiCheckboxCircleLine size={48} aria-hidden="true" />
      </motion.span>
      <h2 className="text-title-3-semibold text-text-primary">{total ? (all ? "All reviewed" : "Reviewed") : "Nothing waits on you"}</h2>
      {all && total ? <p className="text-body-regular text-text-secondary">{reviewed} of {total} decided</p> : null}
      <RouteButton to={exit}>{cardId ? "Back to the card" : "Back to the board"}</RouteButton>
    </div>
  );
}

function withoutAnswer(draft: ReviewDraft, id: string): ReviewDraft {
  const answers = { ...draft.answers };
  delete answers[id];
  return { ...draft, answers };
}

/** The text a step's field shows when the owner comes back to it. */
function textFor(step: ReviewStep, draft: ReviewDraft) {
  if (step.kind === "question" && step.question.kind === "text") return draft.answers[step.question.id] ?? "";
  if (step.kind === "check") { const value = draft.checks[step.check.id]; return typeof value === "string" ? value : ""; }
  if (step.kind === "verdict") return draft.comment;
  return "";
}

/** The label of each side, and whether it can be used now (a side can show before it is ready). */
interface Sides { left: string | null; right: string | null; leftReady: boolean; rightReady: boolean }

function sidesOf(step: ReviewStep, progress: Progress): Sides {
  const sides = labelsOf(step, progress);
  const text = progress.text.trim();
  const rightReady = step.kind === "question" && step.question.kind === "text" ? Boolean(text)
    : step.kind === "question" && step.question.kind === "choice" ? Boolean(progress.draft.answers[step.question.id]) : Boolean(sides.right);
  return { ...sides, leftReady: Boolean(sides.left), rightReady };
}

function labelsOf(step: ReviewStep, progress: Progress): { left: string | null; right: string | null } {
  const text = progress.text.trim();
  if (step.kind === "results") return { left: null, right: "Next" };
  if (step.kind === "question") {
    if (step.question.kind === "yes-no") return { left: "No", right: "Yes" };
    if (step.question.kind === "text") return { left: "Skip", right: "Send" };
    return { left: "Skip", right: "Next" };
  }
  if (step.kind === "check") return { left: text ? "Send problem" : "Problem", right: "Works" };
  const failed = Object.values(progress.draft.checks).some((value) => value !== true);
  return { left: draftSaysSomething({ ...progress.draft, comment: text || progress.draft.comment }) ? "Send back" : null, right: failed ? "Done anyway" : "Done" };
}

function toastText(pending: Pending) {
  if (pending.verdict === "done") return "Marked done";
  if (pending.verdict === "send-back") return "Sent back to the agent";
  if (pending.verdict === "move" && pending.moveTo) return `Moved to ${STATUS_LABELS[pending.moveTo]}`;
  return "Saved for later";
}

function StepBody({ boardId, card, step, progress, onText, onPick, onSubmit }: {
  boardId: string;
  card: Card;
  step: ReviewStep;
  progress: Progress;
  onText: (text: string) => void;
  onPick: (option: string) => void;
  onSubmit: () => void;
}) {
  const prompt = "text-title-3-semibold text-pretty text-text-primary";
  const field = (label: string, placeholder: string) => (
    <Textarea
      aria-label={label}
      rows={2}
      autoResize
      maxRows={6}
      value={progress.text}
      placeholder={placeholder}
      onChange={onText}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); onSubmit(); }
        if (event.key === "Escape") (event.target as HTMLTextAreaElement).blur();
      }}
    />
  );
  if (step.kind === "results") {
    return (
      <div className="grid gap-3">
        <Kicker icon={RiRobot2Line}>The agent says</Kicker>
        {step.note ? <Markdown className="text-headline-regular">{step.note}</Markdown> : null}
        <MediaRow boardId={boardId} media={step.media} />
      </div>
    );
  }
  if (step.kind === "question") {
    const question = step.question;
    const chosen = progress.draft.answers[question.id] ?? null;
    return (
      <div className="grid gap-3">
        <Kicker icon={RiQuestionLine}>The agent asks</Kicker>
        <h2 className={prompt}>{question.prompt}</h2>
        <MediaRow boardId={boardId} media={question.media ?? []} labels />
        {question.kind === "choice" ? (
          <RadioGroup aria-label={question.prompt} value={chosen} onChange={onPick}>
            {question.options?.map((option, index) => (
              <RadioCard key={option} value={option} title={<span className="inline-flex items-center gap-3"><Kbd className="min-w-5 pointer-coarse:hidden">{index + 1}</Kbd>{option}</span>} />
            ))}
          </RadioGroup>
        ) : null}
        {question.kind === "text" ? field(question.prompt, "Your answer, then swipe right") : null}
      </div>
    );
  }
  if (step.kind === "check") {
    return (
      <div className="grid gap-3">
        <Kicker icon={RiTestTubeLine}>Try this</Kicker>
        <h2 className={prompt}>{step.check.text}</h2>
        <MediaRow boardId={boardId} media={step.check.media ?? []} />
        {field(`What is wrong: ${step.check.text}`, "If it does not work: what is wrong")}
      </div>
    );
  }
  const review = card.review;
  const answered = review?.questions.filter((question) => progress.draft.answers[question.id] ?? question.answer) ?? [];
  const checks = review?.checks.filter((check) => progress.draft.checks[check.id] !== undefined || check.done || check.problem) ?? [];
  return (
    <div className="grid gap-3">
      <Kicker icon={RiCheckboxCircleLine}>Decide</Kicker>
      {answered.length || checks.length ? (
        <ul className="grid gap-1.5 text-body-regular text-text-secondary">
          {answered.map((question) => <li key={question.id}>{question.prompt} <Chip variant="caption" color="neutral">{progress.draft.answers[question.id] ?? question.answer}</Chip></li>)}
          {checks.map((check) => {
            const value = progress.draft.checks[check.id] ?? (check.done ? true : check.problem ?? true);
            return value === true
              ? <li key={check.id} className="flex items-baseline gap-1.5"><RiCheckLine size={14} aria-hidden="true" className="shrink-0 text-state-success-text" />{check.text}</li>
              : <li key={check.id} className="flex items-baseline gap-1.5"><RiCloseLine size={14} aria-hidden="true" className="shrink-0 text-text-error-primary" />{check.text}{value ? `: ${value}` : ""}</li>;
          })}
        </ul>
      ) : <p className="text-body-regular text-text-secondary">{card.statusNote ?? "Nothing was asked: decide on the work itself."}</p>}
      {field("What should the agent change", "To send it back: what to change")}
    </div>
  );
}

function Kicker({ icon: Icon, children }: { icon: typeof RiRobot2Line; children: ReactNode }) {
  return <SectionLabel className="flex items-center gap-1.5"><Icon size={14} aria-hidden="true" />{children}</SectionLabel>;
}

/** A card the owner throws left or right (and in Swipeview all, up or down to change cards). */
function SwipeCard({ entering, leaving, canLeft, canRight, vertical, labels, onSwipe, children }: {
  entering: "next" | "back" | "up" | "down";
  leaving: Side | "up" | "down" | null;
  canLeft: boolean;
  canRight: boolean;
  vertical: boolean;
  labels: { left: string; right: string };
  onSwipe: (direction: Side | "up" | "down") => void;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const rotate = useTransform(x, [-300, 0, 300], [-10, 0, 10]);
  const [lean, setLean] = useState<{ side: Side | null; strength: number }>({ side: null, strength: 0 });
  useMotionValueEvent(x, "change", (value) => setLean({ side: value > 24 ? "right" : value < -24 ? "left" : null, strength: Math.min(1, Math.abs(value) / 120) }));

  useEffect(() => {
    if (!leaving) return;
    const spec = reduce ? { duration: 0 } : { duration: FLY_MS / 1000, ease: [0.32, 0, 0.67, 0] as const };
    if (leaving === "up" || leaving === "down") void animate(y, leaving === "up" ? -window.innerHeight * 0.6 : window.innerHeight * 0.6, spec);
    else void animate(x, leaving === "right" ? window.innerWidth : -window.innerWidth, spec);
  }, [leaving, reduce, x, y]);

  const from = entering === "back" ? { x: -60, opacity: 0 } : entering === "up" ? { y: 80, opacity: 0 } : entering === "down" ? { y: -80, opacity: 0 } : { scale: 0.97, y: 10, opacity: 0 };
  const side = leaving === "left" || leaving === "right" ? leaving : lean.side;
  const strength = leaving ? 1 : lean.strength;
  return (
    <motion.article
      className="relative grid min-h-80 content-start gap-4 rounded-3xl border border-border-button-default bg-background-secondary-default p-6 shadow-lg touch-pan-y select-none [&_a,&_button,&_textarea,&_label]:touch-auto [&_textarea]:select-text"
      style={{ x, y, rotate }}
      initial={reduce ? false : from}
      animate={{ x: 0, y: 0, scale: 1, opacity: 1 }}
      transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
      drag={vertical ? true : "x"}
      dragSnapToOrigin
      dragElastic={0.8}
      dragConstraints={{ top: 0, bottom: 0, left: 0, right: 0 }}
      onDragEnd={(_, info) => {
        const sideways = Math.abs(info.offset.x) > Math.abs(info.offset.y);
        if (sideways && (Math.abs(info.offset.x) > 110 || Math.abs(info.velocity.x) > 600)) {
          const direction = info.offset.x > 0 ? "right" : "left";
          if ((direction === "right" && canRight) || (direction === "left" && canLeft)) onSwipe(direction);
        } else if (vertical && !sideways && (Math.abs(info.offset.y) > 100 || Math.abs(info.velocity.y) > 600)) onSwipe(info.offset.y < 0 ? "up" : "down");
      }}
    >
      {side && labels[side] ? (
        <span
          aria-hidden="true"
          className={cx("pointer-events-none absolute top-5 z-3 rounded-lg border-2 px-3 py-1 text-headline-semibold", side === "right" ? "end-5 rotate-6 text-state-success-text" : "start-5 -rotate-6 text-text-error-primary")}
          style={{ opacity: strength }}
        >
          {labels[side]}
        </span>
      ) : null}
      {children}
    </motion.article>
  );
}

