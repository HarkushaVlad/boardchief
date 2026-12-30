import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { Radio as AriaRadio, RadioGroup as AriaRadioGroup } from "react-aria-components";
import { CARD_COLOR_LABELS, CARD_COLORS, CARD_TYPE_LABELS, CARD_TYPES, cardReference, STATUS_LABELS, STATUSES, type CardColor, type CardType, type CardWithDecisions, type Decision, type Status } from "../core/model.ts";
import { boardPath, cardApi, cardPath as cardPathOf, send, useBoard, useCard, useCardSessions } from "./api.ts";
import { Button } from "@/components/base/buttons/button";
import { LinkButton } from "@/components/base/buttons/link-button";
import { Chip } from "@/components/base/badges/chip";
import { Input, TextField } from "@/components/base/input/input";
import { Textarea, TextareaBase } from "@/components/base/textarea/textarea";
import { RiAddLine, RiArrowDownSLine, RiArrowGoBackLine, RiArrowLeftLine, RiArrowUpSLine, RiChat3Line, RiCheckLine, RiCheckboxBlankCircleLine, RiCloseLine, RiDeleteBinLine, RiErrorWarningLine, RiFileCopyLine, RiGitBranchLine, RiGitCommitLine, RiPencilLine, RiPriceTag3Line, RiUserLine } from "@remixicon/react";
import { AlertDialog, ModalTrigger } from "@/components/base/modal/modal";
import { Select, SelectItem } from "@/components/base/select/select";
import type { DecisionLink } from "../core/conversation.ts";
import { AgentIcon, agentName, Conversations, SessionDrawer } from "./Conversation.tsx";
import { Markdown } from "./Markdown.tsx";
import { Accordion, AccordionItem } from "@/components/base/accordion/accordion";
import { ComboBox, ComboBoxItem } from "@/components/base/combobox/combobox";
import { Tag, TagGroup } from "@/components/base/tag-group/tag-group";
import { toast } from "@/components/base/toast/toast";
import { cx } from "@/utils/cx";
import { ReviewPanel } from "./ReviewPanel.tsx";
import { cardSwipeviewPath, responseBody } from "./review.ts";
import { CARD_COLOR_CHIP, CARD_COLOR_DOT, CARD_TYPE_ICONS, PageMessage, Panel, reportProblem, RouteLink, STATUS_ICONS, useGoBack } from "./ui.tsx";

function formatDay(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

export function CardPage({ boardId, cardId }: { boardId: string; cardId: string }) {
  const { card, conversations, error, reload } = useCard(boardId, cardId);
  const sessions = useCardSessions(boardId, cardId);
  const navigate = useNavigate();
  async function act(work: () => Promise<unknown>) {
    try {
      await work();
      reload();
    } catch (failure) {
      reportProblem(failure);
    }
  }

  const back = useGoBack(boardPath(boardId));

  if (error) return <PageMessage back={{ to: boardPath(boardId), label: "Back to the board" }}>{error}</PageMessage>;
  if (!card) return <PageMessage loading>Loading the card…</PageMessage>;

  const patch = (body: Record<string, unknown>) => act(() => send(cardApi(boardId, cardId), "PATCH", body));
  const reference = cardReference(card.boardId, card);

  async function copyCard() {
    try {
      await navigator.clipboard.writeText(reference);
      toast.success("Card reference copied");
    } catch (failure) {
      reportProblem(failure, "Could not copy card reference");
    }
  }

  return (
    <main className="mx-auto grid w-full max-w-215 grid-cols-[minmax(0,1fr)] content-start gap-4 px-4 pt-2 pb-16">
      <header className="sticky top-0 z-10 flex items-center gap-1.5 bg-background-full py-2 sm:gap-2">
        <Button variant="secondary" size="small" className="me-auto" iconOnly leadingIcon={RiArrowLeftLine} aria-label="Back to the board" onClick={back} />
        <Button variant="secondary" size="small" className="shrink-0" leadingIcon={RiFileCopyLine} aria-label="Copy card" title="Copy card reference for chat" onClick={copyCard}>Copy</Button>
        <Select aria-label="Column" size="sm" value={card.status} onChange={(key) => act(() => send(cardApi(boardId, cardId, "/move"), "POST", { status: key as Status }))}>
          {STATUSES.map((status) => {
            const Icon = STATUS_ICONS[status];
            return <SelectItem key={status} id={status} textValue={STATUS_LABELS[status]}><span className="inline-flex items-center gap-2"><Icon size={14} aria-hidden="true" className="shrink-0 text-foreground-icon-tertiary" />{STATUS_LABELS[status]}</span></SelectItem>;
          })}
        </Select>
        <ModalTrigger>
          <Button variant="secondary" size="small" iconOnly leadingIcon={RiDeleteBinLine} aria-label="Delete card" />
          <AlertDialog
            title="Delete this card?"
            description={`“${card.title}” and its decisions will be gone for good.`}
            confirmLabel="Delete"
            onConfirm={async () => {
              await send(cardApi(boardId, cardId), "DELETE");
              navigate(boardPath(boardId), { replace: true });
            }}
          />
        </ModalTrigger>
      </header>
      <EditableTitle value={card.title} onSave={(title) => patch({ title })} />
      <TagsRow boardId={boardId} card={card} onSave={patch} />

      <ReviewPanel card={card} deckPath={cardSwipeviewPath(boardId, cardId)} boardId={boardId} onRespond={(verdict, draft) => act(() => send(cardApi(boardId, cardId, "/review/respond"), "POST", responseBody(verdict, draft)))} />
      <Conversations sessions={sessions} />
      <Brief card={card} onSave={patch} />
      <Decisions boardId={boardId} card={card} conversations={conversations} onSave={(body) => act(() => send(cardApi(boardId, cardId, "/decisions"), "POST", body))} onWithdraw={(id) => act(() => send(cardApi(boardId, cardId, `/decisions/${id}`), "DELETE"))} />
      <p className="text-center text-caption-1-regular text-text-tertiary">Created {formatDay(card.createdAt)} · changed {formatDay(card.updatedAt)}{card.completedAt ? ` · done ${formatDay(card.completedAt)}` : ""}</p>
    </main>
  );
}

function EditableTitle({ value, onSave }: { value: string; onSave: (value: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    // A field that wraps like a heading: a long title reads in full on a phone. Enter saves, it never makes a new line.
    <TextField className="-mt-2 -mb-1" value={draft} aria-label="Title" onChange={(next) => setDraft(next.replace(/\n/g, " "))}>
      <TextareaBase
        rows={1}
        autoResize
        fieldClassName="border-transparent bg-transparent shadow-none"
        className="text-title-2-medium"
        onBlur={() => { if (draft.trim() && draft.trim() !== value) onSave(draft); else setDraft(value); }}
        onKeyDown={(event) => {
          if (event.key === "Enter") { event.preventDefault(); event.currentTarget.blur(); }
          if (event.key === "Escape") { setDraft(value); event.currentTarget.blur(); }
        }}
      />
    </TextField>
  );
}

function Brief({ card, onSave }: { card: CardWithDecisions; onSave: (body: Record<string, unknown>) => void }) {
  const [editing, setEditing] = useState(!card.goal && !card.doneWhen.length && !card.statusNote && !card.nextStep && !card.details.trim());
  const [draft, setDraft] = useState({ goal: "", doneWhen: "", statusNote: "", nextStep: "", details: "" });
  useEffect(() => {
    setDraft({ goal: card.goal ?? "", doneWhen: card.doneWhen.join("\n"), statusNote: card.statusNote ?? "", nextStep: card.nextStep ?? "", details: card.details });
  }, [card.goal, card.doneWhen, card.statusNote, card.nextStep, card.details]);

  const settled = card.status === "review" || card.status === "done";
  if (editing) {
    return (
      <Panel title="The card">
        <form className="grid gap-3" onSubmit={(event) => {
          event.preventDefault();
          onSave({ goal: draft.goal || null, doneWhen: draft.doneWhen.split("\n"), statusNote: draft.statusNote || null, nextStep: draft.nextStep || null, details: draft.details });
          setEditing(false);
        }}>
          <Textarea label="Goal" hint="What it is for, one sentence" maxLength={240} rows={2} autoResize value={draft.goal} onChange={(goal) => setDraft({ ...draft, goal })} />
          <Textarea label="Done when" hint="Up to 6 checks, one line each" rows={4} autoResize value={draft.doneWhen} onChange={(doneWhen) => setDraft({ ...draft, doneWhen })} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Textarea label="Status" hint="Where it stands, one or two sentences" maxLength={200} rows={3} autoResize value={draft.statusNote} onChange={(statusNote) => setDraft({ ...draft, statusNote })} />
            <Textarea label="Next step" hint="The one next action" maxLength={160} rows={3} autoResize value={draft.nextStep} onChange={(nextStep) => setDraft({ ...draft, nextStep })} />
          </div>
          <Textarea label="Details" hint="Anything longer: measurements, links, notes (Markdown)" rows={6} autoResize inputClassName="font-mono text-body-2-regular" value={draft.details} onChange={(details) => setDraft({ ...draft, details })} />
          <FormActions onCancel={() => setEditing(false)} />
        </form>
      </Panel>
    );
  }

  // Nothing the review and the column do not already say: no panel.
  if (settled && !card.goal && !card.details.trim()) return null;
  return (
    <Panel title="The card" action={<EditButton label="Edit the card" onPress={() => setEditing(true)} />}>
      <div className="grid gap-4">
        {/* In Review and Done the review and the column say where it stands: Done when, Now and Next would repeat them. */}
        {card.goal ? <Short text={card.goal} className="text-body-regular text-text-primary" /> : null}
        {card.doneWhen.length && !settled ? (
          <ul className="grid gap-1.5" aria-label="Done when">
            {card.doneWhen.map((line) => {
              const Mark = card.status === "done" ? RiCheckLine : RiCheckboxBlankCircleLine;
              return <li key={line} className="flex gap-2 text-body-regular text-text-secondary"><Mark size={14} aria-hidden="true" className="mt-0.75 shrink-0 text-foreground-icon-tertiary" /><span>{line}</span></li>;
            })}
          </ul>
        ) : null}
        {(card.statusNote || card.nextStep) && !settled ? (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 rounded-xl bg-background-secondary-default px-3 py-2.5">
            {card.statusNote ? <><dt className="text-body-medium text-text-tertiary">Now</dt><dd><Short text={card.statusNote} className="text-body-regular text-text-primary" /></dd></> : null}
            {card.nextStep ? <><dt className="text-body-medium text-text-tertiary">Next</dt><dd><Short text={card.nextStep} className="text-body-regular text-text-primary" /></dd></> : null}
          </dl>
        ) : null}
        {/* The longer notes stay out of the way: the card reads at a glance, Details open on request. */}
        {card.details.trim() ? (
          <Accordion className="-mb-4 border-t border-separator-border">
            <AccordionItem id="details" title={<span className="text-body-medium text-text-secondary">Details</span>} headingLevel={3}>
              <Markdown>{card.details}</Markdown>
            </AccordionItem>
          </Accordion>
        ) : null}
      </div>
    </Panel>
  );
}

/** A part of the card written before the limits: two lines, the rest on request. */
function Short({ text, className }: { text: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const long = text.length > 240;
  return (
    <div className="grid justify-items-start gap-0.5">
      <Markdown className={cx(className, long && !open && "line-clamp-2")}>{text}</Markdown>
      {long ? <LinkButton variant="secondary" size="small" className="px-0" onClick={() => setOpen((value) => !value)}>{open ? "Less" : "More"}</LinkButton> : null}
    </div>
  );
}

function EditButton({ label, onPress }: { label: string; onPress: () => void }) {
  return <LinkButton variant="secondary" size="small" leadingIcon={RiPencilLine} aria-label={label} title={label} onClick={onPress} />;
}

function FormActions({ onCancel, disabled = false }: { onCancel: () => void; disabled?: boolean }) {
  return (
    <div className="flex gap-1.5">
      <Button type="submit" size="small" disabled={disabled}>Save</Button>
      <LinkButton variant="secondary" size="small" className="px-2" onClick={onCancel}>Cancel</LinkButton>
    </div>
  );
}

function Empty({ children }: { children: string }) {
  return <p className="text-body-regular text-text-tertiary">{children}</p>;
}

/** How many of the newest decisions show before "Show all". */
const DECISIONS_SHOWN = 3;

/**
 * The decisions as a road: the newest on top, each a stop with who decided it. Clicking one opens
 * the conversation it was made in, when the agent recorded it from one.
 */
function Decisions({ boardId, card, conversations, onSave, onWithdraw }: { boardId: string; card: CardWithDecisions; conversations: Record<string, DecisionLink>; onSave: (body: Record<string, unknown>) => void; onWithdraw: (id: string) => void }) {
  const [editing, setEditing] = useState<Decision | "new" | null>(null);
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const newestFirst = card.decisions.map((decision, index) => ({ decision, number: index + 1 })).reverse();
  const shown = all ? newestFirst : newestFirst.slice(0, DECISIONS_SHOWN);
  const hidden = newestFirst.length - shown.length;
  const openLink = open ? conversations[open] : undefined;
  return (
    <Panel
      title={`Decisions${card.decisions.length ? ` · ${card.decisions.length}` : ""}`}
      action={<Button variant="secondary" size="small" leadingIcon={RiAddLine} onClick={() => setEditing("new")}>Add decision</Button>}
    >
      {editing === "new" ? <DecisionForm onCancel={() => setEditing(null)} onSave={(body) => { onSave({ ...body, by: "owner" }); setEditing(null); }} /> : null}
      {!card.decisions.length && editing !== "new" ? <Empty>Nothing decided yet. A decision records what was chosen, why, and what was set aside.</Empty> : null}
      <ol className="grid">
        {shown.map(({ decision, number }, index) => {
          const last = index === shown.length - 1 && !hidden;
          const link = conversations[decision.id];
          const commits = [...new Set([...decision.commits, ...(link?.commits ?? [])])];
          if (editing !== "new" && editing?.id === decision.id) {
            return <li key={decision.id} className="ps-9 pb-5"><DecisionForm decision={decision} onCancel={() => setEditing(null)} onSave={(body) => { onSave({ ...body, decisionId: decision.id }); setEditing(null); }} /></li>;
          }
          const agent = link?.agent ?? decision.agent;
          const who = decision.by === "owner" ? "You" : agent ? agentName(agent) : "Agent";
          const body = (
            <>
              <Markdown>{decision.text}</Markdown>
              {decision.rejected ? <p className="mt-1.5 text-body-2-regular text-text-secondary"><b className="text-body-2-semibold text-text-primary">Not chosen:</b> {decision.rejected}</p> : null}
            </>
          );
          return (
            <li key={decision.id} className="grid grid-cols-[28px_1fr] gap-3">
              {/* The road: who decided, and a line on to the decision before it. */}
              <div className="flex flex-col items-center" aria-hidden="true">
                <span className={cx("flex size-7 shrink-0 items-center justify-center rounded-full border", decision.by === "owner" ? "border-accent-500 bg-accent-500 text-text-white" : "border-border-button-default bg-background-primary-default text-foreground-icon-secondary")}>
                  {decision.by === "owner" ? <RiUserLine size={14} className="block" /> : <AgentIcon agent={agent ?? ""} size={14} className="block" />}
                </span>
                {last ? null : <span className="my-1 w-px flex-1 bg-separator-border" />}
              </div>
              <div className="grid min-w-0 gap-1.5 pb-5">
                <p className="flex min-h-7 flex-wrap items-center gap-x-2 gap-y-1 text-caption-1-regular text-text-secondary">
                  <span className="text-caption-1-semibold text-text-primary">{who}</span>
                  <time dateTime={decision.at}>{formatDay(decision.at)}</time>
                  <span className="text-text-tertiary">#{number}</span>
                  <span className="ms-auto flex items-center gap-1.5">
                    <Button variant="secondary" size="xs" leadingIcon={RiPencilLine} onClick={() => setEditing(decision)}>Edit</Button>
                    <ModalTrigger>
                      <Button variant="secondary" size="xs" leadingIcon={RiArrowGoBackLine}>Withdraw</Button>
                      <AlertDialog title="Withdraw this decision?" description="It leaves the card's record." confirmLabel="Withdraw" onConfirm={() => onWithdraw(decision.id)} />
                    </ModalTrigger>
                  </span>
                </p>
                {link ? (
                  <button
                    type="button"
                    className="-mx-2 -my-1 rounded-xl px-2 py-1 text-start outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                    title="Open the conversation it was decided in"
                    onClick={() => setOpen(decision.id)}
                  >
                    {body}
                  </button>
                ) : <div>{body}</div>}
                {link || commits.length ? (
                  <p className="flex flex-wrap items-center gap-1.5">
                    {link ? <LinkButton variant="secondary" size="xs" leadingIcon={RiChat3Line} onClick={() => setOpen(decision.id)}>Conversation</LinkButton> : null}
                    {commits.map((commit) => <Chip key={commit} variant="caption" color="soft" className="gap-1 font-mono"><RiGitCommitLine size={12} aria-hidden="true" />{commit.slice(0, 7)}</Chip>)}
                  </p>
                ) : null}
              </div>
            </li>
          );
        })}
      </ol>
      {hidden > 0 || all ? (
        <LinkButton variant="secondary" size="small" className="ms-10" leadingIcon={all ? RiArrowUpSLine : RiArrowDownSLine} onClick={() => setAll((value) => !value)}>
          {all ? "Show the newest only" : `${hidden} earlier ${hidden === 1 ? "decision" : "decisions"}`}
        </LinkButton>
      ) : null}
      {open && openLink ? <SessionDrawer agent={openLink.agent} sessionId={openLink.sessionId} around={openLink.message} mark="This decision" by={card.decisions.find((decision) => decision.id === open)?.by} reference={`boardchief:${boardId}/${card.id}#${open}`} onClose={() => setOpen(null)} /> : null}
    </Panel>
  );
}

/**
 * Tags and what blocks the card. Tags are free topic words.
 * "Your turn" and "Blocked" are not tags: the board shows them from the review and Blocked by.
 */
function TagsEditor({ boardId, card, onSave }: { boardId: string; card: CardWithDecisions; onSave: (body: Record<string, unknown>) => void }) {
  const { data } = useBoard(boardId);
  const [input, setInput] = useState("");
  const [commitInput, setCommitInput] = useState("");
  const [branch, setBranch] = useState(card.branch ?? "");
  useEffect(() => setBranch(card.branch ?? ""), [card.branch]);
  const cards = data?.cards ?? [];
  const known = [...new Set(cards.flatMap((entry) => entry.tags))].filter((tag) => !card.tags.includes(tag)).sort();
  const others = cards.filter((entry) => entry.id !== card.id && entry.status !== "archived");
  const blocker = cards.find((entry) => entry.id === card.blockedBy);
  function add(tag: string) {
    const clean = tag.trim().toLowerCase();
    setInput("");
    if (clean && !card.tags.includes(clean)) onSave({ tags: [...card.tags, clean] });
  }
  function addCommit() {
    const clean = commitInput.trim().toLowerCase();
    if (!clean) return;
    setCommitInput("");
    if (!card.commits.includes(clean)) onSave({ commits: [...card.commits, clean] });
  }
  function saveBranch() {
    const clean = branch.trim() || null;
    if (clean !== card.branch) onSave({ branch: clean });
  }
  return (
    <Panel title="Type, color, tags, branch, commits and blockers">
      <div className="mb-4 grid gap-2.5">
        <AriaRadioGroup
          aria-label="Card type"
          orientation="horizontal"
          value={card.type ?? ""}
          onChange={(value) => onSave({ type: value ? (value as CardType) : null })}
          className="flex flex-wrap items-center gap-1.5"
        >
          <span className="me-1 min-w-10 text-caption-1-medium text-text-secondary">Type</span>
          <AriaRadio
            value=""
            className={({ isSelected, isFocusVisible }) => cx(
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption-1-medium transition-colors duration-150 outline-none",
              isSelected
                ? "border-accent-500 bg-background-secondary-default text-text-primary"
                : "border-border-button-default bg-background-primary-default text-text-secondary hover:border-border-button-hover hover:bg-background-secondary-hover",
              isFocusVisible && "ring-2 ring-border-focus-ring",
            )}
          >
            None
          </AriaRadio>
          {CARD_TYPES.map((type) => {
            const Icon = CARD_TYPE_ICONS[type];
            return (
              <AriaRadio
                key={type}
                value={type}
                className={({ isSelected, isFocusVisible }) => cx(
                  "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption-1-medium transition-colors duration-150 outline-none",
                  isSelected
                    ? "border-accent-500 bg-background-secondary-default text-text-primary"
                    : "border-border-button-default bg-background-primary-default text-text-secondary hover:border-border-button-hover hover:bg-background-secondary-hover",
                  isFocusVisible && "ring-2 ring-border-focus-ring",
                )}
              >
                <Icon size={12} aria-hidden="true" className="shrink-0 text-foreground-icon-tertiary" />
                {CARD_TYPE_LABELS[type]}
              </AriaRadio>
            );
          })}
        </AriaRadioGroup>
        <AriaRadioGroup
          aria-label="Card color"
          orientation="horizontal"
          value={card.color ?? ""}
          onChange={(value) => onSave({ color: value ? (value as CardColor) : null })}
          className="flex flex-wrap items-center gap-1.5"
        >
          <span className="me-1 min-w-10 text-caption-1-medium text-text-secondary">Color</span>
          <AriaRadio
            value=""
            className={({ isSelected, isFocusVisible }) => cx(
              "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption-1-medium transition-colors duration-150 outline-none",
              isSelected
                ? "border-accent-500 bg-background-secondary-default text-text-primary"
                : "border-border-button-default bg-background-primary-default text-text-secondary hover:border-border-button-hover hover:bg-background-secondary-hover",
              isFocusVisible && "ring-2 ring-border-focus-ring",
            )}
          >
            <span className="size-2.5 rounded-full border border-border-button-hover bg-background-primary-default" aria-hidden="true" />
            None
          </AriaRadio>
          {CARD_COLORS.map((color) => (
            <AriaRadio
              key={color}
              value={color}
              className={({ isSelected, isFocusVisible }) => cx(
                "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-caption-1-medium transition-colors duration-150 outline-none",
                isSelected
                  ? "border-accent-500 bg-background-secondary-default text-text-primary"
                  : "border-border-button-default bg-background-primary-default text-text-secondary hover:border-border-button-hover hover:bg-background-secondary-hover",
                isFocusVisible && "ring-2 ring-border-focus-ring",
              )}
            >
              <span className={cx("size-2.5 rounded-full", CARD_COLOR_DOT[color])} aria-hidden="true" />
              {CARD_COLOR_LABELS[color]}
            </AriaRadio>
          ))}
        </AriaRadioGroup>
      </div>
      <div className="grid gap-4 sm:grid-cols-2">
        <div className="grid content-start gap-3">
          <div className="grid content-start gap-2">
            <TagGroup aria-label="Tags" size="small" items={card.tags.map((tag) => ({ id: tag }))} emptyState={<span className="text-body-2-regular text-text-tertiary">No tags yet</span>} onRemove={(keys) => onSave({ tags: card.tags.filter((tag) => !keys.has(tag)) })}>
              {(item) => <Tag id={item.id} color="neutral" icon={RiPriceTag3Line}>{item.id}</Tag>}
            </TagGroup>
            {/* Enter adds what was typed, unless a suggestion is highlighted: then the list picks it. */}
            <div onKeyDownCapture={(event) => {
              const field = event.target as HTMLInputElement;
              if (event.key === "Enter" && field.tagName === "INPUT" && !field.getAttribute("aria-activedescendant") && input.trim()) { event.preventDefault(); event.stopPropagation(); add(input); }
            }}>
              <ComboBox
                aria-label="Add a tag"
                placeholder="Add a tag"
                autoFocus
                size="small"
                leadingIcon={RiAddLine}
                allowsCustomValue
                inputValue={input}
                onInputChange={setInput}
                selectedKey={null}
                onSelectionChange={(key) => { if (key !== null) add(String(key)); }}
                defaultItems={known.map((tag) => ({ id: tag }))}
                emptyMessage="Press Enter to add it"
              >
                {(item: { id: string }) => <ComboBoxItem id={item.id} textValue={item.id}>{item.id}</ComboBoxItem>}
              </ComboBox>
            </div>
          </div>
          <div className="grid content-start gap-2">
            <TagGroup aria-label="Commits" size="small" items={card.commits.map((commit) => ({ id: commit }))} emptyState={<span className="text-body-2-regular text-text-tertiary">No commits yet</span>} onRemove={(keys) => onSave({ commits: card.commits.filter((commit) => !keys.has(commit)) })}>
              {(item) => <Tag id={item.id} color="neutral" icon={RiGitCommitLine}><span dir="ltr" className="font-mono">{item.id.slice(0, 7)}</span></Tag>}
            </TagGroup>
            <Input
              aria-label="Add commit"
              placeholder="Add commit hash (Enter)"
              size="small"
              leadingIcon={RiGitCommitLine}
              inputDir="ltr"
              inputClassName="font-mono"
              value={commitInput}
              onChange={setCommitInput}
              onKeyDown={(event) => {
                if (event.key === "Enter") { event.preventDefault(); addCommit(); }
                if (event.key === "Escape") { setCommitInput(""); event.currentTarget.blur(); }
              }}
            />
          </div>
        </div>
        <div className="grid content-start gap-3">
          <div className="grid content-start gap-1.5">
            <Input
              label="Git branch"
              placeholder="None (default branch)"
              size="small"
              leadingIcon={RiGitBranchLine}
              inputDir="ltr"
              inputClassName="font-mono"
              value={branch}
              onChange={setBranch}
              onBlur={saveBranch}
              onKeyDown={(event) => {
                if (event.key === "Enter") { event.preventDefault(); saveBranch(); }
                if (event.key === "Escape") { setBranch(card.branch ?? ""); event.currentTarget.blur(); }
              }}
            />
            {card.branch ? (
              <p className="flex items-center">
                <LinkButton variant="secondary" size="xs" leadingIcon={RiCloseLine} onClick={() => onSave({ branch: null })}>Clear branch</LinkButton>
              </p>
            ) : null}
          </div>
          <div className="grid content-start gap-2">
            <ComboBox
              label="Blocked by"
              placeholder="Nothing: pick a card"
              size="small"
              leadingIcon={RiErrorWarningLine}
              selectedKey={card.blockedBy}
              onSelectionChange={(key) => onSave({ blockedBy: key === null ? null : String(key) })}
              defaultItems={others}
              emptyMessage="No card by that name"
            >
              {(entry) => <ComboBoxItem id={entry.id} textValue={entry.title}>{entry.title}</ComboBoxItem>}
            </ComboBox>
            {blocker ? (
              <p className="flex items-center gap-1.5 text-body-2-regular text-text-secondary">
                Waits for <RouteLink to={cardPathOf(boardId, blocker.id)} variant="secondary" size="xs" title={blocker.title} className="min-w-0 justify-start"><span className="block truncate">{blocker.title}</span></RouteLink>
                <LinkButton variant="secondary" size="xs" leadingIcon={RiCloseLine} className="ms-auto" onClick={() => onSave({ blockedBy: null })}>Unblock</LinkButton>
              </p>
            ) : null}
          </div>
        </div>
      </div>
      <p className="mt-3 text-caption-1-regular text-text-tertiary">“Your turn” and “Blocked” set themselves: Your turn while the review waits on you, Blocked while Blocked by names a card.</p>
    </Panel>
  );
}

/**
 * Under the title: the card's branch, commits, tags and what blocks it, at a glance. Clicking the toggle
 * opens the editor right below, at the top of the card.
 */
function TagsRow({ boardId, card, onSave }: { boardId: string; card: CardWithDecisions; onSave: (body: Record<string, unknown>) => void }) {
  const [editing, setEditing] = useState(false);
  const [allCommits, setAllCommits] = useState(false);
  const latestCommit = card.commits.at(-1) ?? null;
  const hiddenCommits = Math.max(0, card.commits.length - 1);
  async function copyBranch() {
    if (!card.branch) return;
    try {
      await navigator.clipboard.writeText(card.branch);
      toast.success("Branch copied");
    } catch (failure) {
      reportProblem(failure, "Could not copy branch");
    }
  }
  return (
    <>
      <div className="-mt-2 flex flex-wrap items-center gap-1.5 ps-3">
        {card.type ? (() => {
          const TypeIcon = CARD_TYPE_ICONS[card.type];
          return (
            <Chip variant="caption" color="soft" className="gap-1">
              <TypeIcon size={12} aria-hidden="true" />
              {CARD_TYPE_LABELS[card.type]}
            </Chip>
          );
        })() : null}
        {card.color ? (
          <Chip variant="caption" color={CARD_COLOR_CHIP[card.color]} className="gap-1.5">
            <span className={cx("size-2 rounded-full", CARD_COLOR_DOT[card.color])} aria-hidden="true" />
            {CARD_COLOR_LABELS[card.color]}
          </Chip>
        ) : null}
        {card.branch ? (
          <Button variant="secondary" size="xs" leadingIcon={RiGitBranchLine} className="max-w-full font-mono" title="Copy branch name" onClick={copyBranch}>
            <span dir="ltr" className="truncate">{card.branch}</span>
          </Button>
        ) : null}
        {latestCommit && !allCommits ? (
          hiddenCommits > 0 ? (
            <Button variant="secondary" size="xs" leadingIcon={RiGitCommitLine} className="font-mono" title="Show all commits" aria-expanded={false} onClick={() => setAllCommits(true)}>
              <span dir="ltr">{latestCommit.slice(0, 7)}</span>
              <span className="text-text-tertiary">+{hiddenCommits}</span>
            </Button>
          ) : (
            <Chip variant="caption" color="soft" className="gap-1 font-mono" title={latestCommit}>
              <RiGitCommitLine size={12} aria-hidden="true" />
              <span dir="ltr">{latestCommit.slice(0, 7)}</span>
            </Chip>
          )
        ) : null}
        {allCommits && card.commits.length > 0 ? (
          <>
            {card.commits.map((commit) => (
              <Chip key={commit} variant="caption" color="soft" className="gap-1 font-mono" title={commit}>
                <RiGitCommitLine size={12} aria-hidden="true" />
                <span dir="ltr">{commit.slice(0, 7)}</span>
              </Chip>
            ))}
            {hiddenCommits > 0 ? (
              <LinkButton variant="secondary" size="xs" onClick={() => setAllCommits(false)}>Less</LinkButton>
            ) : null}
          </>
        ) : null}
        {card.tags.map((tag) => <Chip key={tag} variant="caption" color="neutral" className="gap-1"><RiPriceTag3Line size={12} aria-hidden="true" />{tag}</Chip>)}
        {card.blockedBy ? <Chip variant="caption" color="rose" className="gap-1"><RiErrorWarningLine size={12} aria-hidden="true" />Blocked</Chip> : null}
        <LinkButton variant="secondary" size="xs" leadingIcon={editing ? RiCloseLine : RiPencilLine} aria-expanded={editing} onClick={() => setEditing((value) => !value)}>
          {editing ? "Close" : "Edit"}
        </LinkButton>
      </div>
      {editing ? <TagsEditor boardId={boardId} card={card} onSave={onSave} /> : null}
    </>
  );
}

function DecisionForm({ decision, onSave, onCancel }: { decision?: Decision; onSave: (body: Record<string, unknown>) => void; onCancel: () => void }) {
  const [text, setText] = useState(decision?.text ?? "");
  const [rejected, setRejected] = useState(decision?.rejected ?? "");
  return (
    <form className="mb-4 grid gap-3" onSubmit={(event) => { event.preventDefault(); if (text.trim()) onSave({ text, rejected: rejected.trim() || null }); }}>
      <Textarea label="What was decided, and why" rows={3} autoResize autoFocus value={text} onChange={setText} />
      <Textarea label="Not chosen" hint="Optional: what else was considered, and why it lost" rows={2} autoResize value={rejected} onChange={setRejected} />
      <FormActions onCancel={onCancel} disabled={!text.trim()} />
    </form>
  );
}

