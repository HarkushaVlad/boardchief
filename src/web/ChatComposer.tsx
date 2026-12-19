// The message field of a conversation, after BoardUI's agent composer: a rounded card with the field
// and its controls, the composer light running round it while the agent works, a status line under
// it. What Claude Code's own field does, it does here:
//   /      the agent's slash commands, as the agent offers them
//   @      a file of the project, from the computer's list
//   attach pictures and files with the paperclip, by pasting or by dropping them on the field
// Enter sends, Shift+Enter breaks the line; while the agent works Stop takes the send button's place.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { RiArrowUpLine, RiAttachment2, RiCloseLine, RiFileTextLine, RiStopFill, RiTerminalBoxLine } from "@remixicon/react";
import type { SessionAgent } from "../core/conversation.ts";
import type { Media } from "../core/model.ts";
import type { AgentCommand, SentFile } from "../core/run.ts";
import { api, uploadMedia } from "./api.ts";
import { mediaUrl } from "./review.ts";
import { reportProblem } from "./ui.tsx";
import { ComposerLoader } from "@/components/application/composer-loader/composer-loader";
import { TokenInput, type TokenInputHandle, type TokenInputValue, type TokenTrigger } from "@/components/base/token-input/token-input";
import { Spinner } from "@/components/base/spinner/spinner";
import { cx } from "@/utils/cx";

/** What the composer hands over: the words, and what goes with them. */
export interface Draft {
  text: string;
  /** Project files named with @. */
  mentions: string[];
  /** Pictures, already on the board. */
  pictures: string[];
  files: SentFile[];
}

/** Together with one message, as the server takes it. */
const FILES_LIMIT = 8 * 1024 * 1024;

type Attached =
  | { id: string; kind: "picture"; media: Media }
  | { id: string; kind: "file"; file: SentFile; size: number }
  | { id: string; kind: "uploading"; name: string };

const STILL = (file: File) => file.type.startsWith("image/") && file.type !== "image/svg+xml";

function readBase64(file: File): Promise<string> {
  return new Promise((done, fail) => {
    const reader = new FileReader();
    reader.onload = () => done(String(reader.result).slice(String(reader.result).indexOf(",") + 1));
    reader.onerror = () => fail(reader.error ?? new Error(`${file.name} could not be read.`));
    reader.readAsDataURL(file);
  });
}

/** The draft's text, with each command written /name and each file @path, as the agent reads them. */
function draftOf(value: TokenInputValue): { text: string; mentions: string[] } {
  const mentions: string[] = [];
  const text = value.map((part) => {
    if (typeof part === "string") return part;
    if (part.type === "command") return `/${part.value}`;
    mentions.push(part.value);
    return `@${part.value}`;
  }).join("");
  return { text: text.trim(), mentions };
}

export function ChatComposer({ boardId, agent, onSend, onStop, working = false, disabled = false, placeholder, status, statusEnd }: {
  boardId: string;
  agent: SessionAgent;
  /** Resolves once the message is taken; the field then empties. */
  onSend: (draft: Draft) => Promise<void>;
  /** Shown while the agent works: stops its turn. */
  onStop?: (() => void) | undefined;
  /** The agent is at work: the light runs, and Stop shows while the field is empty. */
  working?: boolean;
  disabled?: boolean;
  placeholder: string;
  status?: ReactNode;
  statusEnd?: ReactNode;
}) {
  const field = useRef<TokenInputHandle>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState<TokenInputValue>([]);
  const [attached, setAttached] = useState<Attached[]>([]);
  const [sending, setSending] = useState(false);
  const [commands, setCommands] = useState<AgentCommand[]>([]);

  useEffect(() => {
    api<{ commands: AgentCommand[] }>(`/boards/${encodeURIComponent(boardId)}/composer?agent=${agent}`)
      .then((answer) => setCommands(answer.commands), (failure: unknown) => reportProblem(failure, "The agent's commands did not load"));
  }, [boardId, agent]);

  const triggers: TokenTrigger[] = [
    {
      char: "/",
      boundary: "start",
      type: "command",
      title: "Commands",
      tone: "accent",
      items: commands.map((command) => ({ id: command.name, label: `/${command.name}`, description: command.description, icon: RiTerminalBoxLine, keywords: [command.name] })),
      emptyState: commands.length ? "No such command" : "The agent lists its commands once a conversation has run",
      toToken: (item) => ({ type: "command", label: item.label, value: item.id }),
    },
    {
      char: "@",
      type: "file",
      title: "Project files",
      pattern: /[^\s]/u,
      maxLength: 120,
      items: async (query, signal) => {
        const { paths } = await api<{ paths: string[] }>(`/boards/${encodeURIComponent(boardId)}/files?q=${encodeURIComponent(query)}`, { signal });
        return paths.map((path) => ({ id: path, label: path.slice(path.lastIndexOf("/") + 1), description: path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : "", icon: RiFileTextLine }));
      },
      emptyState: "No such file in the project",
      toToken: (item) => ({ type: "file", label: item.label, value: item.id }),
    },
  ];

  async function attach(files: File[]) {
    for (const file of files) {
      const id = Math.random().toString(36).slice(2);
      if (STILL(file)) {
        setAttached((list) => [...list, { id, kind: "uploading", name: file.name }]);
        try {
          const media = await uploadMedia(boardId, file);
          setAttached((list) => list.map((entry) => (entry.id === id ? { id, kind: "picture", media } : entry)));
        } catch (failure) {
          setAttached((list) => list.filter((entry) => entry.id !== id));
          reportProblem(failure, `${file.name}: not attached`);
        }
        continue;
      }
      if (file.size > FILES_LIMIT) {
        reportProblem(new Error(`${file.name} is ${(file.size / 1024 / 1024).toFixed(1)} MB; a message takes ${FILES_LIMIT / 1024 / 1024} MB of files at most.`), `${file.name}: not attached`);
        continue;
      }
      try {
        const data = await readBase64(file);
        setAttached((list) => [...list, { id, kind: "file", file: { name: file.name, type: file.type, data }, size: file.size }]);
      } catch (failure) {
        reportProblem(failure, `${file.name}: not attached`);
      }
    }
  }

  const draft = draftOf(value);
  const uploading = attached.some((entry) => entry.kind === "uploading");
  const ready = (draft.text.length > 0 || attached.length > 0) && !uploading && !sending && !disabled;

  async function submit() {
    if (!ready) return;
    setSending(true);
    try {
      await onSend({
        ...draft,
        pictures: attached.flatMap((entry) => (entry.kind === "picture" ? [entry.media.id] : [])),
        files: attached.flatMap((entry) => (entry.kind === "file" ? [entry.file] : [])),
      });
      field.current?.clear();
      setValue([]);
      setAttached([]);
    } catch (failure) {
      reportProblem(failure, "The message was not sent");
    } finally {
      setSending(false);
    }
  }

  const stopping = working && onStop && !draft.text && !attached.length;

  return (
    <div className="flex w-full flex-col gap-2">
      <ComposerLoader active={working} radius={24}>
        <div
          className={cx("flex w-full flex-col gap-2 rounded-3xl p-2", working ? "bg-transparent" : "bg-background-secondary-default")}
          onPasteCapture={(event) => {
            const files = [...event.clipboardData.items].filter((item) => item.kind === "file").map((item) => item.getAsFile()).filter((file): file is File => file !== null);
            if (!files.length) return;
            event.preventDefault();
            event.stopPropagation();
            void attach(files);
          }}
          onDragOver={(event) => { if (event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
          onDrop={(event) => {
            if (!event.dataTransfer.files.length) return;
            event.preventDefault();
            void attach([...event.dataTransfer.files]);
          }}
        >
          {attached.length ? (
            <ul className="flex flex-wrap gap-2 px-1 pt-1" aria-label="Attached">
              {attached.map((entry) => <li key={entry.id}><AttachedTile boardId={boardId} entry={entry} onRemove={() => setAttached((list) => list.filter((other) => other.id !== entry.id))} /></li>)}
            </ul>
          ) : null}
          <div className="flex items-end gap-2">
            <input ref={picker} type="file" multiple hidden onChange={(event) => { void attach([...(event.target.files ?? [])]); event.target.value = ""; }} />
            <button
              type="button"
              aria-label="Attach pictures or files"
              title="Attach pictures or files"
              disabled={disabled}
              onClick={() => picker.current?.click()}
              className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-ai-chat-composer-add-background text-foreground-icon-primary transition-colors hover:bg-ai-chat-composer-add-hover-background focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RiAttachment2 className="size-5" aria-hidden />
            </button>
            <div className="min-w-0 flex-1 py-2">
              <TokenInput
                ref={field}
                aria-label="Message to the agent"
                multiline
                value={value}
                onValueChange={setValue}
                onSubmit={() => void submit()}
                triggers={triggers}
                placeholder={placeholder}
                isDisabled={disabled}
                className="max-h-48"
              />
            </div>
            {stopping ? (
              <button
                type="button"
                onClick={onStop}
                aria-label="Stop the agent"
                title="Stop the agent"
                className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-background-primary-default text-foreground-icon-secondary transition-colors hover:bg-background-primary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:outline-none"
              >
                <RiStopFill className="size-5" aria-hidden />
              </button>
            ) : (
              <button
                type="button"
                aria-label="Send"
                title="Send"
                disabled={!ready}
                onClick={() => void submit()}
                className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-button-primary text-text-white transition-opacity focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40"
              >
                {sending ? <Spinner size="xs" aria-hidden /> : <RiArrowUpLine className="size-5" aria-hidden />}
              </button>
            )}
          </div>
        </div>
      </ComposerLoader>
      {status || statusEnd ? (
        <div className="flex min-h-6 items-center justify-between gap-3 px-2 text-caption-1-regular text-text-tertiary">
          <span className="min-w-0 truncate">{status}</span>
          <span className="shrink-0 tabular-nums">{statusEnd}</span>
        </div>
      ) : null}
    </div>
  );
}

function AttachedTile({ boardId, entry, onRemove }: { boardId: string; entry: Attached; onRemove: () => void }) {
  const remove = (
    <button
      type="button"
      onClick={onRemove}
      aria-label={`Remove ${entry.kind === "picture" ? entry.media.name : entry.kind === "file" ? entry.file.name : entry.name}`}
      className="absolute -end-1.5 -top-1.5 flex size-5 cursor-pointer items-center justify-center rounded-full bg-background-primary-default text-foreground-icon-secondary shadow-xs transition-colors hover:text-foreground-icon-primary focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:outline-none"
    >
      <RiCloseLine className="size-3.5" aria-hidden />
    </button>
  );
  if (entry.kind === "picture") {
    return (
      <span className="relative block">
        <img src={mediaUrl(boardId, entry.media, true)} alt={entry.media.name} className="size-14 rounded-xl object-cover" />
        {remove}
      </span>
    );
  }
  if (entry.kind === "uploading") {
    return <span className="flex size-14 items-center justify-center rounded-xl bg-background-primary-default"><Spinner size="xs" aria-label={`Attaching ${entry.name}`} /></span>;
  }
  return (
    <span className="relative flex h-14 max-w-56 items-center gap-2 rounded-xl bg-background-primary-default px-3">
      <RiFileTextLine className="size-5 shrink-0 text-foreground-icon-tertiary" aria-hidden />
      <span className="grid min-w-0">
        <span className="truncate text-body-2-medium text-text-primary">{entry.file.name}</span>
        <span className="text-caption-1-regular text-text-tertiary tabular-nums">{entry.size < 1024 * 1024 ? `${Math.max(1, Math.round(entry.size / 1024))} KB` : `${(entry.size / 1024 / 1024).toFixed(1)} MB`}</span>
      </span>
      {remove}
    </span>
  );
}
