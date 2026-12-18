import { useEffect, useState } from "react";
import { useNavigate } from "react-router";
import { STATUS_LABELS, STATUSES, type CardWithDecisions, type Decision, type Status } from "../core/model.ts";
import { boardPath, cardApi, send, useCard } from "./api.ts";
import { Button } from "@/components/base/buttons/button";
import { LinkButton } from "@/components/base/buttons/link-button";
import { Chip } from "@/components/base/badges/chip";
import { Input } from "@/components/base/input/input";
import { Textarea } from "@/components/base/textarea/textarea";
import { cx } from "@/utils/cx";
import { RiAddLine, RiArrowLeftLine, RiCheckLine, RiCheckboxBlankCircleLine, RiCloseLine, RiDeleteBinLine, RiGitCommitLine, RiPencilLine, RiRobot2Line, RiUserLine } from "@remixicon/react";
import { AlertDialog, ModalTrigger } from "@/components/base/modal/modal";
import { Select, SelectItem } from "@/components/base/select/select";
import type { DecisionLink } from "../core/conversation.ts";
import { ConversationButton } from "./Conversation.tsx";
import { ReviewPanel } from "./ReviewPanel.tsx";
import { swipeviewPath } from "./review.ts";
import { PageMessage, Panel, reportProblem, SectionLabel } from "./ui.tsx";

function formatDay(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

export function CardPage({ boardId, cardId }: { boardId: string; cardId: string }) {
  const { card, conversations, error, reload } = useCard(boardId, cardId);
  const navigate = useNavigate();
  async function act(work: () => Promise<unknown>) {
    try {
      await work();
      reload();
    } catch (failure) {
      reportProblem(failure);
    }
  }

  const back = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate(boardPath(boardId)));

  if (error) return <PageMessage back={{ to: boardPath(boardId), label: "Back to the board" }}>{error}</PageMessage>;
  if (!card) return <PageMessage>Loading the card…</PageMessage>;

  const patch = (body: Record<string, unknown>) => act(() => send(cardApi(boardId, cardId), "PATCH", body));

  return (
    <main className="mx-auto grid w-full max-w-215 content-start gap-4 px-4 pt-2 pb-16">
      <header className="sticky top-0 z-10 flex items-center gap-2 bg-background-full py-2">
        <Button variant="secondary" size="small" iconOnly leadingIcon={RiArrowLeftLine} aria-label="Back to the board" onClick={back} />
        <EditableTitle value={card.title} onSave={(title) => patch({ title })} />
        <Select aria-label="Column" size="sm" value={card.status} onChange={(key) => act(() => send(cardApi(boardId, cardId, "/move"), "POST", { status: key as Status }))}>
          {STATUSES.map((status) => <SelectItem key={status} id={status} textValue={STATUS_LABELS[status]}>{STATUS_LABELS[status]}</SelectItem>)}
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

      <ReviewPanel card={card} deckPath={swipeviewPath(boardId)} onRespond={(verdict, draft) => act(() => send(cardApi(boardId, cardId, "/review/respond"), "POST", { verdict, answers: draft.answers, checks: draft.checks, comment: draft.comment.trim() || null }))} />
      <Brief card={card} onSave={patch} />
      <Decisions boardId={boardId} card={card} conversations={conversations} onSave={(body) => act(() => send(cardApi(boardId, cardId, "/decisions"), "POST", body))} onWithdraw={(id) => act(() => send(cardApi(boardId, cardId, `/decisions/${id}`), "DELETE"))} />
      <Details value={card.details} onSave={(details) => patch({ details })} />
      <p className="text-center text-caption-1-regular text-text-tertiary">Created {formatDay(card.createdAt)} · changed {formatDay(card.updatedAt)}{card.completedAt ? ` · done ${formatDay(card.completedAt)}` : ""}</p>
    </main>
  );
}

function EditableTitle({ value, onSave }: { value: string; onSave: (value: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <Input
      className="min-w-0 flex-1"
      fieldClassName="bg-transparent"
      inputClassName="text-title-3-semibold"
      value={draft}
      aria-label="Title"
      onChange={setDraft}
      onBlur={() => { if (draft.trim() && draft.trim() !== value) onSave(draft); else setDraft(value); }}
      onKeyDown={(event) => {
        if (event.key === "Enter") (event.target as HTMLInputElement).blur();
        if (event.key === "Escape") { setDraft(value); (event.target as HTMLInputElement).blur(); }
      }}
    />
  );
}

function Brief({ card, onSave }: { card: CardWithDecisions; onSave: (body: Record<string, unknown>) => void }) {
  const [editing, setEditing] = useState(!card.goal && !card.doneWhen.length && !card.statusNote && !card.nextStep);
  const [draft, setDraft] = useState({ goal: "", doneWhen: "", statusNote: "", nextStep: "" });
  useEffect(() => {
    setDraft({ goal: card.goal ?? "", doneWhen: card.doneWhen.join("\n"), statusNote: card.statusNote ?? "", nextStep: card.nextStep ?? "" });
  }, [card.goal, card.doneWhen, card.statusNote, card.nextStep]);

  if (editing) {
    return (
      <Panel title="The card">
        <form className="grid gap-3" onSubmit={(event) => {
          event.preventDefault();
          onSave({ goal: draft.goal || null, doneWhen: draft.doneWhen.split("\n"), statusNote: draft.statusNote || null, nextStep: draft.nextStep || null });
          setEditing(false);
        }}>
          <Textarea label="Goal" hint="What it is for, 1–3 sentences" rows={2} autoResize value={draft.goal} onChange={(goal) => setDraft({ ...draft, goal })} />
          <Textarea label="Done when" hint="One checkable line each" rows={4} autoResize value={draft.doneWhen} onChange={(doneWhen) => setDraft({ ...draft, doneWhen })} />
          <div className="grid gap-3 sm:grid-cols-2">
            <Textarea label="Status" hint="Where it stands now" rows={3} autoResize value={draft.statusNote} onChange={(statusNote) => setDraft({ ...draft, statusNote })} />
            <Textarea label="Next step" rows={3} autoResize value={draft.nextStep} onChange={(nextStep) => setDraft({ ...draft, nextStep })} />
          </div>
          <FormActions onCancel={() => setEditing(false)} />
        </form>
      </Panel>
    );
  }

  return (
    <Panel title="The card" action={<EditButton label="Edit the card" onPress={() => setEditing(true)} />}>
      <div className="grid gap-4">
        {card.goal ? <section className="grid gap-1"><SectionLabel>Goal</SectionLabel><p className="text-headline-regular whitespace-pre-wrap text-text-primary">{card.goal}</p></section> : null}
        {card.doneWhen.length ? (
          <section className="grid gap-1.5">
            <SectionLabel>Done when</SectionLabel>
            <ul className="grid gap-1.5">
              {card.doneWhen.map((line) => {
                const Mark = card.status === "done" ? RiCheckLine : RiCheckboxBlankCircleLine;
                return <li key={line} className="flex gap-2 text-body-regular text-text-primary"><Mark size={14} aria-hidden="true" className="mt-0.75 shrink-0 text-foreground-icon-tertiary" /><span>{line}</span></li>;
              })}
            </ul>
          </section>
        ) : null}
        {card.statusNote || card.nextStep ? (
          <div className="grid gap-4 border-t border-separator-border pt-4 sm:grid-cols-2">
            {card.statusNote ? <section className="grid content-start gap-1"><SectionLabel>Status</SectionLabel><p className="text-body-regular whitespace-pre-wrap text-text-primary">{card.statusNote}</p></section> : null}
            {card.nextStep ? <section className="grid content-start gap-1"><SectionLabel>Next step</SectionLabel><p className="text-body-regular whitespace-pre-wrap text-text-primary">{card.nextStep}</p></section> : null}
          </div>
        ) : null}
      </div>
    </Panel>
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

function Decisions({ boardId, card, conversations, onSave, onWithdraw }: { boardId: string; card: CardWithDecisions; conversations: Record<string, DecisionLink>; onSave: (body: Record<string, unknown>) => void; onWithdraw: (id: string) => void }) {
  const [editing, setEditing] = useState<Decision | "new" | null>(null);
  return (
    <Panel
      title={`Decisions${card.decisions.length ? ` · ${card.decisions.length}` : ""}`}
      action={<Button variant="secondary" size="small" leadingIcon={RiAddLine} onClick={() => setEditing("new")}>Add decision</Button>}
    >
      {editing === "new" ? <DecisionForm onCancel={() => setEditing(null)} onSave={(body) => { onSave({ ...body, by: "owner" }); setEditing(null); }} /> : null}
      {!card.decisions.length && editing !== "new" ? <Empty>Nothing decided yet. A decision records what was chosen, why, and what was set aside.</Empty> : null}
      <ol className="grid gap-4">
        {card.decisions.map((decision, index) => editing !== "new" && editing?.id === decision.id ? (
          <li key={decision.id}><DecisionForm decision={decision} onCancel={() => setEditing(null)} onSave={(body) => { onSave({ ...body, decisionId: decision.id }); setEditing(null); }} /></li>
        ) : (
          <li key={decision.id} className="group grid grid-cols-[24px_1fr] gap-2.5">
            <span className={cx(
              "grid size-6 place-items-center rounded-full border text-caption-2-semibold",
              decision.by === "owner" ? "border-accent-500/50 bg-accent-500/15 text-accent-400" : "border-border-button-default text-text-secondary",
            )}>{index + 1}</span>
            <div className="min-w-0">
              <p className="flex items-center gap-2.5 text-caption-1-regular text-text-secondary">
                <span className={cx("inline-flex items-center gap-1 text-caption-1-semibold", decision.by === "owner" ? "text-accent-400" : "text-text-primary")}>
                  {decision.by === "owner" ? <RiUserLine size={12} aria-hidden="true" /> : <RiRobot2Line size={12} aria-hidden="true" />}
                  {decision.by === "owner" ? "You decided" : "Agent decided"}
                </span>
                <time dateTime={decision.at}>{formatDay(decision.at)}</time>
                <span className="ms-auto flex opacity-0 transition-opacity duration-150 group-focus-within:opacity-100 group-hover:opacity-100 pointer-coarse:opacity-100">
                  <LinkButton variant="secondary" size="xs" leadingIcon={RiPencilLine} aria-label="Edit decision" onClick={() => setEditing(decision)} />
                  <ModalTrigger>
                    <Button variant="secondary" size="xs" iconOnly leadingIcon={RiCloseLine} aria-label="Withdraw decision" />
                    <AlertDialog title="Withdraw this decision?" description="It leaves the card's record." confirmLabel="Withdraw" onConfirm={() => onWithdraw(decision.id)} />
                  </ModalTrigger>
                </span>
              </p>
              <p className="mt-1 text-body-regular whitespace-pre-wrap text-text-primary">{decision.text}</p>
              {decision.rejected ? <p className="mt-1.5 rounded-lg bg-background-primary-default px-2.5 py-1.5 text-body-2-regular text-text-secondary"><b className="text-body-2-semibold text-text-primary">Set aside:</b> {decision.rejected}</p> : null}
              {decision.commits.length || conversations[decision.id] ? (
                <p className="mt-2 flex flex-wrap items-center gap-1.5">
                  {conversations[decision.id] ? <ConversationButton link={conversations[decision.id]!} reference={`boardchief:${boardId}/${card.id}#${decision.id}`} /> : null}
                  {[...new Set([...decision.commits, ...(conversations[decision.id]?.commits ?? [])])].map((commit) => <Chip key={commit} variant="caption" color="soft" className="gap-1 font-mono"><RiGitCommitLine size={12} aria-hidden="true" />{commit.slice(0, 7)}</Chip>)}
                </p>
              ) : null}
            </div>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

function DecisionForm({ decision, onSave, onCancel }: { decision?: Decision; onSave: (body: Record<string, unknown>) => void; onCancel: () => void }) {
  const [text, setText] = useState(decision?.text ?? "");
  const [rejected, setRejected] = useState(decision?.rejected ?? "");
  return (
    <form className="mb-4 grid gap-3" onSubmit={(event) => { event.preventDefault(); if (text.trim()) onSave({ text, rejected: rejected.trim() || null }); }}>
      <Textarea label="What was decided, and why" rows={3} autoResize autoFocus value={text} onChange={setText} />
      <Textarea label="Set aside" hint="Optional: what else was considered and why not" rows={2} autoResize value={rejected} onChange={setRejected} />
      <FormActions onCancel={onCancel} disabled={!text.trim()} />
    </form>
  );
}

function Details({ value, onSave }: { value: string; onSave: (value: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <Panel title="Details" action={editing ? null : <EditButton label="Edit details" onPress={() => setEditing(true)} />}>
      {editing ? (
        <form className="grid gap-3" onSubmit={(event) => { event.preventDefault(); onSave(draft); setEditing(false); }}>
          <Textarea aria-label="Details" rows={14} autoFocus inputClassName="font-mono text-body-2-regular" value={draft} onChange={setDraft} />
          <FormActions onCancel={() => { setDraft(value); setEditing(false); }} />
        </form>
      ) : value.trim() ? <div className="text-body-regular whitespace-pre-wrap wrap-anywhere text-text-primary">{value}</div> : <Empty>No details. Measurements, links and longer notes go here.</Empty>}
    </Panel>
  );
}
