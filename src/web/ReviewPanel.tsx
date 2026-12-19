import { useEffect, useState, type ReactNode } from "react";
import { Select, SelectItem } from "@/components/base/select/select";
import { Button, buttonStyles } from "@/components/base/buttons/button";
import { Dropdown, DropdownDivider, DropdownGroup, DropdownItem, DropdownPopover, DropdownTrigger } from "@/components/base/dropdown/dropdown";
import { LinkButton } from "@/components/base/buttons/link-button";
import { ButtonGroup, ButtonGroupItem } from "@/components/base/buttons/button-group";
import { Radio, RadioGroup } from "@/components/base/radio/radio";
import { Chip } from "@/components/base/badges/chip";
import { Textarea } from "@/components/base/textarea/textarea";
import { cx } from "@/utils/cx";
import { RiArrowDownSLine, RiCheckLine, RiCloseLine, RiReplyLine, RiRobot2Line, RiStackLine, RiUserLine } from "@remixicon/react";
import { AgentIcon, agentName } from "./Conversation.tsx";
import { OFFLINE } from "./Runs.tsx";
import { useCardRuns, type CardRuns } from "./api.ts";
import type { SessionAgent } from "../core/conversation.ts";
import { Markdown } from "./Markdown.tsx";
import { AttachButton, MediaRow, useAttach } from "./Media.tsx";
import { Panel, RouteButton, SectionLabel } from "./ui.tsx";
import type { Card, ReviewTurn } from "../core/model.ts";
import { SWIPEVIEW, draftSaysSomething, emptyDraft, failingChecks, waitsOnOwner, type FixIn, type ReviewDraft } from "./review.ts";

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

export function ReviewPanel({ boardId, card, deckPath, conversations, onRespond }: {
  boardId: string;
  card: Card;
  deckPath: string;
  /** The card's conversations: where a card sent back can be fixed. */
  conversations: CardRuns | null;
  onRespond: (verdict: "done" | "send-back" | "answer" | "save", draft: ReviewDraft, to?: FixIn) => Promise<void>;
}) {
  const review = card.review;
  const [draft, setDraft] = useState<ReviewDraft>(emptyDraft);
  const [showEarlier, setShowEarlier] = useState(false);
  const [busy, setBusy] = useState(false);
  // Every hook runs before the panel may render nothing: a card can gain or lose its review while open.
  const attach = useAttach(boardId, (media) => setDraft((value) => ({ ...value, media: [...value.media, ...media] })));
  if (!review || (!review.thread.length && !review.questions.length && !review.checks.length)) return null;

  const mine = waitsOnOwner(card);
  const recent = recentTurns(review.thread);
  const earlier = review.thread.length - recent.length;
  const turns = showEarlier ? review.thread : recent;
  const say = draftSaysSomething(draft);

  const failing = failingChecks(card, draft);
  async function send(verdict: "done" | "send-back" | "answer" | "save", to?: FixIn) {
    setBusy(true);
    try {
      await onRespond(verdict, draft, to);
      setDraft(emptyDraft());
    } finally {
      setBusy(false);
    }
  }

  return (
    <Panel
      className={mine ? "border-status-yellow-text/40" : undefined}
      title={<>Review {mine ? <Chip variant="caption" color="yellow">Your turn</Chip> : review.waitingOn === "agent" ? <Chip variant="caption" color="neutral">Waiting on the agent</Chip> : null}</>}
      action={mine ? <RouteButton variant="secondary" size="small" leadingIcon={RiStackLine} to={deckPath}>{SWIPEVIEW}</RouteButton> : null}
    >
      {turns.length ? (
        <ol className="mb-4 grid gap-2.5">
          {earlier > 0 ? <li><LinkButton variant="secondary" size="small" className="px-2" onClick={() => setShowEarlier((value) => !value)}>{showEarlier ? "Hide earlier turns" : `${earlier} earlier ${earlier === 1 ? "turn" : "turns"}`}</LinkButton></li> : null}
          {turns.map((turn, index) => (
            <li key={`${turn.at}-${index}`} className={cx("rounded-2lg px-3 py-2.5", turn.by === "owner" ? "bg-accent-500/10" : "bg-background-primary-default")}>
              <span className="flex items-center gap-1.5 text-caption-1-regular text-text-secondary">
                {turn.by === "agent" ? <RiRobot2Line size={13} aria-hidden="true" /> : <RiUserLine size={13} aria-hidden="true" />}
                {turn.by === "agent" ? "Agent" : "You"}
                {TURN_LABELS[turn.kind] ? <span className="text-caption-1-medium text-text-primary">{TURN_LABELS[turn.kind]}</span> : null}
                <time className="ms-auto text-text-tertiary">{time(turn.at)}</time>
              </span>
              {turn.text ? <Markdown className="mt-1.5">{turn.text}</Markdown> : null}
              {turn.media?.length ? <MediaRow boardId={boardId} media={turn.media} className="mt-2.5" /> : null}
            </li>
          ))}
        </ol>
      ) : null}

      {review.questions.length ? (
        <div className="mt-4 grid gap-3">
          <SectionLabel>Questions</SectionLabel>
          {review.questions.map((question) => {
            const value = draft.answers[question.id] ?? question.answer ?? "";
            const set = (answer: string) => setDraft({ ...draft, answers: { ...draft.answers, [question.id]: answer } });
            const options = question.kind === "yes-no" ? ["yes", "no"] : question.options ?? [];
            return (
              <fieldset key={question.id} className="grid gap-2" disabled={!mine}>
                <legend className="mb-2 text-body-medium text-text-primary">{question.prompt}</legend>
                {question.media?.length ? <MediaRow boardId={boardId} media={question.media} labels className="mb-1" /> : null}
                {question.kind === "text"
                  ? <Textarea aria-label={question.prompt} rows={2} autoResize isDisabled={!mine} value={value} placeholder="Your answer" onChange={set} onPaste={attach.onPaste} />
                  : (
                    <>
                      <ChoiceAnswer prompt={question.prompt} options={options} own={question.kind === "choice"} value={value} disabled={!mine} onChange={set} onPaste={attach.onPaste} />
                    </>
                  )}
              </fieldset>
            );
          })}
        </div>
      ) : null}

      {review.checks.length ? (
        <div className="mt-4 grid gap-3">
          <SectionLabel>Steps to check</SectionLabel>
          <ul className="grid gap-2">
            {review.checks.map((check) => {
              const saved = check.done ? true : check.problem ?? null;
              const value = draft.checks[check.id];
              const result = value === undefined ? saved : value === false ? null : value;
              const works = result === true;
              const problem = typeof result === "string" ? result : null;
              // Pressing the chosen result again takes it back, also one saved before.
              const set = (next: true | string | null) => setDraft({ ...draft, checks: toggle(draft.checks, check.id, next === null && saved !== null ? false : next) });
              return (
                <li key={check.id} className="grid grid-cols-[1fr_auto] items-center gap-2">
                  <span className={cx("text-body-regular", works ? "text-text-secondary line-through decoration-state-success-base" : "text-text-primary")}>{check.text}</span>
                  {mine ? (
                    <ButtonGroup size="small" aria-label={`Result: ${check.text}`}>
                      <ButtonGroupItem size="small" selected={works} leadingIcon={RiCheckLine} onClick={() => set(works ? null : true)}>Works</ButtonGroupItem>
                      <ButtonGroupItem size="small" selected={problem !== null} leadingIcon={RiCloseLine} onClick={() => set(problem !== null ? null : "")}>Problem</ButtonGroupItem>
                    </ButtonGroup>
                  ) : null}
                  {check.media?.length ? <MediaRow boardId={boardId} media={check.media} className="col-span-full" /> : null}
                  {problem !== null ? (
                    mine
                      ? <Textarea className="col-span-full" aria-label={`What is wrong: ${check.text}`} rows={2} autoResize autoFocus={problem === ""} value={problem} placeholder="What is wrong?" onChange={(text) => setDraft({ ...draft, checks: { ...draft.checks, [check.id]: text } })} onPaste={attach.onPaste} />
                      : <p className="col-span-full text-body-regular text-text-error-primary">{problem}</p>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}

      {mine ? (
        <div className="mt-4 grid gap-3">
          <SectionLabel>For the agent</SectionLabel>
          {/* Pictures attach by the button, or by pasting or dropping them on the field. */}
          <div onDragOver={attach.onDragOver} onDrop={attach.onDrop} className="grid gap-2">
            <Textarea aria-label="For the agent" rows={2} autoResize value={draft.comment} placeholder="What to change, or anything the agent should know (paste or drop pictures here)" onChange={(comment) => setDraft({ ...draft, comment })} onPaste={attach.onPaste} />
            <MediaRow boardId={boardId} media={draft.media} compact onRemove={(item) => setDraft((value) => ({ ...value, media: value.media.filter((entry) => entry.id !== item.id) }))} />
            <AttachButton className="justify-self-start" busy={attach.busy} onFiles={(files) => void attach.attach(files)} />
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {/* Done means every step works: with a problem the card goes back to the agent first. */}
            <Button size="small" leadingIcon={RiCheckLine} disabled={busy || failing.length > 0} onClick={() => void send("done")}>Mark done</Button>
            <SendBack disabled={busy || !say} conversations={conversations} onSend={(to) => void send("send-back", to)} />
            <LinkButton variant="secondary" size="small" className="px-2" disabled={busy || (!Object.keys(draft.answers).length && !Object.keys(draft.checks).length)} onClick={() => void send("save")}>Save answers</LinkButton>
          </div>
          {failing.length ? (
            <p className="text-caption-1-regular text-text-error-primary">
              {failing.length === 1 ? "A step has a problem" : `${failing.length} steps have a problem`}: send the card back to the agent to fix it. Mark done waits until every step works.
            </p>
          ) : !say ? (
            <p className="text-caption-1-regular text-text-tertiary">To send it back, write what to change, answer a question or mark a step as a problem.</p>
          ) : null}
        </div>
      ) : null}
    </Panel>
  );
}

/** The conversation that last worked on the card: a conversation here, or a session in a terminal. */
function lastConversation(data: CardRuns): { to: FixIn; title: string; agent: SessionAgent } | null {
  const run = data.runs.reduce<CardRuns["runs"][number] | null>((last, entry) => (!last || entry.updatedAt > last.updatedAt ? entry : last), null);
  const session = data.sessions.reduce<CardRuns["sessions"][number] | null>((last, entry) => (!last || (entry.updatedAt ?? "") > (last.updatedAt ?? "") ? entry : last), null);
  if (session && (!run || (session.updatedAt ?? "") > run.updatedAt)) {
    return { to: { agent: session.agent, sessionId: session.sessionId }, title: session.title ?? `${agentName(session.agent)} session`, agent: session.agent };
  }
  return run ? { to: { run: run.id }, title: run.title ?? `${agentName(run.agent)} conversation`, agent: run.agent } : null;
}

/**
 * Sends the card back, and says where the agent fixes it: in the conversation that worked on it,
 * in a new one, or nowhere yet (an agent reads it with the card later).
 */
function SendBack({ disabled, conversations, onSend }: { disabled: boolean; conversations: CardRuns | null; onSend: (to?: FixIn) => void }) {
  const [open, setOpen] = useState(false);
  const online = Boolean(conversations?.computer);
  const last = conversations ? lastConversation(conversations) : null;
  const pick = (to?: FixIn) => { setOpen(false); onSend(to); };
  const row = (icon: ReactNode, label: string, note: string, to?: FixIn) => (
    <DropdownItem onSelect={() => pick(to)} className="items-start">
      {icon}
      <span className="grid min-w-0 gap-0.5 text-start">
        <span className="text-body-medium text-text-primary">{label}</span>
        <span className="truncate text-caption-1-regular text-text-secondary">{note}</span>
      </span>
    </DropdownItem>
  );
  const mark = (agent: SessionAgent) => <AgentIcon agent={agent} size={18} className="mt-0.5 shrink-0 text-foreground-icon-secondary" />;
  return (
    <Dropdown isOpen={open} onOpenChange={setOpen}>
      <DropdownTrigger isDisabled={disabled} className={cx(buttonStyles.base, buttonStyles.size.small, buttonStyles.variant.secondary)}>
        <RiReplyLine className={buttonStyles.icon.small} aria-hidden />
        <span className={buttonStyles.label.small}>Send back to the agent</span>
        <RiArrowDownSLine className={buttonStyles.icon.small} aria-hidden />
      </DropdownTrigger>
      {/* Sending back starts the fix at once: in the conversation that worked on the card, or a new one. */}
      <DropdownPopover aria-label="Where the agent fixes it" placement="bottom start" className="w-80">
        {online ? (
          <DropdownGroup>
            {last ? row(mark(last.agent), "In its conversation", last.title, last.to) : null}
            {row(mark("claude-code"), "In a new Claude Code conversation", "Starts from the card and what you found", { agent: "claude-code" })}
            {row(mark("codex"), "In a new Codex conversation", "Starts from the card and what you found", { agent: "codex" })}
          </DropdownGroup>
        ) : (
          <>
            <p className="px-2 py-1 text-caption-1-regular text-text-secondary">{OFFLINE}</p>
            <DropdownDivider />
            {row(<RiReplyLine className="mt-0.5 size-[18px] shrink-0 text-foreground-icon-secondary" aria-hidden />, "Send back for later", "An agent fixes it when it next opens the card")}
          </>
        )}
      </DropdownPopover>
    </Dropdown>
  );
}

/**
 * Where a card sent back from Swipeview is fixed, chosen before the swipe: its conversation when
 * the computer is on, else nowhere yet.
 */
export function FixInPicker({ boardId, cardId, value, onChange }: { boardId: string; cardId: string; value: FixIn | null | undefined; onChange: (to: FixIn | null) => void }) {
  const data = useCardRuns(boardId, cardId);
  const online = Boolean(data?.computer);
  const last = data ? lastConversation(data) : null;
  const options: Array<{ id: string; label: string; to: FixIn | null }> = [
    ...(online && last ? [{ id: "its", label: `In its conversation: ${last.title}`, to: last.to }] : []),
    ...(online ? [{ id: "claude-code", label: "In a new Claude Code conversation", to: { agent: "claude-code" } as FixIn }, { id: "codex", label: "In a new Codex conversation", to: { agent: "codex" } as FixIn }] : []),
    ...(online ? [] : [{ id: "none", label: "Later: the computer is offline", to: null }]),
  ];
  const chosen = options.find((option) => JSON.stringify(option.to) === JSON.stringify(value ?? null)) ?? null;
  // Until the owner picks, the first option holds: the conversation that worked on the card.
  useEffect(() => { if (data && value === undefined) onChange(options[0]!.to); }, [data, value]); // eslint-disable-line react-hooks/exhaustive-deps
  if (!data) return null;
  return (
    <Select aria-label="If sent back, fix it" label="If sent back, fix it" size="sm" value={chosen?.id ?? "none"} onChange={(key) => onChange(options.find((option) => option.id === key)?.to ?? null)}>
      {options.map((option) => <SelectItem key={option.id} id={option.id} textValue={option.label}>{option.label}</SelectItem>)}
    </Select>
  );
}

/** Sets a step's result, or clears it (null) so a second press unselects. */
function toggle(checks: ReviewDraft["checks"], id: string, value: true | false | string | null): ReviewDraft["checks"] {
  const next = { ...checks };
  if (value === null) delete next[id];
  else next[id] = value;
  return next;
}

/** The radio value of the own-answer option. */
const OWN = "\u0000own";

/**
 * Options to pick, one more for the owner's own words (its field opens when picked), and a second
 * press on the chosen option clears it.
 */
function ChoiceAnswer({ prompt, options, own, value, disabled, onChange, onPaste }: {
  prompt: string;
  options: string[];
  own: boolean;
  value: string;
  disabled: boolean;
  onChange: (value: string) => void;
  onPaste: (event: React.ClipboardEvent) => void;
}) {
  const [ownOpen, setOwnOpen] = useState(() => own && Boolean(value) && !options.includes(value));
  const chosen = ownOpen ? OWN : options.includes(value) ? value : null;
  // React Aria runs onPress before it selects; selecting the chosen value again changes nothing.
  const unpick = (option: string) => () => {
    if (option !== chosen || disabled) return;
    setOwnOpen(false);
    onChange("");
  };
  const pick = (option: string) => {
    setOwnOpen(option === OWN);
    onChange(option === OWN ? "" : option);
  };
  return (
    <>
      <RadioGroup aria-label={prompt} orientation="horizontal" className="flex-row flex-wrap gap-x-5" value={chosen} isDisabled={disabled} onChange={pick}>
        {options.map((option) => <Radio key={option} value={option} onPress={unpick(option)}>{option}</Radio>)}
        {own ? <Radio value={OWN} onPress={unpick(OWN)}>Own answer</Radio> : null}
      </RadioGroup>
      {chosen === OWN ? <Textarea aria-label={`Your own answer: ${prompt}`} rows={1} autoResize autoFocus isDisabled={disabled} value={value} placeholder="Your answer" onChange={onChange} onPaste={onPaste} /> : null}
    </>
  );
}
