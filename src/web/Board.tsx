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
import { ThemeToggle } from "@/components/application/theme/theme-toggle";
import { Kbd } from "@/components/base/kbd/kbd";
import { Textarea } from "@/components/base/textarea/textarea";
import { ScrollFade, useScrollFade } from "@/components/foundations/scroll-fade/scroll-fade";
import { cx } from "@/utils/cx";
import { PageMessage, reportProblem, useShortcuts } from "./ui.tsx";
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

  useEffect(() => { storeSort(boardId, sort); }, [boardId, sort]);
  useEffect(() => { localStorage.setItem(`boardchief:folded:${boardId}`, JSON.stringify(folded)); }, [boardId, folded]);
  useShortcuts((event) => {
    if (event.key === "n") { setComposerIn("backlog"); return true; }
    if (event.key === "r" && waiting) { navigate(swipeviewPath(boardId)); return true; }
    return false;
  });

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
      reportProblem(failure, "The card did not move");
    }
    reload();
  }

  if (error) return <PageMessage back={{ to: "/?all", label: "All boards" }}>{error}</PageMessage>;
  if (!data) return <PageMessage>Loading the board…</PageMessage>;

  const archivedCount = cards.filter((card) => card.status === "archived").length;
  const active = activeId ? byId.get(activeId) : null;

  return (
    <main className="flex h-dvh flex-col max-md:h-auto max-md:min-h-dvh">
      <header className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <Link to="/?all" className="rounded-sm text-body-semibold text-text-tertiary outline-none hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring" aria-label="All boards">BoardChief</Link>
        <h1 className="min-w-0 truncate text-title-3-semibold text-text-primary">{data.board.title}</h1>
        <div className="flex flex-wrap items-center gap-2 max-md:order-last max-md:w-full md:ms-auto">
          <Select aria-label="Sort cards" size="sm" value={sort} onChange={(key) => setSort(key as SortKey)} renderValue={() => <span className="inline-flex items-center gap-1.5"><RiArrowUpDownLine size={14} aria-hidden="true" className="text-foreground-icon-secondary" />{SORTS[sort].label}</span>}>
            {(Object.keys(SORTS) as SortKey[]).map((key) => <SelectItem key={key} id={key} textValue={SORTS[key].label}>{SORTS[key].label}</SelectItem>)}
          </Select>
          {waiting ? (
            <Button variant="secondary" size="small" leadingIcon={RiStackLine} title="Review what waits on you, one swipe at a time (R)" onClick={() => navigate(swipeviewPath(boardId))}>
              {SWIPEVIEW}<Counter color="primary" className="ms-1.5">{waiting}</Counter>
            </Button>
          ) : null}
          {archivedCount ? (
            <Button variant={showArchived ? "primary" : "secondary"} size="small" leadingIcon={RiArchiveLine} aria-pressed={showArchived} onClick={() => setShowArchived((value) => !value)}>
              Archived<Counter className="ms-1.5">{archivedCount}</Counter>
            </Button>
          ) : null}
          <Button variant="primary" size="small" leadingIcon={RiAddLine} className="max-md:ms-auto" title="New card (N)" onClick={() => setComposerIn("backlog")}>
            New card
          </Button>
        </div>
        <ThemeToggle appearance="segmented" size="small" className="max-md:ms-auto md:order-last" />
      </header>
      <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => { setActiveId(null); setDragColumns(null); }}>
        <div
          className="grid min-h-0 flex-1 gap-3 overflow-x-auto px-4 pb-4 max-md:flex max-md:flex-col max-md:overflow-visible max-md:px-2.5 max-md:pb-6"
          style={{ gridTemplateColumns: `repeat(${statuses.length}, minmax(260px, 1fr))` }}
        >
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
  const fade = useScrollFade();
  const label = STATUS_LABELS[status];
  return (
    <section
      className={cx("flex min-h-0 flex-col rounded-3xl border bg-background-secondary-default transition-colors duration-150", isOver ? "border-accent-500" : "border-border-button-default")}
      data-status={status}
      aria-label={label}
    >
      <header className="flex items-center gap-1.5 ps-4 pe-2 pt-3 pb-2 max-md:ps-2">
        {/* Folding helps only on a phone, where columns stack; on a wide screen every column is in view. */}
        <LinkButton variant="secondary" size="xs" className="md:hidden" leadingIcon={folded ? RiArrowRightSLine : RiArrowDownSLine} aria-expanded={!folded} aria-label={`${folded ? "Show" : "Hide"} ${label}`} onClick={onToggleFold} />
        <h2 className="text-caption-1-semibold uppercase text-text-secondary">{label}</h2>
        <Counter>{cards.length}</Counter>
        <LinkButton variant="secondary" size="xs" className="ms-auto" leadingIcon={RiAddLine} aria-label={`New card in ${label}`} title={`New card in ${label}`} onClick={onCompose} />
      </header>
      <div className={cx("relative flex min-h-0 flex-1 flex-col", folded && "max-md:hidden")}>
        <div ref={setNodeRef} onScroll={fade.onScroll} className="flex min-h-16 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-3 [scrollbar-color:var(--color-separator-border-strong)_transparent] [scrollbar-width:thin] max-md:overflow-visible">
          {composing ? <Composer boardId={boardId} status={status} onClose={onCloseComposer} onCreated={onCreated} /> : null}
          <SortableContext items={cards.map((card) => card.id)} strategy={verticalListSortingStrategy} disabled={{ draggable: false, droppable: !manual }}>
            <ol className="flex flex-col gap-2">
              {cards.map((card) => (
                <SortableTile key={card.id} card={card} boardId={boardId} group={card.groupId ? byId.get(card.groupId) ?? null : null} />
              ))}
            </ol>
          </SortableContext>
          {!cards.length && !composing ? (
            <button
              type="button"
              className="rounded-2xl border border-dashed border-border-button-default p-3 text-body-regular text-text-tertiary outline-none transition-colors duration-150 hover:border-border-button-hover hover:text-text-secondary focus-visible:ring-2 focus-visible:ring-border-focus-ring"
              onClick={onCompose}
            >
              Add a card
            </button>
          ) : null}
        </div>
        <ScrollFade progress={fade.progress} surfaceClassName="from-background-secondary-default" />
      </div>
    </section>
  );
}

function Composer({ boardId, status, onClose, onCreated }: { boardId: string; status: Status; onClose: () => void; onCreated: () => void }) {
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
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
      onCreated();
      if (open) navigate(cardPath(boardId, card.id));
      else input.current?.focus();
    } catch (failure) {
      reportProblem(failure, "The card was not added");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="grid gap-2 rounded-2xl border border-accent-500 bg-background-primary-default p-2" onSubmit={(event) => { event.preventDefault(); void create(false); }}>
      <Textarea
        ref={input}
        rows={2}
        autoResize
        maxRows={6}
        autoFocus
        value={title}
        placeholder="What needs doing?"
        aria-label={`New card title in ${STATUS_LABELS[status]}`}
        fieldClassName="bg-transparent p-1"
        onChange={setTitle}
        onKeyDown={(event) => {
          if (event.key === "Escape") onClose();
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault();
            void create(event.metaKey || event.ctrlKey);
          }
        }}
      />
      <div className="flex flex-wrap items-center gap-1">
        <Button type="submit" size="small" disabled={!title.trim() || busy}>Add</Button>
        <LinkButton variant="secondary" size="small" className="px-2" disabled={!title.trim() || busy} onClick={() => void create(true)}>Add and open</LinkButton>
        <LinkButton variant="secondary" size="small" className="px-2" onClick={onClose}>Cancel</LinkButton>
        <p className="flex w-full flex-wrap items-center gap-1 px-1 text-caption-1-regular text-text-tertiary">
          <Kbd>Enter</Kbd> adds · <Kbd>Ctrl Enter</Kbd> opens · <Kbd>Esc</Kbd> closes
        </p>
      </div>
    </form>
  );
}

function SortableTile({ card, boardId, group }: { card: Card; boardId: string; group: Card | null }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: card.id });
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={cx("touch-manipulation", isDragging && "opacity-35")} {...attributes} {...listeners}>
      <CardTile card={card} boardId={boardId} group={group} />
    </li>
  );
}

function CardTile({ card, boardId, group, lifted = false }: { card: Card; boardId: string; group: Card | null; lifted?: boolean }) {
  const yourTurn = card.status === "review" && card.review?.waitingOn === "owner";
  return (
    <Link
      to={cardPath(boardId, card.id)}
      draggable={false}
      className={cx(
        "flex cursor-grab flex-col gap-1 rounded-2xl border bg-background-primary-default px-3 py-2.5 select-none outline-none",
        "transition-[background-color,border-color] duration-150 hover:border-border-button-hover hover:bg-background-primary-hover",
        "focus-visible:ring-2 focus-visible:ring-border-focus-ring",
        card.isGroup ? "border-dashed border-border-button-default" : "border-separator-border",
        lifted && "rotate-1 cursor-grabbing shadow-lg",
      )}
    >
      {group ? <span className="inline-flex items-center gap-1 text-caption-2-medium text-text-tertiary"><RiStackLine size={11} aria-hidden="true" />{group.title}</span> : null}
      <span className="flex gap-1.5 text-body-medium wrap-anywhere text-text-primary">
        {card.isGroup ? <RiStackLine size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-foreground-icon-secondary" /> : null}
        {card.title}
      </span>
      {card.nextStep ? <span className="line-clamp-2 text-caption-1-regular text-text-secondary">{card.nextStep}</span> : null}
      {yourTurn || card.blockedBy || card.tags.length ? (
        <span className="mt-0.5 flex flex-wrap gap-1">
          {yourTurn ? <Chip variant="caption" color="yellow" className="gap-1"><RiUserLine size={12} aria-hidden="true" />Your turn</Chip> : null}
          {card.blockedBy ? <Chip variant="caption" color="rose" className="gap-1"><RiErrorWarningLine size={12} aria-hidden="true" />Blocked</Chip> : null}
          {card.tags.slice(0, 3).map((tag) => <Chip key={tag} variant="caption" color="neutral">{tag}</Chip>)}
        </span>
      ) : null}
    </Link>
  );
}
