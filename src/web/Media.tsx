// Pictures and videos an agent attached to a review: thumbnails in a row, and the full file in a
// dialog when clicked. Videos play in place.
import { useState } from "react";
import type { Media } from "../core/model.ts";
import { Modal, ModalBody, ModalHeader } from "@/components/base/modal/modal";
import { cx } from "@/utils/cx";
import { RiPlayCircleLine } from "@remixicon/react";
import { mediaUrl } from "./review.ts";

/** compact: small thumbnails in a row, captions in their tooltip; for context above the main content. */
export function MediaRow({ boardId, media, labels, compact, className }: { boardId: string; media: Media[]; labels?: boolean; compact?: boolean; className?: string }) {
  const [open, setOpen] = useState<Media | null>(null);
  if (!media.length) return null;
  return (
    <>
      <ul className={cx(compact ? "flex flex-wrap gap-2" : cx("grid gap-2", media.length > 1 ? "grid-cols-2" : "grid-cols-1"), className)}>
        {media.map((item, index) => (
          <li key={item.id} className={compact ? "w-24" : undefined} title={compact ? item.caption ?? item.name : undefined}>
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
                  : <img src={mediaUrl(boardId, item)} alt={item.caption ?? item.name} loading="lazy" className={cx("w-full object-cover transition-transform duration-200 group-hover:scale-[1.01]", compact ? "h-16" : "max-h-72")} />}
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
