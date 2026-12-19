// Pictures and videos on a review: thumbnails in a row, and the full file in a dialog when
// clicked; videos play in place. And the owner's side: attaching files to an answer, by the
// Attach button, by pasting into a field, or by dropping them on it.
import { useRef, useState, type ClipboardEvent, type DragEvent } from "react";
import type { Media } from "../core/model.ts";
import { Modal, ModalBody, ModalHeader } from "@/components/base/modal/modal";
import { cx } from "@/utils/cx";
import { LinkButton } from "@/components/base/buttons/link-button";
import { CloseButton } from "@/components/base/buttons/close-button";
import { Spinner } from "@/components/base/spinner/spinner";
import { RiAttachment2, RiPlayCircleLine } from "@remixicon/react";
import { uploadMedia } from "./api.ts";
import { mediaUrl } from "./review.ts";
import { reportProblem } from "./ui.tsx";

/** compact: small thumbnails in a row, captions in their tooltip; for context above the main content. */
export function MediaRow({ boardId, media, labels, compact, className, onRemove }: { boardId: string; media: Media[]; labels?: boolean; compact?: boolean; className?: string; onRemove?: (item: Media) => void }) {
  const [open, setOpen] = useState<Media | null>(null);
  if (!media.length) return null;
  return (
    <>
      <ul className={cx(compact ? "flex flex-wrap gap-2" : cx("grid gap-2", media.length > 1 ? "grid-cols-2" : "grid-cols-1"), className)}>
        {media.map((item, index) => (
          <li key={item.id} className={cx("relative", compact && "w-24")} title={compact ? item.caption ?? item.name : undefined}>
            {onRemove ? <CloseButton size="xs" className="absolute end-1 top-1 z-1 rounded-full bg-background-primary-default" aria-label={`Remove ${item.name}`} onClick={() => onRemove(item)} /> : null}
            <figure className="grid gap-1.5">
              <button
                type="button"
                className="group relative overflow-hidden rounded-xl border border-separator-border bg-background-tertiary-default outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring"
                aria-label={`Open ${item.caption ?? item.name}`}
                onClick={() => setOpen(item)}
              >
                {item.type.startsWith("video/")
                  ? (
                    <>
                      <video src={mediaUrl(boardId, item)} muted playsInline preload="metadata" className={cx("w-full object-cover", compact ? "h-16" : "aspect-video")} />
                      <RiPlayCircleLine size={compact ? 20 : 36} aria-hidden="true" className="absolute inset-0 m-auto text-text-primary opacity-80" />
                    </>
                  )
                  : <img src={mediaUrl(boardId, item, true)} alt={item.caption ?? item.name} width={item.width} height={item.height} loading="lazy" decoding="async" className={cx("w-full object-cover transition-transform duration-200 group-hover:scale-[1.01]", compact ? "h-16" : "max-h-72")} />}
              </button>
              {!compact && (item.caption || labels) ? (
                <figcaption className="text-caption-1-regular text-text-secondary">
                  {labels && media.length > 1 ? <span className="me-1.5 font-mono text-text-tertiary">{String.fromCharCode(65 + index)}</span> : null}
                  {item.caption}
                </figcaption>
              ) : null}
            </figure>
          </li>
        ))}
      </ul>
      <Modal isOpen={Boolean(open)} onOpenChange={(value) => { if (!value) setOpen(null); }} size="xl" aria-label={open?.caption ?? open?.name ?? "Attachment"}>
        {open ? (
          <>
            <ModalHeader title={open.caption ?? open.name} />
            <ModalBody>
              {open.type.startsWith("video/")
                ? <video src={mediaUrl(boardId, open)} controls autoPlay playsInline className="w-full rounded-xl" />
                : <img src={mediaUrl(boardId, open)} alt={open.caption ?? open.name} className="w-full rounded-xl" />}
            </ModalBody>
          </>
        ) : null}
      </Modal>
    </>
  );
}

const ATTACHABLE = (file: File) => file.type.startsWith("image/") || file.type.startsWith("video/");

/**
 * The owner attaching pictures or videos: upload, then hand the stored files to onAdd. Gives the
 * handlers for pasting into a field and dropping onto it.
 */
export function useAttach(boardId: string, onAdd: (media: Media[]) => void) {
  const [busy, setBusy] = useState(0);
  async function attach(files: File[]) {
    const wanted = files.filter(ATTACHABLE);
    if (!wanted.length) return;
    setBusy((count) => count + wanted.length);
    const results = await Promise.allSettled(wanted.map((file) => uploadMedia(boardId, file)));
    setBusy((count) => count - wanted.length);
    const added: Media[] = [];
    results.forEach((result, index) => {
      if (result.status === "fulfilled") added.push(result.value);
      else reportProblem(result.reason, `${wanted[index]!.name}: not attached`);
    });
    if (added.length) onAdd(added);
  }
  return {
    busy: busy > 0,
    attach,
    onPaste(event: ClipboardEvent) {
      // The clipboard's items, not its files list: Safari (iPhone included) leaves files empty
      // for a pasted picture and gives it only as an item.
      const files = [...event.clipboardData.items].filter((item) => item.kind === "file").map((item) => item.getAsFile()).filter((file): file is File => file !== null);
      if (!files.some(ATTACHABLE)) return;
      event.preventDefault();
      void attach(files);
    },
    onDragOver(event: DragEvent) {
      if (event.dataTransfer.types.includes("Files")) event.preventDefault();
    },
    onDrop(event: DragEvent) {
      if (!event.dataTransfer.files.length) return;
      event.preventDefault();
      void attach([...event.dataTransfer.files]);
    },
  };
}

/** The Attach button: opens the file picker (on a phone, the camera or gallery). */
export function AttachButton({ busy, onFiles, className }: { busy: boolean; onFiles: (files: File[]) => void; className?: string }) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <>
      <LinkButton variant="secondary" size="small" className={className} leadingIcon={busy ? undefined : RiAttachment2} disabled={busy} onClick={() => input.current?.click()}>
        {busy ? <span className="inline-flex items-center gap-1.5"><Spinner size="xs" aria-hidden />Attaching…</span> : "Attach"}
      </LinkButton>
      <input
        ref={input}
        type="file"
        accept="image/*,video/*"
        multiple
        hidden
        onChange={(event) => {
          onFiles([...(event.target.files ?? [])]);
          event.target.value = "";
        }}
      />
    </>
  );
}
