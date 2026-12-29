// Swipeview: a deck of every card that waits on the owner, endless: the next card lies behind the
// one in front, blurred; dragging the front card down (or up, for the one before) sends it away and
// brings the one behind forward, round and round. The card in front is open at its review, a step at a time; left and
// right answer the step: no / yes, problem / works, skip / send, send back / done. Text goes in the
// field on the card, and the swipe sends it. A decided card leaves the stack. From a card's page,
// Swipeview holds only that card. A decision waits a few seconds before it is sent, so it can be undone.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { animate, motion, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform, type MotionValue } from "motion/react";
import { Button } from "@/components/base/buttons/button";
import { LinkButton } from "@/components/base/buttons/link-button";
import { ButtonGroup, ButtonGroupItem } from "@/components/base/buttons/button-group";
import { Chip } from "@/components/base/badges/chip";
import { Divider } from "@/components/base/divider/divider";
import { Kbd } from "@/components/base/kbd/kbd";
import { ProgressTrack } from "@/components/base/progress/progress";
import { RadioCard } from "@/components/base/radio/radio-card";
import { RadioDot, RadioGroup } from "@/components/base/radio/radio";
import { Textarea } from "@/components/base/textarea/textarea";
import { toast } from "@/components/base/toast/toast";
import { Focusable } from "react-aria-components";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import {
  RiArrowGoBackLine, RiArrowLeftLine, RiArrowRightLine, RiCheckboxCircleLine,
  RiCheckLine, RiCloseLine, RiEditLine, RiExternalLinkLine, RiQuestionLine, RiRobot2Line, RiStackLine, RiTestTubeLine,
} from "@remixicon/react";
import { STATUS_LABELS, type Card, type Media, type Status } from "../core/model.ts";
import { useNavigationType, useSearchParams } from "react-router";
import { api, apiUrl, boardPath, cardApi, cardPath, send, useBoard } from "./api.ts";
import { AgentIcon, agentName } from "./Conversation.tsx";
import { Markdown } from "./Markdown.tsx";
import { AttachButton, MediaRow, useAttach } from "./Media.tsx";
import { allSwipeviewPath, draftSaysSomething, emptyDraft, keepDraft, keptDraft, responseBody, latestAgent, latestAgentMedia, latestAgentNote, stepsFor, waitsOnOwner, type ReviewDraft, type ReviewStep } from "./review.ts";
import { sortCards } from "./sorting.ts";
import { PageMessage, reportProblem, RouteButton, RouteLink, SectionLabel, STATUS_ICONS, useGoBack, useShortcuts } from "./ui.tsx";

type Side = "left" | "right";
/** How the card in front came in: the next or previous step, from behind (decided), or forward (switched). */
type Entering = "next" | "back" | "card" | "forward";
type Verdict = "done" | "send-back" | "save" | "move";

const UNDO_MS = 5000;
const FLY_MS = 200;
const UNDO_TOAST = "swipeview-undo";
const MOVE_TARGETS: Status[] = ["backlog", "todo", "in-progress", "archived"];
const SWITCH_MS = 280;
const BACK_SPRING = { type: "spring", stiffness: 520, damping: 40, mass: 0.8 } as const;
/** How far the front card travels before the one behind is fully forward. */
const REVEAL_PX = 320;

/** Where the owner is in one card's review. */
interface Progress { step: number; draft: ReviewDraft; text: string }

interface Pending { card: Card; verdict: Verdict; moveTo: Status | null; draft: ReviewDraft; timer: number }

const fresh = (): Progress => ({ step: 0, draft: emptyDraft(), text: "" });

/**
 * Where a card's review stands as the server keeps it: the answers and step results already given
 * (each is saved as it is given), opened at the first step still to do.
 */
function restored(card: Card): Progress {
  // Started here before and left: where it was, with the text and pictures not sent yet.
  const kept = keptDraft<Progress>("swipeview", card);
  if (kept) return kept;
  const review = card.review;
  if (!review) return fresh();
  const draft = emptyDraft();
  for (const question of review.questions) if (question.answer) draft.answers[question.id] = question.answer;
  for (const check of review.checks) if (check.done || check.problem) draft.checks[check.id] = check.done ? true : check.problem!;
  const steps = stepsFor(card);
  const open = steps.findIndex((entry) => (entry.kind === "question" ? !draft.answers[entry.question.id] : entry.kind === "check" ? draft.checks[entry.check.id] === undefined : true));
  const step = Math.max(0, open);
  return { step, draft, text: steps[step] ? textFor(steps[step]!, draft) : "" };
}
const placeKey = (boardId: string) => `swipeview:${boardId}`;

/**
 * The card the owner was at when they left this deck in this tab, or the nearest one after it that
 * still waits (it may have been decided on its page); the first card otherwise.
 */
function resumeAt(boardId: string, waiting: Card[]): string | null {
  const saved = sessionStorage.getItem(placeKey(boardId));
  const first = waiting[0]?.id ?? null;
  if (!saved) return first;
  const { at, order } = JSON.parse(saved) as { at: string; order: string[] };
  const still = new Set(waiting.map((card) => card.id));
  const from = order.indexOf(at);
  const next = from < 0 ? undefined : order.slice(from).find((id) => still.has(id));
  return next ?? first;
}

const buzz = () => navigator.vibrate?.(8);
/** A refused swipe: a rough double knock, unlike the light tick of an answer. */
const knock = () => navigator.vibrate?.([35, 45, 35]);

export function Swipeview({ boardId, cardId }: { boardId: string; cardId?: string }) {
  const { data, reload } = useBoard(boardId);
  // Over every board (?all=<boards gone through>): when this deck ends, the next board's follows.
  const [search] = useSearchParams();
  // Back from a card's page (a history step back), the deck opens where the owner left it.
  const returned = useNavigationType() === "POP";
  const gone = search.has("all") ? (search.get("all") ?? "").split(",").filter(Boolean).map(decodeURIComponent) : null;
  const leave = useGoBack(cardId ? cardPath(boardId, cardId) : boardPath(boardId));
  // The cards are taken once: the stack does not reshuffle while the owner works through it.
  const [queue, setQueue] = useState<Card[] | null>(null);
  const reduce = useReducedMotion();
  // Where the front card is dragged: shared with the card behind, which comes forward as it goes.
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const [switching, setSwitching] = useState(false);
  // The card behind is the next one; dragging up shows the one before instead.
  const [behind, setBehind] = useState<1 | -1>(1);
  useMotionValueEvent(y, "change", (value) => {
    const next = value < -2 ? -1 : 1;
    if (next !== behind) setBehind(next);
  });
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
    setActiveId(cardId || !returned ? taken[0]?.id ?? null : resumeAt(boardId, taken));
  }, [data, queue, cardId, boardId, returned]);

  const visible = useMemo(() => (queue ?? []).filter((card) => !decided[card.id]), [queue, decided]);
  const card = visible.find((entry) => entry.id === activeId) ?? visible[0] ?? null;
  const position = card ? visible.indexOf(card) : -1;

  // Where the owner is in the deck, so coming back from a card's page opens it there.
  const atId = card?.id ?? null;
  useEffect(() => {
    if (!cardId && queue && atId) sessionStorage.setItem(placeKey(boardId), JSON.stringify({ at: atId, order: queue.map((entry) => entry.id) }));
  }, [atId, queue, boardId, cardId]);
  const steps = useMemo(() => (card ? stepsFor(card) : []), [card]);
  const here = card ? progress[card.id] ?? restored(card) : fresh();
  const step: ReviewStep | null = steps[here.step] ?? null;

  const update = (next: Partial<Progress>) => { if (card) setProgress((value) => ({ ...value, [card.id]: { ...here, ...next } })); };

  const commit = useCallback(async (entry: Pending) => {
    window.clearTimeout(entry.timer);
    try {
      await send(cardApi(boardId, entry.card.id, "/review/respond"), "POST", responseBody(entry.verdict, entry.draft, entry.moveTo));
    } catch (failure) {
      reportProblem(failure, `${entry.card.title}: not sent`);
    }
    reload();
  }, [boardId, reload]);

  // Leaving the page sends what waits, and keeps answers given on cards not decided yet.
  const pendingRef = useRef<Pending | null>(null);
  pendingRef.current = pending;
  // What is answered and not sent yet survives leaving the deck.
  useEffect(() => {
    for (const entry of queue ?? []) {
      const kept = progress[entry.id];
      if (kept && !decided[entry.id]) keepDraft("swipeview", entry, kept);
    }
  }, [progress, decided, queue]);
  const leftRef = useRef({ progress, decided, queue });
  leftRef.current = { progress, decided, queue };
  // A reload or a closed tab ends the page without unmounting it: the decision still in its
  // undo window goes out then, with keepalive so the request outlives the page.
  useEffect(() => {
    const flush = () => {
      const entry = pendingRef.current;
      if (!entry) return;
      window.clearTimeout(entry.timer);
      pendingRef.current = null;
      void fetch(apiUrl(cardApi(boardId, entry.card.id, "/review/respond")), { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" }, body: JSON.stringify(responseBody(entry.verdict, entry.draft, entry.moveTo)) });
    };
    window.addEventListener("pagehide", flush);
    return () => window.removeEventListener("pagehide", flush);
  }, [boardId]);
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
    if (card && step) keep(card, step, draft);
    update({ step: here.step + 1, draft, text: "" });
  }

  /**
   * An answer is kept the moment it is given: a reload, or another device, opens the card where it
   * was left. Back a step still changes it; a skip takes it back.
   */
  function keep(entry: Card, given: ReviewStep, draft: ReviewDraft) {
    const body = given.kind === "question" ? { answers: { [given.question.id]: draft.answers[given.question.id] ?? null } }
      : given.kind === "check" ? { checks: { [given.check.id]: draft.checks[given.check.id] ?? false } }
      : null;
    if (!body) return;
    send(cardApi(boardId, entry.id, "/review/respond"), "POST", { verdict: "save", ...body }).catch((failure: unknown) => reportProblem(failure, `${entry.title}: answer not kept`));
  }

  function back() {
    if (!card || here.step === 0) return;
    setEntering("back");
    const previous = steps[here.step - 1]!;
    update({ step: here.step - 1, text: textFor(previous, here.draft) });
  }

  /** Round the deck: +1 sends the front card down and brings the next forward, -1 sends it up for the one before. */
  function moveBy(delta: number) {
    const next = visible.length > 1 && delta ? visible[(((position + delta) % visible.length) + visible.length) % visible.length] : undefined;
    if (!next || leaving || switching) {
      void animate(y, 0, BACK_SPRING);
      return;
    }
    buzz();
    setSwitching(true);
    const away = (delta > 0 ? 1 : -1) * window.innerHeight;
    void animate(y, away, reduce ? { duration: 0 } : { duration: SWITCH_MS / 1000, ease: [0.32, 0, 0.67, 0] }).then(() => {
      setEntering("forward");
      setActiveId(next.id);
      setSwitching(false);
    });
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
    keepDraft("swipeview", card, null);
    keepDraft("card", card, null);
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
      const value = step.question.kind === "yes-no" ? (side === "right" ? "yes" : "no") : step.question.kind === "text" ? text : text || draft.answers[id];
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

  /** The owner's attachments on a card's answer; a function of the list, as uploads end at their own time. */
  function changeMedia(cardId: string, change: (media: Media[]) => Media[]) {
    setProgress((value) => {
      const current = value[cardId] ?? restored(queue!.find((entry) => entry.id === cardId)!);
      return { ...value, [cardId]: { ...current, draft: { ...current.draft, media: change(current.draft.media) } } };
    });
  }

  /** Picks an option, or clears the pick (null). The card stays: the owner swipes it on. */
  function pickOption(option: string | null) {
    if (step?.kind !== "question") return;
    const id = step.question.id;
    if (option === null) update({ draft: withoutAnswer(here.draft, id) });
    else update({ draft: { ...here.draft, answers: { ...here.draft.answers, [id]: option } }, text: "" });
  }

  useShortcuts((event) => {
    if (event.key === "z" && pending) { undo(); return true; }
    if (event.key === "Escape") { leave(); return true; }
    if (event.key === "Backspace") { back(); return true; }
    if (step?.kind === "question" && step.question.kind === "choice" && /^[1-9]$/u.test(event.key)) {
      const option = step.question.options?.[Number(event.key) - 1];
      if (option) pickOption(here.draft.answers[step.question.id] === option ? null : option);
      return Boolean(option);
    }
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") { answer(event.key === "ArrowLeft" ? "left" : "right"); return true; }
    if (event.key === "ArrowUp") { moveBy(-1); return true; }
    if (event.key === "ArrowDown") { moveBy(1); return true; }
    return false;
  });

  if (!queue) return <PageMessage loading>Loading the review…</PageMessage>;
  const decidedCount = Object.keys(decided).length;
  const around = (offset: number) => visible[(((position + offset) % visible.length) + visible.length) % visible.length]!;
  const backCard = card && visible.length > 1 ? around(behind) : null;

  /** A card's face: its title, where its review stands, what the agent said and the step it is at. */
  const face = (entry: Card, live: boolean, stepAt?: number) => {
    const saved = progress[entry.id] ?? restored(entry);
    // A step further on (the stack under the front card) shows as it will when it comes forward.
    const ahead = stepAt === undefined ? null : stepsFor(entry)[stepAt];
    const at = stepAt === undefined || !ahead ? saved : { ...saved, step: stepAt, text: textFor(ahead, saved.draft) };
    const entrySteps = stepsFor(entry);
    const entryStep = entrySteps[at.step];
    if (!entryStep) return null;
    return (
      <>
        <div className="flex min-w-0 items-start gap-2">
          <RouteLink to={cardPath(boardId, entry.id)} variant="secondary" trailingIcon={RiExternalLinkLine} className="min-w-0 justify-start whitespace-normal text-start text-text-primary">
            {entry.title}
          </RouteLink>
          <span className="ms-auto shrink-0 pt-0.5 text-caption-1-regular text-text-tertiary tabular-nums">{at.step + 1} / {entrySteps.length}</span>
        </div>
        <ProgressTrack size="sm" percentage={(at.step / Math.max(1, entrySteps.length - 1)) * 100} aria-label="Steps of this card" />
        <AgentNote boardId={boardId} card={entry} />
        <StepBody key={`${entry.id}:${at.step}`} refusal={live ? refusal : IDLE} boardId={boardId} card={entry} step={entryStep} progress={at} onText={(text) => update({ text })} onPick={pickOption} onMedia={(change) => changeMedia(entry.id, change)} onSubmit={() => answer((entryStep.kind === "check" || entryStep.kind === "verdict") && at.text.trim() ? "left" : "right")} />
        {entryStep.kind === "verdict" ? (
          <>
            {hasProblem(at) ? <p className="text-caption-1-regular text-text-error-primary">A step has a problem: Done waits until it is fixed.</p> : null}
            <Divider className="mt-2" />
            <div className="flex flex-wrap items-center gap-2 text-body-2-regular text-text-tertiary">
              <Button variant="secondary" size="small" onClick={() => decide("save", at.draft)}>Later</Button>
              <span className="ms-auto">Move to</span>
              <ButtonGroup size="small" aria-label="Move to">
                {MOVE_TARGETS.map((status) => <ButtonGroupItem key={status} size="small" leadingIcon={STATUS_ICONS[status]} aria-label={STATUS_LABELS[status]} title={STATUS_LABELS[status]} onClick={() => fly("right", () => decide("move", at.draft, status))}><span className="max-sm:hidden">{STATUS_LABELS[status]}</span></ButtonGroupItem>)}
              </ButtonGroup>
            </div>
          </>
        ) : null}
      </>
    );
  };

  return (
    // The page clips, not the column: a card thrown sideways flies to the edge of the screen.
    <div className="h-dvh overflow-hidden">
      <main className="mx-auto flex h-full w-full max-w-xl flex-col gap-3 px-3 py-3 sm:px-4 sm:py-4">
        <header className="flex items-center gap-2">
          <Button variant="secondary" size="small" iconOnly leadingIcon={RiArrowLeftLine} aria-label={cardId ? "Back to the card" : "Back to the board"} onClick={leave} />
          <h1 className="min-w-0 truncate text-headline-medium text-text-primary">Swipeview{gone && data ? <span className="text-text-tertiary"> · {data.board.title}</span> : null}</h1>
          {card && (queue.length > 1) ? (
            <span className="ms-auto text-body-2-regular text-text-secondary tabular-nums">
              {position + 1} of {visible.length}{decidedCount ? <span className="text-text-tertiary"> · {decidedCount} decided</span> : null}
            </span>
          ) : null}
        </header>

        {card && step ? (
          <>
            {/* The deck: the card behind peeks out above the one in front, blurred, until the front one goes. */}
            <section className="relative z-10 mt-5 mb-8 min-h-0 flex-1" aria-label="Cards waiting on you">
              {backCard ? <BackCard key={`back:${backCard.id}`} y={y}>{face(backCard, false)}</BackCard> : null}
              <StepSheets x={x} y={y} cardId={card.id} step={here.step} left={steps.length - here.step - 1} render={(stepAt) => face(card, false, stepAt)} />
              <SwipeCard
                key={`${card.id}:${here.step}`}
                x={x}
                y={y}
                refusals={refusal.count}
                entering={entering}
                leaving={leaving}
                canLeft={sides.leftReady}
                canRight={sides.rightReady}
                canVertical={visible.length > 1 && !switching}
                labels={{ left: sides.left ?? "", right: sides.right ?? "" }}
                onSwipe={(direction) => (direction === "left" || direction === "right" ? answer(direction) : moveBy(direction === "down" ? 1 : -1))}
              >
                {face(card, true)}
              </SwipeCard>
            </section>
            <div className="relative z-20 grid shrink-0 grid-cols-[auto_1fr_1fr] gap-2.5">
              <Button variant="secondary" className="h-12 rounded-2xl" iconOnly leadingIcon={RiArrowGoBackLine} aria-label="Back a step" disabled={here.step === 0} onClick={back} />
              <Action side="left" label={sides.left} ready={sides.leftReady} onPress={() => answer("left")} />
              <Action side="right" label={sides.right} ready={sides.rightReady} onPress={() => answer("right")} />
            </div>
            {/* The keys stay out of sight behind a "?" until the pointer rests on it (no keyboard on a phone). */}
            <div className="relative z-20 flex justify-end pointer-coarse:hidden">
              <TooltipTrigger delay={150}>
                {/* BoardUI's LinkButton is a plain <button>: Focusable gives React Aria's tooltip its hover and focus. */}
                <Focusable><LinkButton variant="secondary" size="small" leadingIcon={RiQuestionLine} aria-label="Keyboard shortcuts" /></Focusable>
                <Tooltip placement="top end" size="md">
                  <ul className="grid gap-1.5 text-caption-1-regular text-text-secondary">
                    <li className="flex items-center gap-1.5"><Kbd>←</Kbd><Kbd>→</Kbd> answer the step</li>
                    {visible.length > 1 ? <li className="flex items-center gap-1.5"><Kbd>↓</Kbd><Kbd>↑</Kbd> next or previous card</li> : null}
                    <li className="flex items-center gap-1.5"><Kbd>1</Kbd>–<Kbd>9</Kbd> pick an option</li>
                    <li className="flex items-center gap-1.5"><Kbd>⌫</Kbd> back a step</li>
                    <li className="flex items-center gap-1.5"><Kbd>Z</Kbd> undo a decision</li>
                    <li className="flex items-center gap-1.5"><Kbd>Esc</Kbd> leave</li>
                  </ul>
                </Tooltip>
              </TooltipTrigger>
            </div>
          </>
        ) : (
          <Finished reviewed={decidedCount} total={queue.length} leave={leave} cardId={cardId} next={gone ? <NextBoard boardId={boardId} gone={gone} /> : null} />
        )}
      </main>
    </div>
  );
}

/** What the agent said when it asked: the context for every step of the card, short until opened. */
function AgentNote({ boardId, card }: { boardId: string; card: Card }) {
  const [open, setOpen] = useState(false);
  const note = latestAgentNote(card);
  const media = latestAgentMedia(card);
  const agent = latestAgent(card);
  if (!note && !media.length) return null;
  const long = Boolean(note && (note.length > 160 || note.includes("\n")));
  return (
    // A press anywhere on the note opens or closes it, except on its links and pictures, and not
    // when the owner was selecting text. The More / Less button stays for the keyboard.
    <section
      className={cx("grid gap-2 rounded-2xl bg-background-primary-default p-3", long && "cursor-pointer")}
      onClick={(event) => {
        if (!long || (event.target as Element).closest("a, button") || window.getSelection()?.toString()) return;
        setOpen((value) => !value);
      }}
    >
      <span className="flex items-center gap-1.5 text-caption-1-medium text-text-secondary"><AgentIcon agent={agent ?? ""} size={13} />{agent ? `${agentName(agent)} says` : "The agent says"}</span>
      {note ? <Markdown className={cx("text-body-2-regular", long && !open && "max-h-11 overflow-hidden [mask-image:linear-gradient(to_bottom,black_55%,transparent)]")}>{note}</Markdown> : null}
      {long ? <LinkButton variant="secondary" size="xs" className="justify-self-start" onClick={() => setOpen((value) => !value)}>{open ? "Less" : "More"}</LinkButton> : null}
      <MediaRow boardId={boardId} media={media} compact />
    </section>
  );
}

function Action({ side, label, ready, onPress }: { side: Side; label: string | null; ready: boolean; onPress: () => void }) {
  const Icon = side === "left" ? RiArrowLeftLine : RiArrowRightLine;
  return (
    <Button
      variant={side === "right" ? "primary" : "secondary"}
      leadingIcon={side === "left" ? Icon : undefined}
      trailingIcon={side === "right" ? Icon : undefined}
      // Not disabled: a press that cannot answer yet says what is missing, like a refused swipe.
      className={cx("h-12 w-full justify-center rounded-2xl", !label && "invisible", !ready && "opacity-50")}
      aria-disabled={!ready}
      onClick={onPress}
    >
      {label ?? ""}
    </Button>
  );
}

/** Going over every board: the next one with cards waiting on the owner, once this deck is through. */
function NextBoard({ boardId, gone }: { boardId: string; gone: string[] }) {
  const [boards, setBoards] = useState<Array<{ id: string; title: string; waiting: number }> | null>(null);
  useEffect(() => { api<{ boards: Array<{ id: string; title: string; waiting: number }> }>("/boards").then((data) => setBoards(data.boards), (failure: unknown) => reportProblem(failure, "Could not read the boards")); }, []);
  const done = [...gone, boardId];
  const next = boards?.find((board) => board.waiting > 0 && !done.includes(board.id));
  if (!next) return boards ? <p className="text-body-regular text-text-secondary">Nothing else waits on you on the other boards.</p> : null;
  return <RouteButton leadingIcon={RiStackLine} to={allSwipeviewPath(next.id, done)}>{`Next: ${next.title} · ${next.waiting}`}</RouteButton>;
}

function Finished({ reviewed, total, leave, cardId, next }: { reviewed: number; total: number; leave: () => void; cardId: string | undefined; next: React.ReactNode }) {
  return (
    <div className="grid flex-1 place-content-center justify-items-center gap-3 text-center">
      <motion.span className="text-state-success-text" initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1, opacity: 1 }} transition={{ duration: 0.25, ease: "easeOut" }}>
        <RiCheckboxCircleLine size={48} aria-hidden="true" />
      </motion.span>
      <h2 className="text-title-3-semibold text-text-primary">{total ? "All reviewed" : "Nothing waits on you"}</h2>
      {total ? <p className="text-body-regular text-text-secondary">{reviewed} of {total} decided</p> : null}
      {next}
      <Button variant={next ? "secondary" : "primary"} onClick={leave}>{cardId ? "Back to the card" : "Back to the board"}</Button>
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
  // A choice answered in the owner's own words comes back into the field.
  if (step.kind === "question" && step.question.kind === "choice") { const value = draft.answers[step.question.id] ?? ""; return step.question.options?.includes(value) ? "" : value; }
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
    : step.kind === "question" && step.question.kind === "choice" ? Boolean(text || progress.draft.answers[step.question.id])
    // Done waits while a step has a problem: the card goes back to the agent first.
    : step.kind === "verdict" ? !hasProblem(progress) : Boolean(sides.right);
  // A problem is sent with what is wrong, never empty.
  const leftReady = step.kind === "check" ? Boolean(text) : Boolean(sides.left);
  return { ...sides, leftReady, rightReady };
}

function labelsOf(step: ReviewStep, progress: Progress): { left: string | null; right: string | null } {
  const text = progress.text.trim();
  if (step.kind === "question") {
    if (step.question.kind === "yes-no") return { left: "No", right: "Yes" };
    if (step.question.kind === "text") return { left: text ? null : "Skip", right: "Send" };
    return { left: "Skip", right: "Next" };
  }
  if (step.kind === "check") return { left: text ? "Send problem" : "Problem", right: "Works" };
  return { left: draftSaysSomething({ ...progress.draft, comment: text || progress.draft.comment }) ? "Send back" : null, right: "Done" };
}

/** A step marked as a problem, saved before or now (restored() puts saved results in the draft). */
function hasProblem(progress: Progress): boolean {
  return Object.values(progress.draft.checks).some((value) => typeof value === "string");
}

/** What a step still needs before this side can answer it. */
function needsOf(step: ReviewStep, side: Side): string | null {
  if (step.kind === "question" && side === "right") return step.question.kind === "text" ? "Type an answer first, or skip it" : "Pick an option or write your own, or skip it";
  if (step.kind === "check" && side === "left") return "To report a problem, write what is wrong";
  if (step.kind === "verdict" && side === "left") return "To send it back, write what to change";
  if (step.kind === "verdict" && side === "right") return "A step has a problem: send it back to the agent to fix it";
  return null;
}

function toastText(pending: Pending) {
  if (pending.verdict === "done") return "Marked done";
  if (pending.verdict === "send-back") return "Sent back to the agent";
  if (pending.verdict === "move" && pending.moveTo) return `Moved to ${STATUS_LABELS[pending.moveTo]}`;
  return "Saved for later";
}

function StepBody({ boardId, card, step, progress, refusal, onText, onPick, onMedia, onSubmit }: {
  boardId: string;
  refusal: { count: number; text: string | null };
  card: Card;
  step: ReviewStep;
  progress: Progress;
  onText: (text: string) => void;
  onPick: (option: string | null) => void;
  onMedia: (change: (media: Media[]) => Media[]) => void;
  onSubmit: () => void;
}) {
  const prompt = "text-title-3-semibold text-pretty text-text-primary";
  // Pictures for the agent: by the Attach button, or pasted or dropped onto a field.
  const attach = useAttach(boardId, (media) => onMedia((list) => [...list, ...media]));
  const files = (
    <div className="grid justify-items-start gap-2">
      <MediaRow boardId={boardId} media={progress.draft.media} compact onRemove={(item) => onMedia((list) => list.filter((entry) => entry.id !== item.id))} />
      <AttachButton busy={attach.busy} onFiles={(files) => void attach.attach(files)} />
    </div>
  );
  // A choice's own answer hides behind an option of its own until picked.
  const [ownOpen, setOwnOpen] = useState(() => Boolean(progress.text));
  const ownShown = useRef(ownOpen);
  // After a refused swipe, the part still to fill shakes, with what it needs under it.
  const reduce = useReducedMotion();
  const [flash, setFlash] = useState<string | null>(null);
  const seen = useRef(refusal.count);
  const target = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (refusal.count === seen.current) return;
    seen.current = refusal.count;
    setFlash(refusal.text);
    const element = target.current;
    if (element) {
      element.scrollIntoView({ block: "nearest", behavior: "smooth" });
      if (!reduce) void animate(element, { x: [0, -10, 8, -6, 3, 0] }, { duration: 0.42, ease: "easeOut" });
    }
  }, [refusal, reduce]);
  // The hint stays until the owner does something about it: picks, types, or clears.
  const answer = step.kind === "question" ? progress.draft.answers[step.question.id] : undefined;
  useEffect(() => setFlash(null), [answer, progress.text]);
  const needed = (child: ReactNode) => (
    <div ref={target} className="grid scroll-mb-4 gap-2">
      {child}
      {flash ? <p role="status" className="text-body-2-regular text-text-secondary">{flash}</p> : null}
    </div>
  );
  const field = (label: string, placeholder: string, autoFocus = false, fieldClassName?: string) => (
    <Textarea
      aria-label={label}
      fieldClassName={fieldClassName}
      autoFocus={autoFocus}
      rows={2}
      autoResize
      maxRows={6}
      value={progress.text}
      placeholder={placeholder}
      onChange={onText}
      onPaste={attach.onPaste}
      onKeyDown={(event) => {
        if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); onSubmit(); }
        if (event.key === "Escape") (event.target as HTMLTextAreaElement).blur();
      }}
    />
  );
  if (step.kind === "question") {
    const question = step.question;
    const picked = progress.draft.answers[question.id] ?? null;
    const chosen = ownOpen || progress.text ? OWN : picked;
    // A second press on the chosen option clears it. React Aria runs onPress before it selects,
    // and selecting the value already chosen changes nothing, so the clear stands.
    const unpick = (value: string) => () => { if (value === chosen) onPick(null); };
    const closeOwn = () => { setOwnOpen(false); onText(""); };
    if (chosen === OWN && !ownShown.current) queueMicrotask(() => target.current?.scrollIntoView({ block: "nearest", behavior: "smooth" }));
    ownShown.current = chosen === OWN;
    const pick = (value: string) => {
      if (value === OWN) { setOwnOpen(true); onPick(null); } else { setOwnOpen(false); onPick(value); }
    };
    const agent = latestAgent(card);
    return (
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3" onDragOver={attach.onDragOver} onDrop={attach.onDrop}>
        <Kicker icon={RiQuestionLine}>{agent ? `${agentName(agent)} asks` : "The agent asks"}</Kicker>
        <h2 className={prompt}>{question.prompt}</h2>
        <MediaRow boardId={boardId} media={question.media ?? []} labels />
        {question.kind === "choice" ? needed(<>
          <RadioGroup aria-label={question.prompt} value={chosen} onChange={pick}>
            {question.options?.map((option, index) => (
              <RadioCard key={option} value={option} onPress={unpick(option)} title={<span className="flex items-start gap-3 whitespace-normal"><Kbd className="mt-0.5 min-w-5 pointer-coarse:hidden">{index + 1}</Kbd><span className="min-w-0 break-words">{option}</span></span>} />
            ))}
            {chosen === OWN ? null : <RadioCard value={OWN} title={<span className="inline-flex items-center gap-3 text-text-secondary"><RiEditLine aria-hidden className="size-5 text-foreground-icon-tertiary" />Write your own answer</span>} />}
          </RadioGroup>
          {/* Picked, the own-answer option opens up in place with its field inside; its top row
              clears it, like a second press on any option. */}
          {chosen === OWN ? (
            <motion.div
              initial={reduce ? false : { opacity: 0.6, scale: 0.98 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.18, ease: "easeOut" }}
              className="grid grid-cols-[minmax(0,1fr)] gap-1 rounded-2lg border border-border-button-default bg-background-primary-default py-2 pe-5 ps-4"
            >
              <button type="button" aria-label="Clear your own answer" onClick={closeOwn} className="-me-5 -ms-4 flex items-center justify-between gap-3 rounded-xl py-1 pe-5 ps-4 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">
                <span className="inline-flex items-center gap-3 text-body-medium text-text-primary"><RiEditLine aria-hidden className="size-5 text-foreground-icon-tertiary" />Your own answer</span>
                <RadioDot size="md" selected />
              </button>
              {field(`Your own answer: ${question.prompt}`, "Type it, then swipe right", true, "-mx-1 bg-transparent p-0 ring-0")}
            </motion.div>
          ) : null}
          {chosen === OWN ? files : null}
        </>) : null}
        {question.kind === "text" ? <>{needed(field(question.prompt, "Your answer, then swipe right"))}{files}</> : null}
      </div>
    );
  }
  if (step.kind === "check") {
    return (
      <div className="grid grid-cols-[minmax(0,1fr)] gap-3" onDragOver={attach.onDragOver} onDrop={attach.onDrop}>
        <Kicker icon={RiTestTubeLine}>Try this</Kicker>
        <h2 className={prompt}>{step.check.text}</h2>
        <MediaRow boardId={boardId} media={step.check.media ?? []} />
        {needed(field(`What is wrong: ${step.check.text}`, "If it does not work: what is wrong"))}
        {files}
      </div>
    );
  }
  const review = card.review;
  const answered = review?.questions.filter((question) => progress.draft.answers[question.id] ?? question.answer) ?? [];
  const checks = review?.checks.filter((check) => progress.draft.checks[check.id] !== undefined || check.done || check.problem) ?? [];
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3" onDragOver={attach.onDragOver} onDrop={attach.onDrop}>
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
      {files}
    </div>
  );
}

function Kicker({ icon: Icon, children }: { icon: typeof RiRobot2Line; children: ReactNode }) {
  return <SectionLabel className="flex items-center gap-1.5"><Icon size={14} aria-hidden="true" />{children}</SectionLabel>;
}

/** How far the card drifts across a gesture: about a third of the finger's travel, never past 48px. */
const soft = (distance: number) => 48 * Math.tanh((distance * 0.35) / 48);

/** The radio value of a choice's own-answer option. */
const OWN = "\u0000own";

/** Nothing refused: the card behind never shows a refusal. */
const IDLE = { count: 0, text: null };

/**
 * The card behind the front one: a still copy of its face, smaller, raised so its top peeks out,
 * blurred, as if further away; solid, so nothing shows through. As the front card is dragged off it comes forward.
 */
function BackCard({ y, children }: { y: MotionValue<number>; children: ReactNode }) {
  const near = useTransform(y, (value) => Math.min(1, Math.abs(value) / REVEAL_PX));
  const scale = useTransform(near, [0, 1], [0.92, 1]);
  const lift = useTransform(near, [0, 1], [-22, 0]);
  const filter = useTransform(near, (value) => `blur(${((1 - value) * 2).toFixed(2)}px)`);
  return (
    <motion.div aria-hidden="true" inert className="pointer-events-none absolute inset-0" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.25 }}>
      <motion.div className="flex h-full origin-top flex-col overflow-hidden rounded-3xl border border-border-button-default bg-background-secondary-default will-change-[transform,filter]" style={{ scale, y: lift, filter }}>
        <div className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-hidden p-4 sm:p-6">{children}</div>
      </motion.div>
    </motion.div>
  );
}

/**
 * The steps still to come on this card, the real ones, as a stack under the front card: up to three
 * edges peek out below it, each smaller, a little blurred and darker with depth. As the front card is
 * pulled sideways the whole stack moves up a place with it, so the next step is already in front,
 * sharp, by the time the card is gone. Pulled up or down, the stack follows the front card.
 */
function StepSheets({ x, y, cardId, step, left, render }: { x: MotionValue<number>; y: MotionValue<number>; cardId: string; step: number; left: number; render: (step: number) => ReactNode }) {
  // How far the front card is on its way out, 0 to 1.
  const out = useTransform(x, (value) => Math.min(1, Math.abs(value) / SHEET_PULL));
  // One more than shows, so the deepest edge is there to take its place as the stack moves up.
  const shown = Math.min(4, Math.max(0, left));
  return (
    <motion.div aria-hidden="true" inert className="pointer-events-none absolute inset-0 isolate" style={{ y }}>
      {Array.from({ length: shown }, (_, index) => (
        <Sheet key={`${cardId}:${step + index + 1}`} depth={index + 1} out={out}>{render(step + index + 1)}</Sheet>
      ))}
    </motion.div>
  );
}

function Sheet({ depth, out, children }: { depth: number; out: MotionValue<number>; children: ReactNode }) {
  const reduce = useReducedMotion();
  const place = useTransform(out, (value) => depth - value);
  const y = useTransform(place, (value) => value * SHEET_Y);
  const scale = useTransform(place, (value) => 1 - value * SHEET_SCALE);
  const filter = useTransform(place, (value) => (reduce ? "none" : `blur(${(value * SHEET_BLUR).toFixed(2)}px) brightness(${(1 - value * SHEET_DIM).toFixed(3)})`));
  // The fourth edge only fades in as it moves up to third.
  const opacity = useTransform(place, (value) => Math.max(0, Math.min(1, 4 - value)));
  return (
    <motion.div
      // Its own layer, drawn once: moving, scaling, blurring and darkening it then costs the GPU, not a repaint per frame.
      className="absolute inset-0 flex origin-bottom flex-col overflow-hidden rounded-3xl border border-border-button-hover bg-background-secondary-default shadow-md will-change-[transform,filter,opacity]"
      style={{ zIndex: -depth, y, scale, filter, opacity }}
    >
      {/* The real step, laid out as the front card lays it out, so coming forward changes nothing. */}
      <div className="my-2 grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-hidden px-4 py-2 sm:ps-6 sm:pe-5 sm:py-4 me-1">{children}</div>
    </motion.div>
  );
}

/** A pull that cannot answer: how far the finger may go before it is refused, and how much of it the card follows (130 × 0.4 ≈ 52px). */
const REFUSE_PX = 130;
const REFUSE_GIVE = 0.4;

/** How far each step under the front card sits lower, and how much smaller. */
const SHEET_Y = 11;
const SHEET_SCALE = 0.05;
/** Blur and darkening per place in the stack, and the pull at which the stack has moved up a place. */
const SHEET_BLUR = 1.2;
const SHEET_DIM = 0.12;
const SHEET_PULL = 420;

/**
 * The card in front. Thrown left or right it answers the step; pulled down or up it goes and the
 * card behind comes forward. The gesture is read from pointer events by hand (one path for mouse,
 * pen and touch): it locks to the direction it starts in, and a vertical pull over content that
 * can still scroll scrolls it, with a glide, before it moves the card.
 */
function SwipeCard({ x, y, entering, leaving, refusals, canLeft, canRight, canVertical, labels, onSwipe, children }: {
  x: MotionValue<number>;
  y: MotionValue<number>;
  entering: Entering;
  refusals: number;
  leaving: Side | null;
  canLeft: boolean;
  canRight: boolean;
  canVertical: boolean;
  labels: { left: string; right: string };
  onSwipe: (direction: Side | "up" | "down") => void;
  children: ReactNode;
}) {
  const reduce = useReducedMotion();
  // Drift: the card also follows the finger across the gesture's direction, softly and only a
  // little, so it feels held. Kept apart from x and y: those decide the answer and the card behind.
  const driftX = useMotionValue(0);
  const driftY = useMotionValue(0);
  const shownX = useTransform(() => x.get() + driftX.get());
  const shownY = useTransform(() => y.get() + driftY.get());
  const rotate = useTransform(shownX, [-300, 0, 300], [-10, 0, 10]);
  // Which way the card leans: React state only when it changes side; how strongly is a motion
  // value, so a drag re-renders nothing frame by frame.
  const [leanSide, setLeanSide] = useState<Side | null>(null);
  const leanStrength = useTransform(x, (value) => Math.min(1, Math.abs(value) / 120));
  const article = useRef<HTMLElement>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const fade = useScrollFade();
  const latest = useRef({ canLeft, canRight, canVertical, onSwipe });
  latest.current = { canLeft, canRight, canVertical, onSwipe };

  // A refused answer: the card springs back; what still needs an answer shakes (StepBody).
  const refused = useRef(refusals);
  useEffect(() => {
    if (refusals === refused.current) return;
    refused.current = refusals;
    void animate(x, 0, reduce ? { duration: 0 } : BACK_SPRING);
  }, [refusals, reduce, x]);

  useMotionValueEvent(x, "change", (value) => {
    const next = value > 24 ? "right" : value < -24 ? "left" : null;
    setLeanSide((current) => (current === next ? current : next));
  });

  useEffect(() => {
    if (!leaving) return;
    const spec = reduce ? { duration: 0 } : { duration: FLY_MS / 1000, ease: [0.32, 0, 0.67, 0] as const };
    void animate(x, (leaving === "right" ? 1 : -1) * (window.innerWidth + 80), spec);
  }, [leaving, reduce, x]);

  useEffect(() => {
    const element = article.current!;
    const content = scroller.current!;
    let start: { x: number; y: number; id: number } | null = null;
    let axis: "x" | "y" | null = null;
    let scrolling = false;
    let scrollFrom = 0;
    let samples: { t: number; x: number; y: number }[] = [];
    let swallowClick = false;
    let quieting = false;
    let glide = 0;
    // A sideways pull that cannot answer is refused while the finger is still down: the card gives
    // a little and springs back by itself; the rest of that gesture does nothing.
    let spent = false;
    const canScroll = (dy: number) => (dy < 0 ? content.scrollTop + content.clientHeight < content.scrollHeight - 1 : content.scrollTop > 0);

    function down(event: PointerEvent) {
      if (event.button !== 0 || start) return;
      // Typing and selecting text in a field is left alone.
      if ((event.target as Element).closest("textarea, input, [contenteditable]")) return;
      cancelAnimationFrame(glide);
      start = { x: event.clientX, y: event.clientY, id: event.pointerId };
      axis = null;
      scrolling = false;
      spent = false;
      swallowClick = false;
      samples = [{ t: event.timeStamp, x: event.clientX, y: event.clientY }];
      window.addEventListener("pointermove", move, { passive: false });
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", up);
    }

    function move(event: PointerEvent) {
      if (!start || event.pointerId !== start.id) return;
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      samples.push({ t: event.timeStamp, x: event.clientX, y: event.clientY });
      if (samples.length > 5) samples.shift();
      if (!axis) {
        if (Math.hypot(dx, dy) < 8) return;
        axis = Math.abs(dx) > Math.abs(dy) ? "x" : "y";
        // A drag, not a press: the button or option under the finger must not fire.
        swallowClick = true;
        quieting = true;
        document.dispatchEvent(new PointerEvent("pointercancel", { pointerId: event.pointerId, pointerType: event.pointerType }));
        quieting = false;
        try { element.setPointerCapture(event.pointerId); } catch { /* the pointer is already gone */ }
        if (axis === "y" && canScroll(dy)) {
          scrolling = true;
          scrollFrom = content.scrollTop + dy;
        }
      }
      event.preventDefault();
      if (spent) return;
      const { canLeft: left, canRight: right, canVertical: vertical } = latest.current;
      if (axis === "x") {
        const ready = dx > 0 ? right : left;
        if (!ready && Math.abs(dx) > REFUSE_PX) {
          spent = true;
          void animate(driftY, 0, BACK_SPRING);
          latest.current.onSwipe(dx > 0 ? "right" : "left");
          return;
        }
        x.set(dx * (ready ? 1 : REFUSE_GIVE));
        driftY.set(soft(dy));
      } else if (scrolling) content.scrollTop = scrollFrom - dy;
      else {
        y.set(dy * (vertical ? 1 : 0.15));
        driftX.set(soft(dx));
      }
    }

    function up(event: PointerEvent) {
      // The cancel sent to quiet the press under the finger is not the end of this gesture.
      if (!start || event.pointerId !== start.id || quieting) return;
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      const dx = event.clientX - start.x;
      const dy = event.clientY - start.y;
      const first = samples[0]!;
      const last = samples[samples.length - 1]!;
      const elapsed = Math.max(1, last.t - first.t);
      const vx = (last.x - first.x) / elapsed;
      const vy = (last.y - first.y) / elapsed;
      const was = axis;
      const cancelled = event.type === "pointercancel";
      start = null;
      axis = null;
      if (spent) return;
      // The drift settles back unless the card is thrown, when it flies off at that slight angle.
      const thrown = !cancelled && (was === "x" ? Math.abs(dx) > 110 || Math.abs(vx) > 0.6 : was === "y" && !scrolling && latest.current.canVertical && (Math.abs(dy) > 90 || Math.abs(vy) > 0.5));
      if (!thrown) {
        void animate(driftX, 0, BACK_SPRING);
        void animate(driftY, 0, BACK_SPRING);
      }
      const { canLeft: left, canRight: right, canVertical: vertical, onSwipe: swipe } = latest.current;
      if (was === "x") {
        const side: Side = dx > 0 ? "right" : "left";
        const ready = side === "right" ? right : left;
        if (!cancelled && ready && (Math.abs(dx) > 110 || Math.abs(vx) > 0.6)) {
          swipe(side);
          return;
        }
        void animate(x, 0, BACK_SPRING);
      } else if (was === "y") {
        if (scrolling) {
          let speed = -vy * 16;
          const step = () => {
            if (Math.abs(speed) < 0.4) return;
            content.scrollTop += speed;
            speed *= 0.95;
            glide = requestAnimationFrame(step);
          };
          glide = requestAnimationFrame(step);
        } else if (!cancelled && vertical && (Math.abs(dy) > 90 || Math.abs(vy) > 0.5)) {
          swipe(dy > 0 ? "down" : "up");
        } else {
          void animate(y, 0, BACK_SPRING);
        }
      }
    }

    function click(event: MouseEvent) {
      if (!swallowClick) return;
      swallowClick = false;
      event.stopPropagation();
      event.preventDefault();
    }

    element.addEventListener("pointerdown", down);
    element.addEventListener("click", click, true);
    return () => {
      cancelAnimationFrame(glide);
      element.removeEventListener("pointerdown", down);
      element.removeEventListener("click", click, true);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
    };
  }, [x, y, driftX, driftY]);

  // The way in. x and y are shared with the card behind, so they are set here by hand, never
  // through Motion's initial/animate, which would fight the drag and the throw for them.
  useLayoutEffect(() => {
    x.stop();
    y.stop();
    const spec = { duration: 0.25, ease: [0.2, 0, 0, 1] as const };
    x.set(!reduce && entering === "back" ? -60 : 0);
    y.set(0);
    // The next step needs no way in: the stack brought it to the front as the last one went.
    if (x.get()) void animate(x, 0, spec);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps -- once, as the card comes in
  const from = entering === "forward" ? false
    : entering === "back" ? { opacity: 0 }
    : entering === "card" ? { scale: 0.94, opacity: 0.5 }
    : false;
  const side = leaving ?? leanSide;
  const strength = leaving ? 1 : leanStrength;
  return (
    <motion.article
      ref={article}
      // touch-none on everything inside, not only the card: a browser reads touch-action only up to
      // the nearest scroller, so the card's own scroll region (or a wide code block) would pan by
      // itself on a phone and cancel the gesture; the gesture scrolls the card's region by hand. Fields keep
      // their own touch, as the gesture leaves them alone.
      className="absolute inset-0 flex origin-bottom cursor-grab touch-none flex-col will-change-transform rounded-3xl border border-border-button-default bg-background-secondary-default shadow-lg select-none active:cursor-grabbing [&_*]:touch-none [&_textarea]:touch-auto [&_textarea]:select-text"
      style={{ x: shownX, y: shownY, rotate }}
      initial={reduce ? false : from}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ duration: 0.25, ease: [0.2, 0, 0, 1] }}
    >
      {side && labels[side] ? (
        <motion.span
          aria-hidden="true"
          className={cx("pointer-events-none absolute top-5 z-3 rounded-lg border-2 px-3 py-1 text-headline-semibold", side === "right" ? "end-5 rotate-6 text-state-success-text" : "start-5 -rotate-6 text-text-error-primary")}
          style={{ opacity: strength }}
        >
          {labels[side]}
        </motion.span>
      ) : null}
      {/* Long content scrolls inside the card: a thin bar kept clear of the rounded corners, and
          the top edge softens once scrolled (BoardUI's ScrollFade). */}
      <div className="relative my-2 flex min-h-0 flex-1 flex-col overflow-hidden rounded-[inherit]">
        <ScrollFade progress={fade.progress} surfaceClassName="from-background-secondary-default" />
        <div ref={scroller} onScroll={fade.onScroll} className="bc-scrollbar me-1 grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-4 overflow-y-auto overscroll-contain px-4 py-2 sm:ps-6 sm:pe-5 sm:py-4">
          {children}
        </div>
      </div>
    </motion.article>
  );
}
