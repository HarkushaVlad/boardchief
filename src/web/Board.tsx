import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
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
import { CARD_TYPE_ICONS, PageMessage, reportProblem, STATUS_ICONS, useShortcuts } from "./ui.tsx";
import { CARD_TYPE_LABELS, STATUS_LABELS, STATUSES, type Card, type Status } from "../core/model.ts";
import { cardApi, cardPath, DEMO, send, useBoard, type BoardData } from "./api.ts";
import { UnsortedButton } from "./Unsorted.tsx";
import { Chip } from "@/components/base/badges/chip";
import { Counter } from "@/components/base/badges/counter";
import { Button } from "@/components/base/buttons/button";
import { LinkButton } from "@/components/base/buttons/link-button";
import { Select, SelectItem } from "@/components/base/select/select";
import { RiAddLine, RiArchiveLine, RiArrowUpDownLine, RiContractLeftLine, RiErrorWarningLine, RiStackLine, RiUserLine } from "@remixicon/react";
import BorderGlow from "@/components/reactbits/border-glow";
import { SWIPEVIEW, swipeviewPath, waitsOnOwner } from "./review.ts";
import { SORTS, sortCards, storedSorts, storeSorts, type SortKey } from "./sorting.ts";
import { BrandMark } from "./BrandMark.tsx";

/** Archived comes first, folded to a narrow rail until opened, so it stays a place to drop cards. */
const BOARD_ORDER: Status[] = ["archived", ...STATUSES.filter((status) => status !== "archived")];
type Columns = Record<Status, string[]>;

type Sorts = Partial<Record<Status, SortKey>>;

const sortOf = (sorts: Sorts, status: Status): SortKey => sorts[status] ?? "manual";

function columnsOf(cards: Card[], sorts: Sorts): Columns {
  const columns = Object.fromEntries(STATUSES.map((status) => [status, [] as string[]])) as Columns;
  for (const status of STATUSES) columns[status] = sortCards(cards.filter((card) => card.status === status), sortOf(sorts, status)).map((card) => card.id);
  return columns;
}

function columnOf(columns: Columns, id: string): Status | null {
  if (id.startsWith("column:")) return id.slice(7) as Status;
  return STATUSES.find((status) => columns[status].includes(id)) ?? null;
}

export function BoardPage({ boardId }: { boardId: string }) {
  const { data, error, reload, setData } = useBoard(boardId);
  const [sorts, setSorts] = useState<Sorts>(() => storedSorts(boardId));
  const [showArchived, setShowArchived] = useState(() => localStorage.getItem(`boardchief:archive-open:${boardId}`) === "1");
  const navigate = useNavigate();
  const [composerIn, setComposerIn] = useState<Status | null>(null);
  const [folded, setFolded] = useState<Partial<Record<Status, boolean>>>(() => JSON.parse(localStorage.getItem(`boardchief:folded:${boardId}`) ?? "{}"));
  const [dragColumns, setDragColumns] = useState<Columns | null>(null);
  const [activeId, setActiveId] = useState<string | null>(null);

  useEffect(() => { storeSorts(boardId, sorts); }, [boardId, sorts]);
  useEffect(() => { localStorage.setItem(`boardchief:archive-open:${boardId}`, showArchived ? "1" : "0"); }, [boardId, showArchived]);
  useEffect(() => { localStorage.setItem(`boardchief:folded:${boardId}`, JSON.stringify(folded)); }, [boardId, folded]);
  useShortcuts((event) => {
    if (event.key === "n") { setComposerIn("backlog"); return true; }
    if (event.key === "r" && waiting) { navigate(swipeviewPath(boardId)); return true; }
    return false;
  });

  const cards = data?.cards ?? [];
  const byId = useMemo(() => new Map(cards.map((card) => [card.id, card])), [cards]);
  const columns = useMemo(() => dragColumns ?? columnsOf(cards, sorts), [cards, dragColumns, sorts]);
  const waiting = cards.filter(waitsOnOwner).length;

  const sensors = useSensors(
    // Mouse: a drag starts after 10px, so a click that slips a little still opens the card.
    useSensor(MouseSensor, { activationConstraint: { distance: 10 } }),
    // Touch: a press held still for 350ms lifts the card (with a buzz); moving sooner scrolls the page.
    useSensor(TouchSensor, { activationConstraint: { delay: 350, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  function onDragStart(event: DragStartEvent) {
    if (event.activatorEvent.type.startsWith("touch")) navigator.vibrate?.(30);
    setActiveId(String(event.active.id));
    setDragColumns(columnsOf(cards, sorts));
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
    const manual = sortOf(sorts, status) === "manual";
    let ids = current[status];
    if (overId !== id && ids.includes(overId)) ids = arrayMove(ids, ids.indexOf(id), ids.indexOf(overId));
    if (!manual) {
      // A drag in a column shown in another sort makes it manual, in the order on screen.
      const shown = columnsOf(cards, sorts)[status];
      setDragColumns(null);
      if (status === card.status && shown.join() === ids.join()) return;
      setSorts((value) => ({ ...value, [status]: "manual" }));
      if (data) setData(optimisticMove(data, id, status, ids));
      try {
        if (status !== card.status) await send(cardApi(boardId, id, "/move"), "POST", { status, position: "top" });
        await send(`/boards/${encodeURIComponent(boardId)}/columns/${status}/order`, "POST", { ids });
      } catch (failure) {
        reportProblem(failure, "The card did not move");
      }
      reload();
      return;
    }
    const index = ids.indexOf(id);
    const afterId = index > 0 ? ids[index - 1]! : null;
    const originalIds = columnsOf(cards, {})[card.status];
    const originalAfter = originalIds[originalIds.indexOf(id) - 1] ?? null;
    const move = { status, afterId };
    setDragColumns(null);
    if (status === card.status && afterId === originalAfter) return;
    if (data) setData(optimisticMove(data, id, status, ids));
    try {
      await send(cardApi(boardId, id, "/move"), "POST", move);
    } catch (failure) {
      reportProblem(failure, "The card did not move");
    }
    reload();
  }

  if (error) return <PageMessage back={{ to: "/?all", label: "All boards" }}>{error}</PageMessage>;
  if (!data) return <PageMessage loading>Loading the board…</PageMessage>;

  const active = activeId ? byId.get(activeId) : null;
  // The board's two main actions. On a wide screen they sit in the header; on a phone, in a bar
  // pinned to the bottom, full size and in reach of the thumb.
  const swipeview = (size: "small" | "medium", className?: string) => waiting ? (
    // React Bits' BorderGlow: a sweep when the board opens, and the edge nearest the pointer lights up.
    <BorderGlow className={className} animated backgroundColor="transparent" borderRadius={size === "small" ? 10 : 14} glowRadius={22} glowIntensity={1} edgeSensitivity={10} coneSpread={30} colors={["var(--color-accent-300)", "var(--color-accent-500)", "var(--color-accent-100)"]} glowColor="215 95 72">
      <Button variant="secondary" size={size} className="w-full justify-center" leadingIcon={RiStackLine} title="Go through what waits on you, one swipe at a time (R)" onClick={() => navigate(swipeviewPath(boardId))}>
        {SWIPEVIEW}<Counter color="primary" className="ms-1.5">{waiting}</Counter>
      </Button>
    </BorderGlow>
  ) : (
    // Nothing waits on the owner: the button stays in its place, quiet and inactive.
    <Button variant="secondary" size={size} className={cx("justify-center", className)} leadingIcon={RiStackLine} disabled title="Nothing waits on you">
      {SWIPEVIEW}
    </Button>
  );
  const newCard = (size: "small" | "medium", className?: string) => (
    <Button variant="primary" size={size} leadingIcon={RiAddLine} className={cx("justify-center", className)} title="New card (N)" onClick={() => setComposerIn("backlog")}>
      New card
    </Button>
  );

  return (
    <main className="flex h-dvh flex-col max-md:h-auto max-md:min-h-dvh max-md:pb-24">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-2 px-4 py-3">
        <Link
          to="/?all"
          aria-label="All boards"
          title="All boards"
          className="inline-flex shrink-0 items-center gap-2 rounded-lg p-1 text-text-primary outline-none transition-opacity duration-150 hover:opacity-75 focus-visible:ring-2 focus-visible:ring-border-focus-ring"
        >
          <BrandMark className="h-6 w-auto" />
          {DEMO ? <Chip variant="caption" color="gray">Demo</Chip> : null}
        </Link>
        <h1 className="min-w-0 truncate text-title-3-semibold text-text-primary">{data.board.title}</h1>
        <div className="ms-auto flex items-center gap-2 max-md:hidden">
          <UnsortedButton boardId={boardId} count={data.unsorted} size="small" />
          {swipeview("small")}
          {newCard("small")}
        </div>
        <ThemeToggle appearance="segmented" size="small" className="max-md:ms-auto md:order-last" />
      </header>
      <nav aria-label="Board actions" className="fixed inset-x-0 bottom-0 z-20 flex gap-2 border-t border-separator-border bg-background-full/90 px-3 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-md md:hidden">
        <UnsortedButton boardId={boardId} count={data.unsorted} size="medium" className="min-w-0 flex-1 justify-center" />
        {swipeview("medium", "min-w-0 flex-1")}
        {newCard("medium", "min-w-0 flex-1")}
      </nav>
      <DndContext sensors={sensors} collisionDetection={closestCorners} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => { setActiveId(null); setDragColumns(null); }}>
        <div
          className="grid min-h-0 flex-1 gap-3 overflow-x-auto px-4 pb-4 max-md:flex max-md:flex-col max-md:overflow-visible max-md:px-2.5 max-md:pb-6"
          style={{ gridTemplateColumns: `${showArchived ? "minmax(260px, 1fr)" : "auto"} repeat(${BOARD_ORDER.length - 1}, minmax(260px, 1fr))` }}
        >
          {BOARD_ORDER.map((status) => status === "archived" && !showArchived ? (
            <ArchiveRail key={status} count={columns.archived.length} onOpen={() => setShowArchived(true)} />
          ) : (
            <Column
              key={status}
              boardId={boardId}
              status={status}
              cards={columns[status].flatMap((id) => byId.get(id) ?? [])}
              byId={byId}
              sort={sortOf(sorts, status)}
              onSort={(sort) => setSorts((value) => ({ ...value, [status]: sort }))}
              folded={folded[status] === true}
              onToggleFold={() => setFolded((value) => ({ ...value, [status]: !value[status] }))}
              composing={composerIn === status}
              onCompose={() => setComposerIn(status)}
              onCloseComposer={() => setComposerIn(null)}
              onCreated={reload}
              {...(status === "archived" ? { onClose: () => setShowArchived(false) } : {})}
            />
          ))}
        </div>
        <DragOverlay>{active ? <CardTile card={active} boardId={boardId} lifted /> : null}</DragOverlay>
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

/** The folded Archived column: a narrow rail with its count. Cards dropped on it are archived. */
function ArchiveRail({ count, onOpen }: { count: number; onOpen: () => void }) {
  const { setNodeRef, isOver } = useDroppable({ id: "column:archived" });
  return (
    <section ref={setNodeRef} aria-label="Archived" className={cx("flex rounded-3xl border bg-background-secondary-default transition-colors duration-150", isOver ? "border-accent-500" : "border-border-button-default")}>
      <button
        type="button"
        onClick={onOpen}
        title="Show the archive"
        className="flex flex-1 items-center gap-2 rounded-3xl px-4 py-3 text-body-2-semibold text-text-secondary outline-none transition-colors duration-150 hover:bg-background-secondary-hover hover:text-text-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring md:flex-col md:px-2.5 md:py-4"
      >
        <RiArchiveLine size={16} aria-hidden="true" className="shrink-0 text-foreground-icon-tertiary" />
        <span className="md:[writing-mode:vertical-rl] md:rotate-180">Archived</span>
        <Counter>{count}</Counter>
      </button>
    </section>
  );
}

function Column({ boardId, status, cards, byId, sort, onSort, folded, onToggleFold, composing, onCompose, onCloseComposer, onCreated, onClose }: {
  boardId: string;
  status: Status;
  cards: Card[];
  byId: Map<string, Card>;
  sort: SortKey;
  onSort: (sort: SortKey) => void;
  folded: boolean;
  onToggleFold: () => void;
  composing: boolean;
  onCompose: () => void;
  onCloseComposer: () => void;
  onCreated: () => void;
  /** Folds the column back to a rail (Archived). */
  onClose?: () => void;
}) {
  const { setNodeRef, isOver } = useDroppable({ id: `column:${status}` });
  const fade = useScrollFade();
  const label = STATUS_LABELS[status];
  const StatusIcon = STATUS_ICONS[status];
  return (
    <section
      className={cx("flex min-h-0 flex-col rounded-3xl border bg-background-secondary-default transition-colors duration-150", isOver ? "border-accent-500" : "border-border-button-default")}
      data-status={status}
      aria-label={label}
    >
      <header className="flex items-center gap-1.5 ps-2 pe-2 pt-3 pb-2">
        {/* On a phone, where columns stack, a tap on the title folds the column; on a wide screen every column is in view. */}
        <button
          type="button"
          aria-expanded={!folded}
          onClick={onToggleFold}
          className="flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg ps-2 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring md:pointer-events-none"
        >
          <StatusIcon size={15} aria-hidden="true" className="shrink-0 text-foreground-icon-tertiary" />
          <h2 className="text-body-2-semibold text-text-primary">{label}</h2>
          <Counter>{cards.length}</Counter>
        </button>
        {/* Sorting needs two cards to mean anything. */}
        {cards.length > 1 ? <ColumnSort label={label} sort={sort} onSort={onSort} /> : null}
        {onClose ? <LinkButton variant="secondary" size="xs" leadingIcon={RiContractLeftLine} aria-label={`Fold ${label}`} title={`Fold ${label}`} onClick={onClose} /> : null}
        {/* An empty column offers "Add a card" in its body; on a phone, where columns stack, only this plus, so empty ones stay one line. */}
        <LinkButton variant="secondary" size="xs" className={cx(!cards.length && !composing && "md:hidden")} leadingIcon={RiAddLine} aria-label={`New card in ${label}`} title={`New card in ${label}`} onClick={onCompose} />
      </header>
      <div className={cx("relative flex min-h-0 flex-1 flex-col overflow-hidden rounded-b-3xl", folded && "max-md:hidden")}>
        <div
          ref={(node) => {
            setNodeRef(node);
            fade.ref(node);
          }}
          onScroll={fade.onScroll}
          className={cx("flex min-h-16 flex-1 flex-col gap-2 overflow-y-auto px-2 pb-3 max-md:overflow-visible", !cards.length && !composing && "max-md:min-h-2 max-md:pb-1")}
        >
          {composing ? <Composer boardId={boardId} status={status} onClose={onCloseComposer} onCreated={onCreated} /> : null}
          <SortableContext items={cards.map((card) => card.id)} strategy={verticalListSortingStrategy}>
            <ol className="flex flex-col gap-2">
              {cards.map((card) => (
                <SortableTile key={card.id} card={card} boardId={boardId} />
              ))}
            </ol>
          </SortableContext>
          {!cards.length && !composing ? (
            <Button variant="secondary" size="small" leadingIcon={RiAddLine} className="w-full max-md:hidden" onClick={onCompose}>Add a card</Button>
          ) : null}
        </div>
        <ScrollFade progress={fade.progress} surfaceClassName="from-background-secondary-default" />
        <ScrollFade edge="bottom" progress={fade.bottomProgress} surfaceClassName="from-background-secondary-default" />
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
    <form className="grid gap-2" onSubmit={(event) => { event.preventDefault(); void create(false); }}>
      <Textarea
        ref={input}
        rows={2}
        autoResize
        maxRows={6}
        autoFocus
        value={title}
        placeholder="What needs doing?"
        aria-label={`New card title in ${STATUS_LABELS[status]}`}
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

/** The column's order: manual (drag to change it) or a view. */
function ColumnSort({ label, sort, onSort }: { label: string; sort: SortKey; onSort: (sort: SortKey) => void }) {
  return (
    <Select
      aria-label={`Order of ${label}`}
      size="sm"
      className="ms-auto"
      value={sort}
      onChange={(key) => onSort(key as SortKey)}
      renderValue={() => <span className="inline-flex items-center gap-1.5 text-text-tertiary"><RiArrowUpDownLine size={14} aria-hidden="true" />{SORTS[sort].label}</span>}
    >
      {(Object.keys(SORTS) as SortKey[]).map((key) => <SelectItem key={key} id={key} textValue={SORTS[key].label}>{SORTS[key].label}</SelectItem>)}
    </Select>
  );
}

/** A tile opens its card on click; it moves only by its handle, so a click never drags it. */
function SortableTile({ card, boardId }: { card: Card; boardId: string }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: card.id });
  // The whole tile drags; a plain click opens it. The pointer turns to a grabbing hand only while dragging.
  return (
    <li ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={cx("active:cursor-grabbing", isDragging && "opacity-35")} {...attributes} {...listeners}>
      <CardTile card={card} boardId={boardId} />
    </li>
  );
}

function CardTile({ card, boardId, lifted = false }: { card: Card; boardId: string; lifted?: boolean }) {
  const yourTurn = card.status === "review" && card.review?.waitingOn === "owner";
  const TypeIcon = card.type ? CARD_TYPE_ICONS[card.type] : null;
  return (
    <Link
      to={cardPath(boardId, card.id)}
      draggable={false}
      data-card-color={card.color ?? undefined}
      className={cx(
        "flex flex-col gap-1 rounded-2xl border bg-background-primary-default px-3 py-2.5 outline-none select-none [-webkit-touch-callout:none]",
        "transition-[background-color,border-color] duration-150 hover:border-border-button-hover hover:bg-background-primary-hover",
        "focus-visible:ring-2 focus-visible:ring-border-focus-ring",
        "border-separator-border",
        lifted && "rotate-1 cursor-grabbing shadow-lg",
      )}
    >
      <span className="flex gap-1.5 text-body-medium wrap-anywhere text-text-primary">
        {card.title}
      </span>
      {card.nextStep ? <span className="line-clamp-2 text-caption-1-regular text-text-secondary">{card.nextStep}</span> : null}
      {yourTurn || card.blockedBy || card.type || card.tags.length ? (
        <span className="mt-0.5 flex flex-wrap items-center gap-1">
          {yourTurn ? <Chip variant="caption" color="yellow" className="gap-1"><RiUserLine size={12} aria-hidden="true" />Your turn</Chip> : null}
          {card.blockedBy ? <Chip variant="caption" color="rose" className="gap-1"><RiErrorWarningLine size={12} aria-hidden="true" />Blocked</Chip> : null}
          {card.type && TypeIcon ? (
            <span className="inline-flex items-center gap-1 px-1 py-0.5 text-caption-1-regular text-text-tertiary">
              <TypeIcon size={12} aria-hidden="true" className="shrink-0" />
              {CARD_TYPE_LABELS[card.type]}
            </span>
          ) : null}
          {card.tags.slice(0, 3).map((tag) => <Chip key={tag} variant="caption" color="neutral">{tag}</Chip>)}
        </span>
      ) : null}
    </Link>
  );
}
