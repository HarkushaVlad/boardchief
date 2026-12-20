// The agents' conversations as the board keeps them: archived from Claude Code and Codex on the
// owner's computer. A card lists the sessions that worked with it; a decision opens the session it was
// recorded in, at that place. Both open the same read-only drawer, drawn as a chat (Thread.tsx), that
// grows while the session goes on. The board starts no conversations: the agents run in their own apps.
import { useCallback, useEffect, useRef, useState } from "react";
import { RiArrowDownSLine, RiArrowRightSLine, RiArrowUpSLine, RiCheckLine, RiClaudeLine, RiExternalLinkLine, RiFileCopyLine, RiOpenaiLine, RiRobot2Line } from "@remixicon/react";
import type { SessionAgent, SessionMessage, SessionMeta } from "../core/conversation.ts";
import { api, useSessionGrowth, type CardSession } from "./api.ts";
import { Thread } from "./Thread.tsx";
import { Panel, reportProblem } from "./ui.tsx";
import { Button, buttonStyles } from "@/components/base/buttons/button";
import { cx } from "@/utils/cx";
import { LinkButton } from "@/components/base/buttons/link-button";
import { Chip } from "@/components/base/badges/chip";
import { Drawer, DrawerBody, DrawerHeader } from "@/components/base/drawer/drawer";
import { Spinner } from "@/components/base/spinner/spinner";

const AGENTS: Record<string, string> = { "claude-code": "Claude Code", codex: "Codex" };

/** Who spoke or recorded it: Claude Code, Codex, or an agent the page does not know. */
export function AgentIcon({ agent, size = 14, className }: { agent: string; size?: number; className?: string }) {
  const Icon = agent === "claude-code" ? RiClaudeLine : agent === "codex" ? RiOpenaiLine : RiRobot2Line;
  return <Icon size={size} aria-hidden="true" className={className} />;
}

export const agentName = (agent: string) => AGENTS[agent] ?? agent;

const at = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

// ---------- the card's sessions ----------

/** The agents' sessions that worked with the card, newest first. */
export function Conversations({ sessions }: { sessions: CardSession[] | null }) {
  const [open, setOpen] = useState<CardSession | null>(null);
  if (!sessions?.length) return null;
  return (
    <Panel title={`Conversations · ${sessions.length}`}>
      <ul className="-mx-2 grid">
        {sessions.map((session) => (
          <li key={session.sessionId}>
            <button
              type="button"
              onClick={() => setOpen(session)}
              className="flex w-full cursor-pointer items-center gap-3 rounded-xl px-2 py-2 text-start outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
            >
              <span className="flex size-8 shrink-0 items-center justify-center rounded-full border border-border-button-default bg-background-primary-default text-foreground-icon-secondary">
                <AgentIcon agent={session.agent} size={16} className="block" />
              </span>
              <span className="grid min-w-0 flex-1">
                <span className="truncate text-body-medium text-text-primary">{session.title ?? `${agentName(session.agent)} session`}</span>
                <span className="truncate text-caption-1-regular text-text-tertiary">
                  {[agentName(session.agent), session.updatedAt ? at(session.updatedAt) : null, session.otherCards ? `and ${session.otherCards} other ${session.otherCards === 1 ? "card" : "cards"}` : null].filter(Boolean).join(" · ")}
                </span>
              </span>
              <RiArrowRightSLine size={16} aria-hidden="true" className="shrink-0 text-foreground-icon-tertiary rtl:-scale-x-100" />
            </button>
          </li>
        ))}
      </ul>
      {open ? <SessionDrawer agent={open.agent} sessionId={open.sessionId} onClose={() => setOpen(null)} /> : null}
    </Panel>
  );
}

// ---------- one session ----------

interface Window { meta: SessionMeta; total: number; from: number; to: number; messages: SessionMessage[] }

/** How many messages a window adds: the last ones first, earlier or later on request. */
const PAGE = 120;

function merge(before: Window, next: Window): Window {
  const byIndex = new Map([...before.messages, ...next.messages].map((message) => [message.i, message]));
  const messages = [...byIndex.values()].sort((a, b) => a.i - b.i);
  return { ...next, from: Math.min(before.from, next.from), to: Math.max(before.to, next.to), messages };
}

/**
 * A stretch of a session: around a message, or its end. While the end is on screen, what the agent
 * says next joins it as the computer uploads it.
 */
function useSessionWindow(agent: SessionAgent, sessionId: string, around: number | undefined) {
  const [window, setWindow] = useState<Window | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const latest = useRef<Window | null>(null);
  latest.current = window;
  const load = useCallback(async (query: string, fresh = false) => {
    try {
      const next = await api<Window>(`/sessions/${encodeURIComponent(agent)}/${encodeURIComponent(sessionId)}?${query}`);
      setWindow((before) => (before && !fresh ? merge(before, next) : next));
    } catch (failure) {
      setProblem(failure instanceof Error ? failure.message : String(failure));
    }
  }, [agent, sessionId]);
  useEffect(() => { void load(around === undefined ? `last=${PAGE}` : `around=${around}`, true); }, [load, around]);
  useSessionGrowth((grownAgent, grownSession) => {
    const shown = latest.current;
    if (grownAgent !== agent || grownSession !== sessionId || !shown || shown.to < shown.total) return;
    void load(`from=${shown.to}`);
  });
  return {
    window,
    problem,
    earlier: () => { if (window) void load(`from=${Math.max(0, window.from - PAGE)}&to=${window.from}`); },
    later: () => { if (window) void load(`from=${window.to}&to=${window.to + PAGE}`); },
  };
}

/**
 * Where a decision was made, from the call that recorded it: the owner's last message before it when
 * the owner decided, the agent's last words before it when the agent did. The call itself is only
 * the record.
 */
function madeAt(messages: SessionMessage[], call: number, by: "owner" | "agent"): number {
  const role = by === "owner" ? "user" : "assistant";
  return messages.findLast((message) => message.i <= call && message.role === role && message.text.trim())?.i ?? call;
}

/**
 * A session in a side drawer, read-only. `around` opens it at a message (the call that recorded a
 * decision) and marks with `mark` the message where it was made, said by `by`; without it the
 * drawer opens at the end.
 */
export function SessionDrawer({ agent, sessionId, around, mark, by = "agent", reference, onClose }: {
  agent: SessionAgent;
  sessionId: string;
  around?: number | undefined;
  mark?: string | undefined;
  by?: "owner" | "agent" | undefined;
  /** A boardchief: reference to copy for an agent. */
  reference?: string | undefined;
  onClose: () => void;
}) {
  const { window, problem, earlier, later } = useSessionWindow(agent, sessionId, around);
  const marked = useRef<HTMLLIElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  // Brought into view once, when the first window arrives: the marked place, or the end.
  const shown = Boolean(window);
  useEffect(() => {
    if (!shown) return;
    if (around === undefined) bottom.current?.scrollIntoView({ block: "end" });
    else marked.current?.scrollIntoView({ block: "center" });
  }, [shown, around]);

  const meta = window?.meta;
  const facts = [agentName(agent), meta?.models?.at(-1), meta?.gitBranch ? `branch ${meta.gitBranch}` : null].filter((fact): fact is string => Boolean(fact));
  return (
    <Drawer isOpen onOpenChange={(open) => { if (!open) onClose(); }} size="lg" aria-label="Conversation">
      <DrawerHeader
        title={<span className="inline-flex min-w-0 items-center gap-2"><AgentIcon agent={agent} size={16} className="shrink-0 text-foreground-icon-secondary" /><span className="truncate">{meta?.title ?? `${agentName(agent)} session`}</span></span>}
        description={meta?.startedAt ? at(meta.startedAt) : undefined}
      >
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          {facts.map((fact) => <Chip key={fact} variant="caption" color="soft">{fact}</Chip>)}
          {reference ? (
            <LinkButton
              variant="secondary"
              size="xs"
              leadingIcon={RiFileCopyLine}
              className="ms-auto"
              onClick={() => navigator.clipboard.writeText(reference).then(() => undefined, (failure: unknown) => reportProblem(failure, "Could not copy"))}
            >
              Copy for an agent
            </LinkButton>
          ) : null}
        </div>
        <ContinueIn agent={agent} sessionId={sessionId} cwd={meta?.cwd} />
      </DrawerHeader>
      <DrawerBody className="pt-4">
        {problem ? <p className="py-6 text-body-regular text-text-error-primary">{problem}</p> : null}
        {!window && !problem ? <div className="flex justify-center py-10"><Spinner /></div> : null}
        {window ? (
          <div className="flex flex-col gap-5">
            {window.from > 0 ? <More icon={RiArrowUpSLine} onPress={earlier}>{`${window.from} earlier messages`}</More> : null}
            <Thread messages={window.messages} mark={around !== undefined && mark ? { message: madeAt(window.messages, around, by), label: mark, ref: marked } : undefined} />
            {window.to < window.total ? <More icon={RiArrowDownSLine} onPress={later}>{`${window.total - window.to} later messages`}</More> : null}
            <div ref={bottom} />
          </div>
        ) : null}
      </DrawerBody>
    </Drawer>
  );
}

/** A path as one shell word. */
const shellWord = (text: string) => (/^[\w@%+=:,./-]+$/u.test(text) ? text : `'${text.replace(/'/gu, "'\\''")}'`);

/** The command that continues the session in a terminal, in its own folder. */
function resumeCommand(agent: SessionAgent, sessionId: string, cwd: string | null | undefined) {
  const resume = agent === "codex" ? `codex resume ${sessionId}` : `claude --resume ${sessionId}`;
  return cwd ? `cd ${shellWord(cwd)} && ${resume}` : resume;
}

/**
 * Where to go on with the session: the command for a terminal, and the Codex app, which opens a
 * thread by its id (Claude's apps open no session by id).
 */
function ContinueIn({ agent, sessionId, cwd }: { agent: SessionAgent; sessionId: string; cwd: string | null | undefined }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  const command = resumeCommand(agent, sessionId, cwd);
  return (
    <div className="mt-3 flex items-center gap-2">
      <code dir="ltr" title={command} className="min-w-0 flex-1 truncate rounded-lg bg-background-secondary-default px-2.5 py-1.5 font-mono text-caption-1-regular text-text-secondary">{command}</code>
      <Button
        variant="secondary"
        size="small"
        leadingIcon={copied ? RiCheckLine : RiFileCopyLine}
        onClick={() => navigator.clipboard.writeText(command).then(() => setCopied(true), (failure: unknown) => reportProblem(failure, "Could not copy"))}
      >
        {copied ? "Copied" : "Copy command"}
      </Button>
      {agent === "codex" ? (
        <a href={`codex://threads/${encodeURIComponent(sessionId)}`} className={cx(buttonStyles.base, buttonStyles.size.small, buttonStyles.variant.secondary)}>
          <RiExternalLinkLine className={buttonStyles.icon.small} aria-hidden />
          <span className={buttonStyles.label.small}>Open in Codex</span>
        </a>
      ) : null}
    </div>
  );
}

function More({ icon, onPress, children }: { icon: typeof RiArrowUpSLine; onPress: () => void; children: string }) {
  return <Button variant="secondary" size="xs" className="self-center" leadingIcon={icon} onClick={onPress}>{children}</Button>;
}
