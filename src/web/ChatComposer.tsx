// The message field of a conversation, after BoardUI's agent composer: a pill with the field and a
// round send (or stop) control, the composer light running round it while the agent works, and a
// status line under it. The field grows with the text; Enter sends, Shift+Enter breaks the line.
import { useRef, type FormEvent, type KeyboardEvent, type ReactNode } from "react";
import { RiArrowUpLine, RiStopFill } from "@remixicon/react";
import { ComposerLoader } from "@/components/application/composer-loader/composer-loader";
import { cx } from "@/utils/cx";

export function ChatComposer({ value, onValueChange, onSubmit, onStop, busy = false, working = false, disabled = false, placeholder, status, statusEnd }: {
  value: string;
  onValueChange: (value: string) => void;
  onSubmit: () => void;
  /** Shown while the agent works: stops its turn. */
  onStop?: (() => void) | undefined;
  /** A message is on its way. */
  busy?: boolean;
  /** The agent is at work: the light runs and Stop takes the send button's place. */
  working?: boolean;
  disabled?: boolean;
  placeholder: string;
  status?: ReactNode;
  statusEnd?: ReactNode;
}) {
  const field = useRef<HTMLTextAreaElement>(null);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (value.trim() && !busy && !disabled) onSubmit();
  };
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) submit(event);
  };
  return (
    <div className="flex w-full flex-col gap-2">
      <ComposerLoader active={working} radius={26}>
        <form
          onSubmit={submit}
          onClick={() => field.current?.focus()}
          className={cx(
            "flex min-h-[52px] w-full items-end gap-2.5 rounded-[26px] p-2 ps-4",
            working ? "bg-transparent" : "bg-background-secondary-default",
          )}
        >
          <label className="sr-only" htmlFor="chat-composer">Message to the agent</label>
          <textarea
            id="chat-composer"
            ref={field}
            rows={1}
            value={value}
            disabled={disabled}
            onChange={(event) => onValueChange(event.target.value)}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            className="field-sizing-content max-h-48 min-h-9 min-w-0 flex-1 resize-none bg-transparent py-2 text-body-regular text-text-primary caret-text-primary outline-none placeholder:text-text-tertiary disabled:cursor-not-allowed"
          />
          {working && onStop && !value.trim() ? (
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
              type="submit"
              aria-label="Send"
              title="Send"
              disabled={disabled || busy || !value.trim()}
              className="flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full bg-button-primary text-text-white transition-opacity focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:outline-none disabled:cursor-not-allowed disabled:opacity-40"
            >
              <RiArrowUpLine className="size-5" aria-hidden />
            </button>
          )}
        </form>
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
