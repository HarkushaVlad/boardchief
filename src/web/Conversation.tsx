// The conversation a decision was made in, in a drawer beside the card: the messages around the
// place where the agent recorded it, with that place marked and in view.
import { useEffect, useRef, useState } from "react";
import type { DecisionLink, SessionMessage, SessionMeta } from "../core/conversation.ts";
import { api } from "./api.ts";
import { Button } from "@/components/base/buttons/button";
import { LinkButton } from "@/components/base/buttons/link-button";
import { Chip } from "@/components/base/badges/chip";
import { Drawer, DrawerBody, DrawerHeader } from "@/components/base/drawer/drawer";
import { Spinner } from "@/components/base/spinner/spinner";
import { cx } from "@/utils/cx";
import { RiArrowDownSLine, RiArrowUpSLine, RiChat3Line, RiFileCopyLine, RiRobot2Line, RiToolsLine, RiUserLine } from "@remixicon/react";
import { reportProblem } from "./ui.tsx";

interface Window { meta: SessionMeta; total: number; from: number; to: number; messages: SessionMessage[] }

const AGENTS: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex" };

/** The button on a decision that opens its conversation. */
export function ConversationButton({ link, reference }: { link: DecisionLink; reference: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <LinkButton variant="secondary" size="xs" leadingIcon={RiChat3Line} onClick={() => setOpen(true)}>Conversation</LinkButton>
      <Drawer isOpen={open} onOpenChange={setOpen} size="lg" aria-label="Conversation">
        {open ? <ConversationBody link={link} reference={reference} /> : null}
      </Drawer>
    </>
  );
}

function ConversationBody({ link, reference }: { link: DecisionLink; reference: string }) {
  const [window, setWindow] = useState<Window | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const marked = useRef<HTMLLIElement>(null);

  async function load(query: string) {
    try {
      const next = await api<Window>(`/sessions/${encodeURIComponent(link.agent)}/${encodeURIComponent(link.sessionId)}?${query}`);
      setWindow((before) => (before && before.meta.sessionId === next.meta.sessionId ? merge(before, next) : next));
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : String(failure));
    }
  }

  useEffect(() => { void load(`around=${link.message}`); }, [link.agent, link.sessionId, link.message]);
  // Bring the decision into view once, when the first window arrives.
  const shown = Boolean(window);
  useEffect(() => { if (shown) marked.current?.scrollIntoView({ block: "center" }); }, [shown]);

  const meta = window?.meta;
  const facts = [AGENTS[link.agent] ?? link.agent, link.model ?? meta?.models?.at(-1), link.effort ? `effort ${link.effort}` : null, meta?.gitBranch ? `branch ${meta.gitBranch}` : null].filter((fact): fact is string => Boolean(fact));

  return (
    <>
      <DrawerHeader title={meta?.title ?? "Conversation"} description={meta?.startedAt ? new Date(meta.startedAt).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : undefined}>
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {facts.map((fact) => <Chip key={fact} variant="caption" color="soft">{fact}</Chip>)}
          <LinkButton
            variant="secondary"
            size="xs"
            leadingIcon={RiFileCopyLine}
            className="ms-auto"
            onClick={() => navigator.clipboard.writeText(reference).then(() => undefined, (failure: unknown) => reportProblem(failure, "Could not copy"))}
          >
            Copy for an agent
          </LinkButton>
        </div>
      </DrawerHeader>
      <DrawerBody className="[scrollbar-color:var(--color-separator-border-strong)_transparent] [scrollbar-width:thin]">
          {problem ? <p className="py-6 text-body-regular text-text-error-primary">{problem}</p> : null}
          {!window && !problem ? <div className="flex justify-center py-10"><Spinner /></div> : null}
          {window ? (
            <>
              {window.from > 0 ? <More icon={RiArrowUpSLine} onPress={() => void load(`from=${Math.max(0, window.from - 60)}&to=${window.from}`)}>{`${window.from} earlier messages`}</More> : null}
              <ol className="flex flex-col gap-3 py-2">
                {window.messages.map((message) => (
                  <Message key={message.i} message={message} marked={message.i === link.message} ref={message.i === link.message ? marked : undefined} />
                ))}
              </ol>
              {window.to < window.total ? <More icon={RiArrowDownSLine} onPress={() => void load(`from=${window.to}&to=${window.to + 60}`)}>{`${window.total - window.to} later messages`}</More> : null}
            </>
          ) : null}
      </DrawerBody>
    </>
  );
}

function merge(before: Window, next: Window): Window {
  const byIndex = new Map([...before.messages, ...next.messages].map((message) => [message.i, message]));
  const messages = [...byIndex.values()].sort((a, b) => a.i - b.i);
  return { ...next, from: Math.min(before.from, next.from), to: Math.max(before.to, next.to), messages };
}

function More({ icon, onPress, children }: { icon: typeof RiArrowUpSLine; onPress: () => void; children: string }) {
  return <div className="flex justify-center py-2"><Button variant="secondary" size="xs" leadingIcon={icon} onClick={onPress}>{children}</Button></div>;
}

function Message({ message, marked, ref }: { message: SessionMessage; marked: boolean; ref?: React.Ref<HTMLLIElement> | undefined }) {
  if (message.role === "note") {
    return <li ref={ref} className="px-2 text-center text-caption-1-regular whitespace-pre-wrap text-text-tertiary line-clamp-3">{message.text}</li>;
  }
  if (message.tool) {
    return (
      <li ref={ref} className={cx("rounded-xl border px-3 py-2", marked ? "border-accent-500 bg-accent-500/10" : "border-separator-border")}>
        <details open={marked}>
          <summary className="flex cursor-pointer items-center gap-1.5 text-caption-1-semibold text-text-secondary outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">
            <RiToolsLine size={13} aria-hidden="true" className="text-foreground-icon-tertiary" />
            <span className="truncate font-mono">{message.tool.name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/u, "")}</span>
            {marked ? <Chip variant="caption" color="blue" className="ms-auto">This decision</Chip> : null}
          </summary>
          <pre className="mt-2 max-h-60 overflow-auto rounded-lg bg-background-primary-default p-2 font-mono text-caption-1-regular whitespace-pre-wrap text-text-secondary">{message.tool.input}</pre>
          {message.tool.result ? <pre className="mt-1.5 max-h-60 overflow-auto rounded-lg bg-background-primary-default p-2 font-mono text-caption-1-regular whitespace-pre-wrap text-text-tertiary">{message.tool.result}</pre> : null}
        </details>
      </li>
    );
  }
  const user = message.role === "user";
  const thinking = message.role === "thinking";
  return (
    <li ref={ref} className={cx("flex flex-col gap-1", user && "items-end")}>
      <span className="inline-flex items-center gap-1 text-caption-1-semibold text-text-tertiary">
        {user ? <RiUserLine size={12} aria-hidden="true" /> : <RiRobot2Line size={12} aria-hidden="true" />}
        {user ? "You" : thinking ? "Thinking" : "Agent"}
        {message.at ? <time dateTime={message.at} className="font-normal">{new Date(message.at).toLocaleTimeString(undefined, { timeStyle: "short" })}</time> : null}
      </span>
      <p className={cx(
        "max-w-[92%] rounded-2xl px-3 py-2 text-body-2-regular whitespace-pre-wrap break-words",
        user ? "bg-accent-500/12 text-text-primary" : thinking ? "italic text-text-tertiary" : "bg-background-tertiary-default text-text-primary",
      )}>
        {message.text}
      </p>
    </li>
  );
}
