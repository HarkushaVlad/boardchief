// Swipeview: a stack of every card that waits on the owner, endless: up and down (a drag, the arrow
// keys or a click) go round it. The card in front is open at its review, a step at a time; left and
// right answer the step: no / yes, problem / works, skip / send, send back / done. Text goes in the
// field on the card, and the swipe sends it. A decided card leaves the stack. From a card's page,
// Swipeview holds only that card. A decision waits a few seconds before it is sent, so it can be undone.
import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { animate, motion, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform } from "motion/react";
import { useNavigate } from "react-router";
import { Button } from "@/components/base/buttons/button";
import { LinkButton } from "@/components/base/buttons/link-button";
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
  RiArrowGoBackLine, RiArrowLeftLine, RiArrowRightLine, RiCheckboxCircleLine,
  RiCheckLine, RiCloseLine, RiExternalLinkLine, RiQuestionLine, RiRobot2Line, RiTestTubeLine,
} from "@remixicon/react";
import { STATUS_LABELS, type Card, type Status } from "../core/model.ts";
import { boardPath, cardApi, cardPath, send, useBoard } from "./api.ts";
import { Markdown } from "./Markdown.tsx";
import { MediaRow } from "./Media.tsx";
import { draftSaysSomething, emptyDraft, latestAgentMedia, latestAgentNote, stepsFor, waitsOnOwner, type ReviewDraft, type ReviewStep } from "./review.ts";
import { sortCards } from "./sorting.ts";
import { PageMessage, reportProblem, RouteButton, RouteLink, SectionLabel, STATUS_ICONS, useShortcuts } from "./ui.tsx";

type Side = "left" | "right";
/** How the card in front came in: the next or previous step, or from elsewhere in the stack. */
type Entering = "next" | "back" | "card";
type Verdict = "done" | "send-back" | "save" | "move";

const UNDO_MS = 5000;
const FLY_MS = 200;
const UNDO_TOAST = "swipeview-undo";
const MOVE_TARGETS: Status[] = ["backlog", "todo", "in-progress", "archived"];
/** How many cards of the stack show above and below the open one. */
/** How many cards of the stack show around the open one: fewer on a phone, so the open card keeps its room. */
const SHOWN = { roomy: { above: 2, below: 4 }, tight: { above: 1, below: 2 } };
const TIGHT = "(max-width: 639px), (max-height: 760px)";
const STACK_SPRING = { type: "spring", stiffness: 520, damping: 42, mass: 0.8 } as const;

/** Where the owner is in one card's review. */
interface Progress { step: number; draft: ReviewDraft; text: string }

interface Pending { card: Card; verdict: Verdict; moveTo: Status | null; draft: ReviewDraft; timer: number }

const fresh = (): Progress => ({ step: 0, draft: emptyDraft(), text: "" });
const buzz = () => navigator.vibrate?.(8);
/** A refused swipe: a rough double knock, unlike the light tick of an answer. */
const knock = () => navigator.vibrate?.([35, 45, 35]);

export function Swipeview({ boardId, cardId }: { boardId: string; cardId?: string }) {
  const { data, reload } = useBoard(boardId);
  const navigate = useNavigate();
  // The cards are taken once: the stack does not reshuffle while the owner works through it.
  const [queue, setQueue] = useState<Card[] | null>(null);
  const tight = useMedia(TIGHT);
  // A swipe that cannot answer yet: the card shakes back and the step shows what it still needs.
  const [refusal, setRefusal] = useState<{ count: number; text: string | null }>({ count: 0, text: null });
  const [activeId, setActiveId] = useState<string | null>(null);
  const [progress, setProgress] = useState<Record<string, Progress>>({});
  const [pending, setPending] = useState<Pending | null>(null);
  const [decided, setDecided] = useState<Record<string, Verdict>>({});
  const [leaving, setLeaving] = useState<Side | null>(null);
  const [entering, setEntering] = useState<Entering>("card");

  useEffect(() => {
    if (!data || queue) return;
    const waiting = sortCards(data.cards.filter(waitsOnOwner), "manual");
    const taken = cardId ? waiting.filter((card) => card.id === cardId) : waiting;
    setQueue(taken);
    setActiveId(taken[0]?.id ?? null);
  }, [data, queue, cardId]);

  const visible = useMemo(() => (queue ?? []).filter((card) => !decided[card.id]), [queue, decided]);
  const card = visible.find((entry) => entry.id === activeId) ?? visible[0] ?? null;
  const position = card ? visible.indexOf(card) : -1;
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

  function fly(direction: Side, then: () => void) {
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

  /** Up and down the stack, round and round: +1 is the card below. */
  function moveBy(delta: number) {
    const next = visible.length > 1 && delta ? visible[(((position + delta) % visible.length) + visible.length) % visible.length] : undefined;
    if (!next || leaving) return;
    buzz();
    setEntering("card");
    setActiveId(next.id);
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
    setDecided({ ...decided, [card.id]: verdict });
    // The card below takes its place; at the bottom of the stack, the one above.
    setEntering("card");
    setActiveId(visible.length > 1 ? visible[(position + 1) % visible.length]!.id : null);
  }

  function undo() {
    if (!pending) return;
    window.clearTimeout(pending.timer);
    toast.dismiss(UNDO_TOAST);
    setPending(null);
    setDecided((value) => { const next = { ...value }; delete next[pending.card.id]; return next; });
    setEntering("card");
    setActiveId(pending.card.id);
  }
  const undoRef = useRef(undo);
  undoRef.current = undo;

  /** What left and right do on this step; null where a side does nothing. */
  const sides: Sides = step ? sidesOf(step, here) : { left: null, right: null, leftReady: false, rightReady: false };

  function answer(side: Side) {
    if (!step) return;
    if (!(side === "left" ? sides.leftReady : sides.rightReady)) {
      knock();
      setRefusal((value) => ({ count: value.count + 1, text: needsOf(step, side) }));
      return;
    }
    const draft = here.draft;
    const text = here.text.trim();
    if (step.kind === "question") {
      const id = step.question.id;
      if (side === "left" && step.question.kind !== "yes-no") return fly("left", () => nextStep(withoutAnswer(draft, id)));
      const value = step.question.kind === "yes-no" ? (side === "right" ? "yes" : "no") : step.question.kind === "text" ? text : draft.answers[id];
      if (!value) return;
      return fly(side, () => nextStep({ ...draft, answers: { ...draft.answers, [id]: value } }));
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
    if (event.key === "ArrowUp") { moveBy(-1); return true; }
    if (event.key === "ArrowDown") { moveBy(1); return true; }
    return false;
  });

  if (!queue) return <PageMessage loading>Loading the review…</PageMessage>;
  const exit = cardId ? cardPath(boardId, cardId) : boardPath(boardId);
  const decidedCount = Object.keys(decided).length;
  // The stack goes round: the cards above are the ones before, from its end too; each shows once.
  const others = visible.length - 1;
  const shown = tight ? SHOWN.tight : SHOWN.roomy;
  const belowCount = Math.min(shown.below, others);
  const aboveCount = Math.min(shown.above, others - belowCount);
  const around = (offset: number) => visible[(((position + offset) % visible.length) + visible.length) % visible.length]!;
  const above = Array.from({ length: aboveCount }, (_, index) => ({ card: around(index - aboveCount), offset: index - aboveCount }));
  const below = Array.from({ length: belowCount }, (_, index) => ({ card: around(index + 1), offset: index + 1 }));
  const hidden = others - aboveCount - belowCount;

  return (
    <main className="mx-auto flex h-dvh w-full max-w-xl flex-col gap-3 overflow-x-clip px-3 py-3 sm:px-4 sm:py-4">
      <header className="flex items-center gap-2">
        <RouteButton variant="secondary" size="small" iconOnly leadingIcon={RiArrowLeftLine} aria-label={cardId ? "Back to the card" : "Back to the board"} to={exit} />
        <h1 className="text-headline-medium text-text-primary">Swipeview</h1>
        {card && (queue.length > 1) ? (
          <span className="ms-auto text-body-2-regular text-text-secondary tabular-nums">
            {position + 1} of {visible.length}{decidedCount ? <span className="text-text-tertiary"> · {decidedCount} decided</span> : null}
          </span>
        ) : null}
      </header>

      {card && step ? (
        <>
          {/* The stack: every card that waits on you. The one in front is open; drag it up or down, or click another. */}
          <ol className="flex min-h-0 flex-1 flex-col gap-1.5" aria-label="Cards waiting on you">
            {above.map(({ card: entry, offset }, index) => (
              <motion.li key={entry.id} layout transition={STACK_SPRING} className="shrink-0" style={{ opacity: 0.55 + 0.2 * index }}>
                <Strip card={entry} progress={progress[entry.id]} onOpen={() => moveBy(offset)} />
              </motion.li>
            ))}
            <motion.li key={card.id} layout transition={STACK_SPRING} className="my-1 flex min-h-0 flex-1 flex-col gap-2.5" aria-current="true">
              <SwipeCard
                key={`${card.id}:${here.step}`}
                refusals={refusal.count}
                entering={entering}
                leaving={leaving}
                canLeft={sides.leftReady}
                canRight={sides.rightReady}
                canUp={visible.length > 1}
                canDown={visible.length > 1}
                labels={{ left: sides.left ?? "", right: sides.right ?? "" }}
                onSwipe={(direction) => (direction === "left" || direction === "right" ? answer(direction) : moveBy(direction === "up" ? 1 : -1))}
              >
                <div className="flex items-center gap-2">
                  <span className="min-w-0 truncate text-body-medium text-text-primary">{card.title}</span>
                  <RouteLink to={cardPath(boardId, card.id)} variant="secondary" size="xs" leadingIcon={RiExternalLinkLine} aria-label="Open the card" />
                  <span className="ms-auto shrink-0 text-caption-1-regular text-text-tertiary tabular-nums">{here.step + 1} / {steps.length}</span>
                </div>
                <ProgressTrack size="sm" percentage={(here.step / Math.max(1, steps.length - 1)) * 100} aria-label="Steps of this card" />
                <AgentNote boardId={boardId} card={card} />
                <StepBody key={`${card.id}:${here.step}`} refusal={refusal} boardId={boardId} card={card} step={step} progress={here} onText={(text) => update({ text })} onPick={pickOption} onSubmit={() => answer((step.kind === "check" || step.kind === "verdict") && here.text.trim() ? "left" : "right")} />
                {step.kind === "verdict" ? (
                  <>
                    <Divider className="mt-2" />
                    <div className="flex flex-wrap items-center gap-2 text-body-2-regular text-text-tertiary">
                      <Button variant="secondary" size="small" onClick={() => decide("save", here.draft)}>Later</Button>
                      <span className="ms-auto">Move to</span>
                      <ButtonGroup size="small" aria-label="Move to">
                        {MOVE_TARGETS.map((status) => <ButtonGroupItem key={status} size="small" leadingIcon={STATUS_ICONS[status]} aria-label={STATUS_LABELS[status]} title={STATUS_LABELS[status]} onClick={() => fly("right", () => decide("move", here.draft, status))}><span className="max-sm:hidden">{STATUS_LABELS[status]}</span></ButtonGroupItem>)}
                      </ButtonGroup>
                    </div>
                  </>
                ) : null}
              </SwipeCard>
              <div className="grid shrink-0 grid-cols-[auto_1fr_1fr] gap-2.5">
                <Button variant="secondary" className="h-12 rounded-2xl" iconOnly leadingIcon={RiArrowGoBackLine} aria-label="Back a step" disabled={here.step === 0} onClick={back} />
                <Action side="left" label={sides.left} ready={sides.leftReady} onPress={() => answer("left")} />
                <Action side="right" label={sides.right} ready={sides.rightReady} onPress={() => answer("right")} />
              </div>
            </motion.li>
            {below.map(({ card: entry, offset }, index) => (
              <motion.li key={entry.id} layout transition={STACK_SPRING} className="shrink-0" style={{ opacity: 1 - 0.14 * index, scale: 1 - 0.02 * (index + 1) }}>
                <Strip card={entry} progress={progress[entry.id]} onOpen={() => moveBy(offset)} />
              </motion.li>
            ))}
            {hidden ? <li className="shrink-0 text-center text-caption-1-regular text-text-tertiary">{hidden} more in the stack</li> : null}
          </ol>
          <p className="flex flex-wrap items-center justify-center gap-1 text-caption-1-regular text-text-tertiary pointer-coarse:hidden">
            <Kbd>←</Kbd><Kbd>→</Kbd> answer{visible.length > 1 ? <> · drag up or down, <Kbd>↑</Kbd><Kbd>↓</Kbd> cards</> : null} · <Kbd>⌫</Kbd> back · <Kbd>Z</Kbd> undo · <Kbd>Esc</Kbd> leave
          </p>
        </>
      ) : (
        <Finished reviewed={decidedCount} total={queue.length} exit={exit} cardId={cardId} />
      )}
    </main>
  );
}

/** A card further down (or up) the stack: its title and where its review stands. Click to open it. */
function Strip({ card, progress, onOpen }: { card: Card; progress: Progress | undefined; onOpen: () => void }) {
  const steps = stepsFor(card).length;
  const questions = card.review?.questions.filter((question) => !question.answer).length ?? 0;
  const checks = card.review?.checks.filter((check) => !check.done && !check.problem).length ?? 0;
  const summary = progress?.step ? `step ${progress.step + 1} of ${steps}` : [questions ? `${questions} ${questions === 1 ? "question" : "questions"}` : null, checks ? `${checks} ${checks === 1 ? "step" : "steps"}` : null].filter(Boolean).join(" · ") || "decide";
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex w-full items-center gap-2 rounded-2xl border border-border-button-default bg-background-secondary-default px-4 py-2.5 text-start outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
    >
      <span className="min-w-0 truncate text-body-2-medium text-text-primary">{card.title}</span>
      <span className="ms-auto shrink-0 text-caption-1-regular text-text-tertiary">{summary}</span>
    </button>
  );
}

/** What the agent said when it asked: the context for every step of the card, short until opened. */
function AgentNote({ boardId, card }: { boardId: string; card: Card }) {
  const [open, setOpen] = useState(false);
  const note = latestAgentNote(card);
  const media = latestAgentMedia(card);
  if (!note && !media.length) return null;
  const long = Boolean(note && (note.length > 160 || note.includes("\n")));
  return (
    <section className="grid gap-2 rounded-2xl bg-background-primary-default p-3">
      <span className="flex items-center gap-1.5 text-caption-1-medium text-text-secondary"><RiRobot2Line size={13} aria-hidden="true" />The agent says</span>
      {note ? <Markdown className={cx("text-body-2-regular", long && !open && "max-h-11 overflow-hidden [mask-image:linear-gradient(to_bottom,black_55%,transparent)]")}>{note}</Markdown> : null}
      {long ? <LinkButton variant="secondary" size="xs" className="justify-self-start" onClick={() => setOpen((value) => !value)}>{open ? "Less" : "More"}</LinkButton> : null}
      <MediaRow boardId={boardId} media={media} compact />
    </section>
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
        leadingIcon={side === "left" ? Icon : undefined}
        trailingIcon={side === "right" ? Icon : undefined}
        // Not disabled: a press that cannot answer yet says what is missing, like a refused swipe.
        className={cx("h-12 w-full justify-center rounded-2xl", !ready && "opacity-50")}
        aria-disabled={!ready}
        onClick={onPress}
      >
        {label ?? ""}
      </Button>
    </BorderGlow>
  );
}

function Finished({ reviewed, total, exit, cardId }: { reviewed: number; total: number; exit: string; cardId: string | undefined }) {
  return (
    <div className="grid flex-1 place-content-center justify-items-center gap-3 text-center">
      <motion.span className="text-state-success-text" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 0.25, ease: "easeOut" }}>
        <RiCheckboxCircleLine size={48} aria-hidden="true" />
      </motion.span>
      <h2 className="text-title-3-semibold text-text-primary">{total ? "All reviewed" : "Nothing waits on you"}</h2>
      {total ? <p className="text-body-regular text-text-secondary">{reviewed} of {total} decided</p> : null}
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
  if (step.kind === "question") {
    if (step.question.kind === "yes-no") return { left: "No", right: "Yes" };
    if (step.question.kind === "text") return { left: "Skip", right: "Send" };
    return { left: "Skip", right: "Next" };
  }
  if (step.kind === "check") return { left: text ? "Send problem" : "Problem", right: "Works" };
  const failed = Object.values(progress.draft.checks).some((value) => value !== true);
  return { left: draftSaysSomething({ ...progress.draft, comment: text || progress.draft.comment }) ? "Send back" : null, right: failed ? "Done anyway" : "Done" };
}

/** What a step still needs before this side can answer it. */
function needsOf(step: ReviewStep, side: Side): string | null {
  if (step.kind === "question" && side === "right") return step.question.kind === "text" ? "Type an answer first, or skip it" : "Pick an option first, or skip it";
  if (step.kind === "verdict" && side === "left") return "To send it back, write what to change";
  return null;
}

function toastText(pending: Pending) {
  if (pending.verdict === "done") return "Marked done";
  if (pending.verdict === "send-back") return "Sent back to the agent";
  if (pending.verdict === "move" && pending.moveTo) return `Moved to ${STATUS_LABELS[pending.moveTo]}`;
  return "Saved for later";
}

function StepBody({ boardId, card, step, progress, refusal, onText, onPick, onSubmit }: {
  boardId: string;
  refusal: { count: number; text: string | null };
  card: Card;
  step: ReviewStep;
  progress: Progress;
  onText: (text: string) => void;
  onPick: (option: string) => void;
  onSubmit: () => void;
}) {
  const prompt = "text-title-3-semibold text-pretty text-text-primary";
  // After a refused swipe the part still to fill is outlined for a moment, with what it needs under it.
  const [flash, setFlash] = useState<string | null>(null);
  const seen = useRef(refusal.count);
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusal.count === seen.current) return;
    seen.current = refusal.count;
    setFlash(refusal.text);
    target.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
    const timer = window.setTimeout(() => setFlash(null), 1800);
    return () => window.clearTimeout(timer);
  }, [refusal]);
  const needed = (child: ReactNode) => (
    <div ref={target} className={cx("grid scroll-mb-4 gap-2 rounded-2xl outline-2 outline-offset-4 transition-[outline-color] duration-300", flash ? "outline-border-error-default" : "outline-transparent")}>
      {child}
      {flash ? <p role="status" className="text-body-2-medium text-text-error-primary">{flash}</p> : null}
    </div>
  );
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
  if (step.kind === "question") {
    const question = step.question;
    const chosen = progress.draft.answers[question.id] ?? null;
    return (
      <div className="grid gap-3">
        <Kicker icon={RiQuestionLine}>The agent asks</Kicker>
        <h2 className={prompt}>{question.prompt}</h2>
        <MediaRow boardId={boardId} media={question.media ?? []} labels />
        {question.kind === "choice" ? needed(
          <RadioGroup aria-label={question.prompt} value={chosen} onChange={onPick}>
            {question.options?.map((option, index) => (
              <RadioCard key={option} value={option} title={<span className="inline-flex items-center gap-3"><Kbd className="min-w-5 pointer-coarse:hidden">{index + 1}</Kbd>{option}</span>} />
            ))}
          </RadioGroup>,
        ) : null}
        {question.kind === "text" ? needed(field(question.prompt, "Your answer, then swipe right")) : null}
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
      {needed(field("What should the agent change", "To send it back: what to change"))}
    </div>
  );
}

function Kicker({ icon: Icon, children }: { icon: typeof RiRobot2Line; children: ReactNode }) {
  return <SectionLabel className="flex items-center gap-1.5"><Icon size={14} aria-hidden="true" />{children}</SectionLabel>;
}

/** The open card: thrown left or right to answer, dragged up or down to move through the stack. */
function SwipeCard({ entering, leaving, refusals, canLeft, canRight, canUp, canDown, labels, onSwipe, children }: {
  entering: Entering;
  refusals: number;
  leaving: Side | null;
  canLeft: boolean;
  canRight: boolean;
  canUp: boolean;
  canDown: boolean;
  labels: { left: string; right: string };
  onSwipe: (direction: Side | "up" | "down") => void;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const rotate = useTransform(x, [-300, 0, 300], [-10, 0, 10]);
  const [lean, setLean] = useState<{ side: Side | null; strength: number }>({ side: null, strength: 0 });
  const scroller = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  // A refused answer: the card shakes where it stands.
  const shaken = useRef(refusals);
  useEffect(() => {
    if (refusals === shaken.current) return;
    shaken.current = refusals;
    if (!reduce) void animate(x, [0, -14, 11, -7, 4, 0], { duration: 0.38, ease: "easeOut" });
  }, [refusals, reduce, x]);
  useEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const measure = () => setOverflows(element.scrollHeight > element.clientHeight + 1);
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    for (const child of element.children) observer.observe(child);
    measure();
    return () => observer.disconnect();
  }, []);
  useMotionValueEvent(x, "change", (value) => setLean({ side: value > 24 ? "right" : value < -24 ? "left" : null, strength: Math.min(1, Math.abs(value) / 120) }));

  useEffect(() => {
    if (!leaving) return;
    const spec = reduce ? { duration: 0 } : { duration: FLY_MS / 1000, ease: [0.32, 0, 0.67, 0] as const };
    void animate(x, leaving === "right" ? window.innerWidth : -window.innerWidth, spec);
  }, [leaving, reduce, x]);

  const from = entering === "back" ? { x: -60, opacity: 0 } : entering === "card" ? { scale: 0.98, opacity: 0.4 } : { scale: 0.97, y: 10, opacity: 0 };
  const side = leaving ?? lean.side;
  const strength = leaving ? 1 : lean.strength;
  return (
    <motion.article
      className="relative flex min-h-0 flex-1 cursor-grab flex-col rounded-3xl border border-border-button-default bg-background-secondary-default shadow-lg touch-none select-none active:cursor-grabbing [&_a,&_button,&_textarea,&_label]:cursor-auto [&_textarea]:touch-auto [&_textarea]:select-text"
      style={{ x, y, rotate }}
      initial={reduce ? false : from}
      animate={{ x: 0, y: 0, scale: 1, opacity: 1 }}
      transition={{ duration: 0.22, ease: [0.2, 0, 0, 1] }}
      drag
      // A gesture keeps the direction it starts in: sideways answers, up or down changes the card.
      dragDirectionLock
      dragSnapToOrigin
      // Up and down follow the finger where the stack goes on, and resist where it ends.
      // A side that cannot answer yet still gives a little, so the swipe is felt and then refused.
      dragElastic={{ left: canLeft ? 0.8 : 0.3, right: canRight ? 0.8 : 0.3, top: canUp ? 0.8 : 0.15, bottom: canDown ? 0.8 : 0.15 }}
      dragConstraints={{ top: 0, bottom: 0, left: 0, right: 0 }}
      onDragEnd={(_, info) => {
        const sideways = Math.abs(info.offset.x) > Math.abs(info.offset.y);
        if (sideways && (Math.abs(info.offset.x) > 110 || Math.abs(info.velocity.x) > 600)) {
          // Swiped toward an answer it cannot give yet: the parent refuses it with a knock and a shake.
          const direction = info.offset.x > 0 ? "right" : "left";
          onSwipe(direction);
        } else if (sideways && Math.abs(info.offset.x) > 40 && !(info.offset.x > 0 ? canRight : canLeft)) {
          onSwipe(info.offset.x > 0 ? "right" : "left");
        } else if (!sideways && (Math.abs(info.offset.y) > 80 || Math.abs(info.velocity.y) > 500)) {
          const direction = info.offset.y < 0 ? "up" : "down";
          if ((direction === "up" && canUp) || (direction === "down" && canDown)) onSwipe(direction);
        }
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
      {/* Long content scrolls inside the card; on a touch screen it then pans instead of dragging. */}
      <div ref={scroller} className={cx("grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-y-auto p-4 sm:p-6", overflows && "touch-pan-y")}>
        {children}
      </div>
    </motion.article>
  );
}

function useMedia(query: string) {
  const [matches, setMatches] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const list = window.matchMedia(query);
    const change = () => setMatches(list.matches);
    list.addEventListener("change", change);
    return () => list.removeEventListener("change", change);
  }, [query]);
  return matches;
}
