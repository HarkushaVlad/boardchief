// The board's Inbox: the owner jots down ideas, fixes and pictures in one go, and an agent sorts
// them into cards later, when asked (boardchief_inbox). Notes stay here until then.
import { useCallback, useEffect, useState } from "react";
import { RiDeleteBinLine, RiInboxLine } from "@remixicon/react";
import { Button } from "@/components/base/buttons/button";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { Textarea } from "@/components/base/textarea/textarea";
import type { InboxNote, Media } from "../core/model.ts";
import { api, send, useServerChanges } from "./api.ts";
import { AttachButton, MediaRow, useAttach } from "./Media.tsx";
import { reportProblem, SectionLabel } from "./ui.tsx";

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
const inboxApi = (boardId: string) => `/boards/${encodeURIComponent(boardId)}/inbox`;
/** What is being written survives closing the window and reloading the page. */
const draftKey = (boardId: string) => `inbox-draft:${boardId}`;

/** The Inbox button, with how many notes wait to be sorted. */
export function InboxButton({ boardId, count, size, className }: { boardId: string; count: number; size: "small" | "medium"; className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button variant="secondary" size={size} className={className} leadingIcon={RiInboxLine} title="Write down ideas for an agent to sort into cards" onClick={() => setOpen(true)}>
        {count ? `Inbox · ${count}` : "Inbox"}
      </Button>
      <Modal isOpen={open} onOpenChange={setOpen} size="lg">
        <InboxWindow boardId={boardId} />
      </Modal>
    </>
  );
}

function InboxWindow({ boardId }: { boardId: string }) {
  const [notes, setNotes] = useState<InboxNote[] | null>(null);
  const [draft, setDraft] = useState<{ text: string; media: Media[] }>(() => {
    const saved = localStorage.getItem(draftKey(boardId));
    return saved ? JSON.parse(saved) as { text: string; media: Media[] } : { text: "", media: [] };
  });
  const [sending, setSending] = useState(false);
  const attach = useAttach(boardId, (media) => setDraft((value) => ({ ...value, media: [...value.media, ...media] })));

  const reload = useCallback(() => {
    api<{ notes: InboxNote[] }>(inboxApi(boardId)).then((data) => setNotes(data.notes), (failure: unknown) => reportProblem(failure, "Could not read the Inbox"));
  }, [boardId]);
  useEffect(reload, [reload]);
  useServerChanges(reload);
  useEffect(() => {
    if (draft.text || draft.media.length) localStorage.setItem(draftKey(boardId), JSON.stringify(draft));
    else localStorage.removeItem(draftKey(boardId));
  }, [boardId, draft]);

  const empty = !draft.text.trim() && !draft.media.length;
  async function add() {
    if (empty || sending) return;
    setSending(true);
    try {
      await send(inboxApi(boardId), "POST", { text: draft.text, media: draft.media.map((item) => item.id) });
      setDraft({ text: "", media: [] });
      reload();
    } catch (failure) {
      reportProblem(failure, "Not added to the Inbox");
    } finally {
      setSending(false);
    }
  }
  async function remove(note: InboxNote) {
    try {
      await send(`${inboxApi(boardId)}/${encodeURIComponent(note.id)}`, "DELETE");
      reload();
    } catch (failure) {
      reportProblem(failure, "Not removed");
    }
  }

  return (
    <>
      <ModalHeader title="Inbox" description="Write down everything at once: ideas, fixes, pictures. Ask an agent to sort the Inbox, and it turns the notes into cards." />
      <ModalBody className="grid grid-cols-[minmax(0,1fr)] content-start gap-4">
        <div className="grid grid-cols-[minmax(0,1fr)] gap-2" onDragOver={attach.onDragOver} onDrop={attach.onDrop}>
          <Textarea
            aria-label="New note"
            rows={6}
            autoResize
            maxRows={16}
            autoFocus
            value={draft.text}
            placeholder="One idea per line, or a whole page"
            onChange={(text) => setDraft((value) => ({ ...value, text }))}
            onPaste={attach.onPaste}
            onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void add(); } }}
          />
          <MediaRow boardId={boardId} media={draft.media} compact onRemove={(item) => setDraft((value) => ({ ...value, media: value.media.filter((entry) => entry.id !== item.id) }))} />
        </div>
        {notes?.length ? (
          <section className="grid grid-cols-[minmax(0,1fr)] gap-2">
            <SectionLabel>Waiting to be sorted · {notes.length}</SectionLabel>
            <ul className="grid grid-cols-[minmax(0,1fr)] gap-2">
              {notes.map((note) => (
                <li key={note.id} className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-2 gap-y-2 rounded-2xl border border-border-button-default bg-background-primary-default p-3">
                  <p className="line-clamp-4 whitespace-pre-wrap break-words text-body-regular text-text-primary">{note.text || <span className="text-text-tertiary">Pictures only</span>}</p>
                  <Button variant="ghost" size="small" iconOnly leadingIcon={RiDeleteBinLine} aria-label="Remove this note" onClick={() => void remove(note)} />
                  {note.media.length ? <MediaRow boardId={boardId} media={note.media} compact className="col-span-full" /> : null}
                  <span className="col-span-full text-caption-1-regular text-text-tertiary">{when(note.createdAt)}</span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </ModalBody>
      <ModalFooter className="flex items-center gap-2">
        <AttachButton busy={attach.busy} onFiles={(files) => void attach.attach(files)} />
        <Button className="ms-auto" disabled={empty || sending || attach.busy} onClick={() => void add()}>Add to Inbox</Button>
      </ModalFooter>
    </>
  );
}
