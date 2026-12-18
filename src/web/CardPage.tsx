import { useEffect, useState, type ReactNode } from "react";
import { Link, useNavigate } from "react-router";
import { STATUS_LABELS, STATUSES, type CardWithDecisions, type Decision, type Status } from "../core/model.ts";
import { boardPath, cardApi, send, useCard } from "./api.ts";
import { Button } from "@/components/base/buttons/button";
import { LinkButton } from "@/components/base/buttons/link-button";
import { RiAddLine, RiArrowLeftLine, RiCheckLine, RiCheckboxBlankCircleLine, RiCloseLine, RiDeleteBinLine, RiGitCommitLine, RiPencilLine, RiRobot2Line, RiUserLine } from "@remixicon/react";
import { AlertDialog, ModalTrigger } from "@/components/base/modal/modal";
import { Select, SelectItem } from "@/components/base/select/select";
import { ReviewPanel } from "./ReviewPanel.tsx";
import { swipeviewPath } from "./review.ts";

function formatDay(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric", year: new Date(iso).getFullYear() === new Date().getFullYear() ? undefined : "numeric" });
}

export function CardPage({ boardId, cardId }: { boardId: string; cardId: string }) {
  const { card, error, reload } = useCard(boardId, cardId);
  const navigate = useNavigate();
  const [problem, setProblem] = useState<string | null>(null);

  async function act(work: () => Promise<unknown>) {
    try {
      await work();
      setProblem(null);
      reload();
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : String(failure));
    }
  }

  const back = () => (window.history.state?.idx > 0 ? navigate(-1) : navigate(boardPath(boardId)));

  if (error) return <main className="page-message"><p>{error}</p><Link to={boardPath(boardId)}>Back to the board</Link></main>;
  if (!card) return <main className="page-message"><p>Loading the card…</p></main>;

  const patch = (body: Record<string, unknown>) => act(() => send(cardApi(boardId, cardId), "PATCH", body));

  return (
    <main className="card-page">
      <header className="card-page-header">
        <Button variant="secondary" size="small" iconOnly leadingIcon={RiArrowLeftLine} aria-label="Back to the board" onClick={back} />
        <EditableTitle value={card.title} onSave={(title) => patch({ title })} />
        <Select aria-label="Column" size="sm" className={`status-select is-${card.status}`} value={card.status} onChange={(key) => act(() => send(cardApi(boardId, cardId, "/move"), "POST", { status: key as Status }))}>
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
      {problem ? <p className="board-problem" role="alert">{problem}<button type="button" onClick={() => setProblem(null)}>Dismiss</button></p> : null}

      <ReviewPanel card={card} deckPath={swipeviewPath(boardId)} onRespond={(verdict, draft) => act(() => send(cardApi(boardId, cardId, "/review/respond"), "POST", { verdict, answers: draft.answers, checks: draft.checks, comment: draft.comment.trim() || null }))} />
      <Brief card={card} onSave={patch} />
      <Decisions card={card} onSave={(body) => act(() => send(cardApi(boardId, cardId, "/decisions"), "POST", body))} onWithdraw={(id) => act(() => send(cardApi(boardId, cardId, `/decisions/${id}`), "DELETE"))} />
      <Details value={card.details} onSave={(details) => patch({ details })} />
      <p className="card-dates">Created {formatDay(card.createdAt)} · changed {formatDay(card.updatedAt)}{card.completedAt ? ` · done ${formatDay(card.completedAt)}` : ""}</p>
    </main>
  );
}

function EditableTitle({ value, onSave }: { value: string; onSave: (value: string) => void }) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <input
      className="card-title-input"
      value={draft}
      aria-label="Title"
      onChange={(event) => setDraft(event.target.value)}
      onBlur={() => { if (draft.trim() && draft.trim() !== value) onSave(draft); else setDraft(value); }}
      onKeyDown={(event) => { if (event.key === "Enter") event.currentTarget.blur(); if (event.key === "Escape") { setDraft(value); event.currentTarget.blur(); } }}
    />
  );
}

function Panel({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section className="panel">
      <header className="panel-header"><h2>{title}</h2>{action}</header>
      {children}
    </section>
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
        <form className="brief-form" onSubmit={(event) => {
          event.preventDefault();
          onSave({ goal: draft.goal || null, doneWhen: draft.doneWhen.split("\n"), statusNote: draft.statusNote || null, nextStep: draft.nextStep || null });
          setEditing(false);
        }}>
          <label>Goal <small>what it is for, 1–3 sentences</small></label>
          <textarea rows={2} value={draft.goal} onChange={(event) => setDraft({ ...draft, goal: event.target.value })} />
          <label>Done when <small>one checkable line each</small></label>
          <textarea rows={4} value={draft.doneWhen} onChange={(event) => setDraft({ ...draft, doneWhen: event.target.value })} />
          <div className="brief-pair">
            <div>
              <label>Status <small>where it stands now</small></label>
              <textarea rows={3} value={draft.statusNote} onChange={(event) => setDraft({ ...draft, statusNote: event.target.value })} />
            </div>
            <div>
              <label>Next step</label>
              <textarea rows={3} value={draft.nextStep} onChange={(event) => setDraft({ ...draft, nextStep: event.target.value })} />
            </div>
          </div>
          <div className="form-actions">
            <Button type="submit" size="small">Save</Button>
            <LinkButton variant="secondary" size="small" className="px-2" onClick={() => setEditing(false)}>Cancel</LinkButton>
          </div>
        </form>
      </Panel>
    );
  }

  return (
    <Panel title="The card" action={<LinkButton variant="secondary" size="small" leadingIcon={RiPencilLine} aria-label="Edit the card" onClick={() => setEditing(true)} />}>
      <div className="brief">
        {card.goal ? <section><h3>Goal</h3><p className="brief-goal">{card.goal}</p></section> : null}
        {card.doneWhen.length ? (
          <section>
            <h3>Done when</h3>
            <ul className="done-when">
              {card.doneWhen.map((line) => <li key={line}>{card.status === "done" ? <RiCheckLine size={14} aria-hidden="true" /> : <RiCheckboxBlankCircleLine size={14} aria-hidden="true" />}<span>{line}</span></li>)}
            </ul>
          </section>
        ) : null}
        {card.statusNote || card.nextStep ? (
          <div className="brief-now">
            {card.statusNote ? <section><h3>Status</h3><p>{card.statusNote}</p></section> : null}
            {card.nextStep ? <section><h3>Next step</h3><p>{card.nextStep}</p></section> : null}
          </div>
        ) : null}
      </div>
    </Panel>
  );
}

function Decisions({ card, onSave, onWithdraw }: { card: CardWithDecisions; onSave: (body: Record<string, unknown>) => void; onWithdraw: (id: string) => void }) {
  const [editing, setEditing] = useState<Decision | "new" | null>(null);
  return (
    <Panel
      title={`Decisions${card.decisions.length ? ` · ${card.decisions.length}` : ""}`}
      action={<Button variant="secondary" size="small" leadingIcon={RiAddLine} onClick={() => setEditing("new")}>Add decision</Button>}
    >
      {editing === "new" ? <DecisionForm onCancel={() => setEditing(null)} onSave={(body) => { onSave({ ...body, by: "owner" }); setEditing(null); }} /> : null}
      {!card.decisions.length && editing !== "new" ? <p className="panel-empty">Nothing decided yet. A decision records what was chosen, why, and what was set aside.</p> : null}
      <ol className="decisions">
        {card.decisions.map((decision, index) => editing !== "new" && editing?.id === decision.id ? (
          <li key={decision.id}><DecisionForm decision={decision} onCancel={() => setEditing(null)} onSave={(body) => { onSave({ ...body, decisionId: decision.id }); setEditing(null); }} /></li>
        ) : (
          <li key={decision.id} className={`decision by-${decision.by}`}>
            <span className="decision-number">{index + 1}</span>
            <div className="decision-body">
              <p className="decision-meta">
                <span className="decision-author">{decision.by === "owner" ? <RiUserLine size={12} aria-hidden="true" /> : <RiRobot2Line size={12} aria-hidden="true" />}{decision.by === "owner" ? "You decided" : "Agent decided"}</span>
                <time dateTime={decision.at}>{formatDay(decision.at)}</time>
                <span className="decision-tools">
                  <LinkButton variant="secondary" size="xs" leadingIcon={RiPencilLine} aria-label="Edit decision" onClick={() => setEditing(decision)} />
                  <LinkButton variant="secondary" size="xs" leadingIcon={RiCloseLine} aria-label="Withdraw decision" onClick={() => { if (window.confirm("Withdraw this decision?")) onWithdraw(decision.id); }} />
                </span>
              </p>
              <p className="decision-text">{decision.text}</p>
              {decision.rejected ? <p className="decision-rejected"><b>Set aside:</b> {decision.rejected}</p> : null}
              {decision.commits.length ? (
                <p className="decision-commits">{decision.commits.map((commit) => <code key={commit}><RiGitCommitLine size={12} aria-hidden="true" />{commit.slice(0, 7)}</code>)}</p>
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
    <form className="decision-form" onSubmit={(event) => { event.preventDefault(); if (text.trim()) onSave({ text, rejected: rejected.trim() || null }); }}>
      <label>What was decided, and why</label>
      <textarea rows={3} value={text} autoFocus onChange={(event) => setText(event.target.value)} />
      <label>Set aside <small>optional: what else was considered and why not</small></label>
      <textarea rows={2} value={rejected} onChange={(event) => setRejected(event.target.value)} />
      <div className="form-actions">
        <Button type="submit" size="small" disabled={!text.trim()}>Save</Button>
        <LinkButton variant="secondary" size="small" className="px-2" onClick={onCancel}>Cancel</LinkButton>
      </div>
    </form>
  );
}

function Details({ value, onSave }: { value: string; onSave: (value: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  return (
    <Panel title="Details" action={editing ? null : <LinkButton variant="secondary" size="small" leadingIcon={RiPencilLine} aria-label="Edit details" onClick={() => setEditing(true)} />}>
      {editing ? (
        <form onSubmit={(event) => { event.preventDefault(); onSave(draft); setEditing(false); }}>
          <textarea className="details-editor" rows={14} value={draft} autoFocus onChange={(event) => setDraft(event.target.value)} />
          <div className="form-actions">
            <Button type="submit" size="small">Save</Button>
            <LinkButton variant="secondary" size="small" className="px-2" onClick={() => { setDraft(value); setEditing(false); }}>Cancel</LinkButton>
          </div>
        </form>
      ) : value.trim() ? <div className="details-text">{value}</div> : <p className="panel-empty">No details. Measurements, links and longer notes go here.</p>}
    </Panel>
  );
}
