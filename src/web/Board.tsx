import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type DragEndEvent,
  type DragOverEvent,
  type DragStartEvent,
} from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useNavigate } from "react-router";
import { STATUS_LABELS, STATUSES, type Card, type Status } from "../core/model.ts";
import { cardApi, cardPath, send, useBoard, type BoardData } from "./api.ts";
import { Chip } from "@/components/base/badges/chip";
import { Counter } from "@/components/base/badges/counter";
import { Button } from "@/components/base/buttons/button";
import { LinkButton } from "@/components/base/buttons/link-button";
import { Select, SelectItem } from "@/components/base/select/select";
import { RiAddLine, RiArchiveLine, RiArrowDownSLine, RiArrowRightSLine, RiArrowUpDownLine, RiErrorWarningLine, RiStackLine, RiUserLine } from "@remixicon/react";
import { SWIPEVIEW, swipeviewPath, waitsOnOwner } from "./review.ts";
import { SORTS, sortCards, storedSort, storeSort, type SortKey } from "./sorting.ts";

const BOARD_STATUSES = STATUSES.filter((status) => status !== "archived");
type Columns = Record<Status, string[]>;

function columnsOf(cards: Card[], sort: SortKey): Columns {
  const columns = Object.fromEntries(STATUSES.map((status) => [status, [] as string[]])) as Columns;
  for (const card of sortCards(cards, sort)) columns[card.status].push(card.id);
  return columns;
}

function columnOf(columns: Columns, id: string): Status | null {
  if (id.startsWith("column:")) return id.slice(7) as Status;
  return STATUSES.find((status) => columns[status].includes(id)) ?? null;
}

export function BoardPage({ boardId }: { boardId: string }) {
  const { data, error, reload, setData } = useBoard(boardId);
  const [sort, setSort] = useState<SortKey>(() => storedSort(boardId));
  const [showArchived, setShowArchived] = useState(false);
  const navigate = useNavigate();
  const [composerIn, setComposerIn] = useState<Status | null>(null);
  const [folded, setFolded] = useState<Partial<Record<Status, boolean>>>(() => JSON.parse(localStorage.getItem(`boardchief:folded:${boardId}`) ?? "{}"));
  const [dragColumns, setDragColumns] = useState<Columns | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);

  useEffect(() => { storeSort(boardId, sort); }, [boardId, sort]);
  useEffect(() => { localStorage.setItem(`boardchief:folded:${boardId}`, JSON.stringify(folded)); }, [boardId, folded]);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, [contenteditable]")) return;
      if (event.key === "n" && !event.metaKey && !event.ctrlKey && !event.altKey) {
        event.preventDefault();
        setComposerIn("backlog");
      }
      if (event.key === "r" && !event.metaKey && !event.ctrlKey && !event.altKey && document.querySelector(".review-button")) {
        event.preventDefault();
        navigate(swipeviewPath(boardId));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [boardId, navigate]);

  const cards = data?.cards ?? [];
  const byId = useMemo(() => new Map(cards.map((card) => [card.id, card])), [cards]);
  const columns = useMemo(() => dragColumns ?? columnsOf(cards, sort), [cards, dragColumns, sort]);
  const statuses = showArchived ? STATUSES : BOARD_STATUSES;
  const waiting = cards.filter(waitsOnOwner).length;

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function onDragStart(event: DragStartEvent) {
    setActiveId(String(event.active.id));
    setDragColumns(columnsOf(cards, sort));
  }

  function onDragOver(event: DragOverEvent) {
    const id = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    if (!overId) return;
    setDragColumns((current) => {
      if (!current) return current;
      const from = columnOf(current, id);
      const to = columnOf(current, overId);
      if (!from || !to || from === to) return current;
      const target = current[to].filter((entry) => entry !== id);
      const index = overId.startsWith("column:") ? target.length : Math.max(0, target.indexOf(overId));
      target.splice(index, 0, id);
      return { ...current, [from]: current[from].filter((entry) => entry !== id), [to]: target };
    });
  }

  async function onDragEnd(event: DragEndEvent) {
    const id = String(event.active.id);
    const overId = event.over ? String(event.over.id) : null;
    const current = dragColumns;
    const card = byId.get(id);
    setActiveId(null);
    if (!current || !card || !overId) {
      setDragColumns(null);
      return;
    }
    const status = columnOf(current, id)!;
    let ids = current[status];
    if (sort === "manual" && overId !== id && ids.includes(overId)) ids = arrayMove(ids, ids.indexOf(id), ids.indexOf(overId));
    const index = ids.indexOf(id);
    const afterId = index > 0 ? ids[index - 1]! : null;
    const originalIds = columnsOf(cards, "manual")[card.status];
    const originalAfter = originalIds[originalIds.indexOf(id) - 1] ?? null;
    // Another sort is only a view: a drop there changes the column, never the manual order.
    const move = sort === "manual" ? { status, afterId } : { status, position: "top" as const };
    setDragColumns(null);
    if (status === card.status && (sort !== "manual" || afterId === originalAfter)) return;
    if (data) setData(optimisticMove(data, id, status, sort === "manual" ? ids : null));
    try {
      await send(cardApi(boardId, id, "/move"), "POST", move);
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : String(failure));
    }
    reload();
  }

  if (error) return <main className="page-message"><p>{error}</p><Link to="/">All boards</Link></main>;
  if (!data) return <main className="page-message"><p>Loading the board…</p></main>;

  const archivedCount = cards.filter((card) => card.status === "archived").length;
  const active = activeId ? byId.get(activeId) : null;

  return (
    <main className="board-page">
      <header className="board-header">
        <Link to="/" className="board-home" aria-label="All boards">BoardChief</Link>
        <h1>{data.board.title}</h1>
        <div className="board-tools">
          <Select aria-label="Sort cards" size="sm" value={sort} onChange={(key) => setSort(key as SortKey)} renderValue={() => <span className="inline-flex items-center gap-1.5"><RiArrowUpDownLine size={14} aria-hidden="true" className="text-foreground-icon-secondary" />{SORTS[sort].label}</span>}>
            {(Object.keys(SORTS) as SortKey[]).map((key) => <SelectItem key={key} id={key} textValue={SORTS[key].label}>{SORTS[key].label}</SelectItem>)}
          </Select>
          {waiting ? (
            <Button variant="secondary" size="small" leadingIcon={RiStackLine} className="review-button" title="Review what waits on you, one swipe at a time (R)" onClick={() => navigate(swipeviewPath(boardId))}>
              {SWIPEVIEW}<Counter className="ms-1.5">{waiting}</Counter>
            </Button>
          ) : null}
          {archivedCount ? (
            <Button variant="secondary" size="small" leadingIcon={RiArchiveLine} className={showArchived ? "ring-1 ring-border-focus-ring" : undefined} aria-pressed={showArchived} onClick={() => setShowArchived((value) => !value)}>
              Archived<Counter className="ms-1.5">{archivedCount}</Counter>
            </Button>
          ) : null}
          <Button variant="primary" size="small" leadingIcon={RiAddLine} title="New card (N)" onClick={() => setComposerIn("backlog")}>
            New card
          </Button>
        </div>
      </header>
      {problem ? <p className="board-problem" role="alert">{problem}<button type="button" onClick={() => setProblem(null)}>Dismiss</button></p> : null}
      <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => { setActiveId(null); setDragColumns(null); }}>
        <div className="board-columns" style={{ ["--columns" as string]: statuses.length }}>
          {statuses.map((status) => (
            <Column
              key={status}
              boardId={boardId}
              status={status}
              cards={columns[status].flatMap((id) => byId.get(id) ?? [])}
              byId={byId}
              manual={sort === "manual"}
              folded={folded[status] === true}
              onToggleFold={() => setFolded((value) => ({ ...value, [status]: !value[status] }))}
              composing={composerIn === status}
              onCompose={() => setComposerIn(status)}
              onCloseComposer={() => setComposerIn(null)}
              onCreated={reload}
            />
          ))}
        </div>
        <DragOverlay>{active ? <CardTile card={active} boardId={boardId} group={active.groupId ? byId.get(active.groupId) ?? null : null} lifted /> : null}</DragOverlay>
      </DndContext>
    </main>
  );
}

function optimisticMove(data: BoardData, id: string, status: Status, orderedIds: string[] | null): BoardData {
  const cards = data.cards.map((card) => (card.id === id ? { ...card, status } : card));
  if (!orderedIds) return { ...data, cards };
  // Spread temporary ranks so the column shows the dropped order until the server answers.
  const position = new Map(orderedIds.map((entry, index) => [entry, index]));
  return {
    ...data,
    cards: cards.map((card) => (position.has(card.id) ? { ...card, rank: `~${String(position.get(card.id)).padStart(6, "0")}` } : card)),
  };
}

function Column({ boardId, status, cards, byId, manual, folded, onToggleFold, composing, onCompose, onCloseComposer, onCreated }: {
  boardId: string;
  status: Status;
  cards: Card[];
  byId: Map<string, Card>;
  manual: boolean;
  folded: boolean;
  onToggleFold: () => void;
  composing: boolean;
  onCompose: () => void;
  onCloseComposer: () => void;
  onCreated: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `column:${status}` });
  return (
    <section className={`column ${folded ? "is-folded" : ""} ${isOver ? "is-over" : ""}`} data-status={status} aria-label={STATUS_LABELS[status]}>
      <header className="column-header">
        {/* Folding helps only on a phone, where columns stack; on a wide screen every column is in view. */}
        <button type="button" className="icon-button column-fold" aria-expanded={!folded} aria-label={`${folded ? "Show" : "Hide"} ${STATUS_LABELS[status]}`} onClick={onToggleFold}>
          {folded ? <RiArrowRightSLine size={15} /> : <RiArrowDownSLine size={15} />}
        </button>
        <h2>{STATUS_LABELS[status]}</h2>
        <span className="column-count">{cards.length}</span>
        <button type="button" className="icon-button column-add" aria-label={`New card in ${STATUS_LABELS[status]}`} title={`New card in ${STATUS_LABELS[status]}`} onClick={onCompose}>
          <RiAddLine size={15} />
        </button>
      </header>
      <div className="column-body" ref={setNodeRef}>
        {composing ? <Composer boardId={boardId} status={status} onClose={onCloseComposer} onCreated={onCreated} /> : null}
        <SortableContext items={cards.map((card) => card.id)} strategy={verticalListSortingStrategy} disabled={{ draggable: false, droppable: !manual }}>
          <ol className="card-list">
            {cards.map((card) => (
              <SortableTile key={card.id} card={card} boardId={boardId} group={card.groupId ? byId.get(card.groupId) ?? null : null} />
            ))}
          </ol>
        </SortableContext>
        {!cards.length && !composing ? <button type="button" className="column-empty" onClick={onCompose}>Add a card</button> : null}
      </div>
    </section>
  );
}

function Composer({ boardId, status, onClose, onCreated }: { boardId: string; status: Status; onClose: () => void; onCreated: () => void }) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const navigate = useNavigate();
  useEffect(() => { input.current?.focus(); }, []);

  async function create(open: boolean) {
    const clean = title.trim();
    if (!clean || busy) return;
    setBusy(true);
    try {
      const { card } = await send<{ card: Card }>(`/boards/${encodeURIComponent(boardId)}/cards`, "POST", { title: clean, status, position: "top" });
      setTitle("");
      setProblem(null);
      onCreated();
      if (open) navigate(cardPath(boardId, card.id));
      else input.current?.focus();
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="composer" onSubmit={(event) => { event.preventDefault(); void create(false); }}>
      <textarea
        ref={input}
        rows={2}
        value={title}
        placeholder="What needs doing?"
        aria-label={`New card title in ${STATUS_LABELS[status]}`}
        onChange={(event) => setTitle(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void create(event.metaKey || event.ctrlKey);
          }
        }}
      />
      {problem ? <p className="composer-problem" role="alert">{problem}</p> : null}
      <div className="composer-actions">
        <Button type="submit" size="small" disabled={!title.trim() || busy}>Add</Button>
        <LinkButton variant="secondary" size="small" className="px-2" disabled={!title.trim() || busy} onClick={() => void create(true)}>Add and open</LinkButton>
        <LinkButton variant="secondary" size="small" className="px-2" onClick={onClose}>Cancel</LinkButton>
        <small className="composer-hint">Enter adds · Ctrl+Enter opens · Esc closes</small>
      </div>
    </form>
  );
}

function SortableTile({ card, boardId, group }: { card: Card; boardId: string; group: Card | null }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: card.id });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={isDragging ? "is-dragging" : ""} {...attributes} {...listeners}>
      <CardTile card={card} boardId={boardId} group={group} />
    </li>
  );
}

function CardTile({ card, boardId, group, lifted = false }: { card: Card; boardId: string; group: Card | null; lifted?: boolean }) {
  const yourTurn = card.status === "review" && card.review?.waitingOn === "owner";
  return (
    <Link to={cardPath(boardId, card.id)} className={`card-tile ${lifted ? "is-lifted" : ""} ${card.isGroup ? "is-group" : ""}`} draggable={false}>
      {group ? <span className="card-group"><RiStackLine size={11} aria-hidden="true" />{group.title}</span> : null}
      <span className="card-title">{card.isGroup ? <RiStackLine size={13} aria-hidden="true" /> : null}{card.title}</span>
      {card.nextStep ? <span className="card-next">{card.nextStep}</span> : null}
      {yourTurn || card.blockedBy || card.tags.length ? (
        <span className="card-badges">
          {yourTurn ? <Chip variant="caption" color="yellow" className="gap-1"><RiUserLine size={12} aria-hidden="true" />Your turn</Chip> : null}
          {card.blockedBy ? <Chip variant="caption" color="rose" className="gap-1"><RiErrorWarningLine size={12} aria-hidden="true" />Blocked</Chip> : null}
          {card.tags.slice(0, 3).map((tag) => <Chip key={tag} variant="caption" color="neutral">{tag}</Chip>)}
        </span>
      ) : null}
    </Link>
  );
}
