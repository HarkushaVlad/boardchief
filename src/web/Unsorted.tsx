// The board's Unsorted: the owner writes down ideas, bugs, fixes and pictures in one go, and an agent
// sorts them into cards later, when asked (boardchief_unsorted). Notes stay here until then.
import { useCallback, useEffect, useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import { RiDeleteBinLine, RiEditLine, RiStickyNoteLine } from "@remixicon/react";
import { Counter } from "@/components/base/badges/counter";
import { Button } from "@/components/base/buttons/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Textarea } from "@/components/base/textarea/textarea";
import type { Media, UnsortedNote } from "../core/model.ts";
import { api, send, useServerChanges } from "./api.ts";
import { AttachButton, MediaRow, useAttach } from "./Media.tsx";
import { reportProblem, SectionLabel } from "./ui.tsx";

type Draft = { text: string; media: Media[] };

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const unsortedApi = (boardId: string) => `/boards/${encodeURIComponent(boardId)}/unsorted`;
/** What is being written survives closing the window and reloading the page. */
const draftKey = (boardId: string) => `unsorted-draft:${boardId}`;
const isEmpty = (draft: Draft) => !draft.text.trim() && !draft.media.length;
const body = (draft: Draft) => ({ text: draft.text, media: draft.media.map((item) => item.id) });

/** The Unsorted button, with how many notes wait to be sorted. */
export function UnsortedButton({ boardId, count, size, className }: { boardId: string; count: number; size: "small" | "medium"; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size={size} className={className} leadingIcon={RiStickyNoteLine} title="Write down ideas, bugs and fixes for an agent to sort into cards" onClick={() => setOpen(true)}>
        Unsorted{count ? <Counter color="neutral" className="ms-1.5">{count}</Counter> : null}
      </Button>
      <Modal isOpen={open} onOpenChange={setOpen} size="lg">
        <UnsortedWindow boardId={boardId} />
      </Modal>
    </>
  );
}

function UnsortedWindow({ boardId }: { boardId: string }) {
  const [notes, setNotes] = useState<UnsortedNote[] | null>(null);
  const [draft, setDraft] = useState<Draft>(() => {
    const saved = localStorage.getItem(draftKey(boardId));
    return saved ? JSON.parse(saved) as Draft : { text: "", media: [] };
  });
  const [sending, setSending] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);

  const reload = useCallback(() => {
    api<{ notes: UnsortedNote[] }>(unsortedApi(boardId)).then((data) => setNotes(data.notes), (failure: unknown) => reportProblem(failure, "Could not read Unsorted"));
  }, [boardId]);
  useEffect(reload, [reload]);
  useServerChanges(reload);
  useEffect(() => {
    if (isEmpty(draft)) localStorage.removeItem(draftKey(boardId));
    else localStorage.setItem(draftKey(boardId), JSON.stringify(draft));
  }, [boardId, draft]);

  async function add() {
    if (isEmpty(draft) || sending) return;
    setSending(true);
    try {
      await send(unsortedApi(boardId), "POST", body(draft));
      setDraft({ text: "", media: [] });
      reload();
    } catch (failure) {
      reportProblem(failure, "Not added");
    } finally {
      setSending(false);
    }
  }
  async function save(note: UnsortedNote, next: Draft) {
    try {
      await send(`${unsortedApi(boardId)}/${encodeURIComponent(note.id)}`, "PATCH", body(next));
      setEditing(null);
      reload();
    } catch (failure) {
      reportProblem(failure, "Not saved");
    }
  }
  async function remove(note: UnsortedNote) {
    try {
      await send(`${unsortedApi(boardId)}/${encodeURIComponent(note.id)}`, "DELETE");
      reload();
    } catch (failure) {
      reportProblem(failure, "Not removed");
    }
  }

  return (
    <>
      <ModalHeader title="Unsorted" description="Write down everything at once: ideas, bugs, fixes, pictures. Ask an agent to sort it, and it turns the notes into cards." />
      <ModalBody className="grid grid-cols-[minmax(0,1fr)] content-start gap-4">
        <NoteFields boardId={boardId} draft={draft} setDraft={setDraft} onSubmit={() => void add()} autoFocus label="New note" rows={6} />
        {notes?.length ? (
          <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
            <SectionLabel>Waiting to be sorted · {notes.length}</SectionLabel>
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
              {notes.map((note) => (
                <li key={note.id} className="rounded-2xl border border-border-button-default bg-background-primary-default p-3">
                  {editing === note.id
                    ? <NoteEditor boardId={boardId} note={note} onSave={(next) => save(note, next)} onCancel={() => setEditing(null)} />
                    : (
                      <div className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-2">
                        <p className="line-clamp-4 whitespace-pre-wrap break-words text-body-regular text-text-primary">{note.text || <span className="text-text-tertiary">Pictures only</span>}</p>
                        <div className="flex items-start gap-1">
                          <Button variant="secondary" size="small" iconOnly leadingIcon={RiEditLine} aria-label="Edit this note" onClick={() => setEditing(note.id)} />
                          <Button variant="secondary" size="small" iconOnly leadingIcon={RiDeleteBinLine} aria-label="Remove this note" onClick={() => void remove(note)} />
                        </div>
                        {note.media.length ? <MediaRow boardId={boardId} media={note.media} compact className="col-span-full" /> : null}
                        <span className="col-span-full text-caption-1-regular text-text-tertiary">{when(note.createdAt)}</span>
                      </div>
                    )}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </ModalBody>
      <ModalFooter className="flex items-center gap-2">
        <AttachHere boardId={boardId} onAdd={(media) => setDraft((value) => ({ ...value, media: [...value.media, ...media] }))} />
        <Button className="ms-auto" disabled={isEmpty(draft) || sending} onClick={() => void add()}>Add</Button>
      </ModalFooter>
    </>
  );
}

/** A note open for editing, in place: its text and pictures, saved or put back. */
function NoteEditor({ boardId, note, onSave, onCancel }: { boardId: string; note: UnsortedNote; onSave: (draft: Draft) => Promise<void>; onCancel: () => void }) {
  const [draft, setDraft] = useState<Draft>({ text: note.text, media: note.media });
  const [saving, setSaving] = useState(false);
  const save = async () => {
    if (isEmpty(draft) || saving) return;
    setSaving(true);
    await onSave(draft);
    setSaving(false);
  };
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
      <NoteFields boardId={boardId} draft={draft} setDraft={setDraft} onSubmit={() => void save()} autoFocus label="Edit the note" rows={3} />
      <div className="flex items-center gap-2">
        <AttachHere boardId={boardId} onAdd={(media) => setDraft((value) => ({ ...value, media: [...value.media, ...media] }))} />
        <Button className="ms-auto" variant="secondary" size="small" onClick={onCancel}>Cancel</Button>
        <Button size="small" disabled={isEmpty(draft) || saving} onClick={() => void save()}>Save</Button>
      </div>
    </div>
  );
}

/** A note's text and pictures: paste or drop pictures in; Ctrl/Cmd+Enter submits. */
function NoteFields({ boardId, draft, setDraft, onSubmit, autoFocus, label, rows }: { boardId: string; draft: Draft; setDraft: Dispatch<SetStateAction<Draft>>; onSubmit: () => void; autoFocus?: boolean; label: string; rows: number }) {
  const attach = useAttach(boardId, (media) => setDraft((value) => ({ ...value, media: [...value.media, ...media] })));
  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-2" onDragOver={attach.onDragOver} onDrop={attach.onDrop}>
      <Textarea
        aria-label={label}
        rows={rows}
        autoResize
        maxRows={16}
        autoFocus={autoFocus}
        value={draft.text}
        placeholder="One thing per line, or a whole page"
        onChange={(text) => setDraft((value) => ({ ...value, text }))}
        onPaste={attach.onPaste}
        onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); onSubmit(); } }}
      />
      <MediaRow boardId={boardId} media={draft.media} compact onRemove={(item) => setDraft((value) => ({ ...value, media: value.media.filter((entry) => entry.id !== item.id) }))} />
    </div>
  );
}

function AttachHere({ boardId, onAdd }: { boardId: string; onAdd: (media: Media[]) => void }): ReactNode {
  const attach = useAttach(boardId, onAdd);
  return <AttachButton busy={attach.busy} onFiles={(files) => void attach.attach(files)} />;
}
