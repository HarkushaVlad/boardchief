// Conversations started from the board: the card's list of them, starting one, and the live panel
// where the owner watches the agent work, answers what it asks and writes to it. The computer runs
// the agents (connector/main.ts); the page sees what they do as they do it.
import { useCallback, useEffect, useRef, useState } from "react";
import {
  RiAddLine,
  RiArrowRightSLine,
  RiCheckLine,
  RiLockLine,
  RiSendPlane2Line,
} from "@remixicon/react";
import { Focusable } from "react-aria-components";
import type { SessionAgent, SessionMessage } from "../core/conversation.ts";
import type { PlanEntry, Run, RunItem, RunState } from "../core/run.ts";
import { api, cardApi, send, useCardRuns, useRun, useSessionGrowth, type CardSession } from "./api.ts";
import { ChatComposer } from "./ChatComposer.tsx";
import { Thread } from "./Thread.tsx";
import { AgentThinking } from "@/components/application/agent-thinking/agent-thinking";
import { AgentIcon, agentName } from "./Conversation.tsx";
import { Panel, reportProblem } from "./ui.tsx";
import { Chip, type ChipColor } from "@/components/base/badges/chip";
import { Button } from "@/components/base/buttons/button";
import { Drawer, DrawerBody, DrawerFooter, DrawerHeader } from "@/components/base/drawer/drawer";
import { Modal, ModalBody, ModalFooter, ModalHeader } from "@/components/base/modal/modal";
import { RadioCard } from "@/components/base/radio/radio-card";
import { RadioGroup } from "@/components/base/radio/radio";
import { Select, SelectItem } from "@/components/base/select/select";
import { Spinner } from "@/components/base/spinner/spinner";
import { Textarea } from "@/components/base/textarea/textarea";
import { Tooltip, TooltipTrigger } from "@/components/base/tooltip/tooltip";
import { cx } from "@/utils/cx";

const STATE: Record<RunState, { label: string; color: ChipColor }> = {
  starting: { label: "Starting", color: "blue" },
  working: { label: "Working", color: "blue" },
  waiting: { label: "Needs you", color: "orange" },
  idle: { label: "Your turn", color: "neutral" },
  failed: { label: "Stopped", color: "rose" },
};

const at = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });

/** The card's conversations with its agents, and the button that starts one. */
export function Conversations({ boardId, cardId }: { boardId: string; cardId: string }) {
  const data = useCardRuns(boardId, cardId);
  const [starting, setStarting] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  const [session, setSession] = useState<CardSession | null>(null);
  const offline = data !== null && !data.computer;
  // One list, newest first: conversations started here and the agents' own sessions in a terminal.
  const rows = data ? [
    ...data.runs.map((run) => ({ at: run.updatedAt, run, session: null })),
    ...data.sessions.map((entry) => ({ at: entry.updatedAt ?? "", run: null, session: entry })),
  ].sort((a, b) => b.at.localeCompare(a.at)) : [];
  const start = <Button variant="secondary" size="small" leadingIcon={RiAddLine} isDisabled={!data || offline} onClick={() => setStarting(true)}>New conversation</Button>;
  return (
    <Panel
      title={`Conversations${rows.length ? ` · ${rows.length}` : ""}`}
      action={offline ? (
        <TooltipTrigger>
          {/* A disabled button takes no hover: Focusable gives the tooltip something to hold. */}
          <Focusable><span tabIndex={0} className="rounded-lg outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">{start}</span></Focusable>
          <Tooltip>Your computer is offline: start the BoardChief connector on it.</Tooltip>
        </TooltipTrigger>
      ) : start}
    >
      {data && !rows.length ? (
        <p className="text-body-regular text-text-tertiary">
          {offline ? "No conversations yet. Agents run on your computer, which is offline now." : "No conversations yet. Start one to have Claude Code or Codex work on this card, here or from your phone."}
        </p>
      ) : null}
      <ul className="-mx-2 grid">
        {rows.map(({ run, session: entry }) => run ? (
          <li key={run.id}>
            <Row
              onPress={() => setOpen(run.id)}
              mark={<AgentMark agent={run.agent} working={run.state === "working" || run.state === "starting"} />}
              title={run.title ?? `${agentName(run.agent)} conversation`}
              meta={`${agentName(run.agent)} · ${at(run.updatedAt)}`}
              chip={<Chip variant="caption" color={STATE[run.state].color}>{STATE[run.state].label}</Chip>}
            />
          </li>
        ) : entry ? (
          <li key={entry.sessionId}>
            <Row
              onPress={() => setSession(entry)}
              mark={<AgentMark agent={entry.agent} working={false} />}
              title={entry.title ?? `${agentName(entry.agent)} session`}
              meta={`${agentName(entry.agent)} in a terminal${entry.updatedAt ? ` · ${at(entry.updatedAt)}` : ""}${entry.otherCards ? ` · and ${entry.otherCards} other ${entry.otherCards === 1 ? "card" : "cards"}` : ""}`}
              chip={<Chip variant="caption" color="soft">Terminal</Chip>}
            />
          </li>
        ) : null)}
      </ul>
      {starting ? <NewConversation boardId={boardId} cardId={cardId} onClose={() => setStarting(false)} onStarted={(run) => { setStarting(false); setOpen(run.id); }} /> : null}
      {open ? <RunDrawer runId={open} onClose={() => setOpen(null)} /> : null}
      {session ? <SessionDrawer boardId={boardId} cardId={cardId} session={session} offline={offline} onClose={() => setSession(null)} onContinued={(run) => { setSession(null); setOpen(run.id); }} /> : null}
    </Panel>
  );
}

function Row({ onPress, mark, title, meta, chip }: { onPress: () => void; mark: React.ReactNode; title: string; meta: string; chip: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onPress}
      className="flex w-full items-center gap-3 rounded-xl px-2 py-2 text-start outline-none transition-colors duration-150 hover:bg-background-secondary-hover focus-visible:ring-2 focus-visible:ring-border-focus-ring"
    >
      {mark}
      <span className="grid min-w-0 flex-1">
        <span className="truncate text-body-medium text-text-primary">{title}</span>
        <span className="truncate text-caption-1-regular text-text-tertiary">{meta}</span>
      </span>
      {chip}
      <RiArrowRightSLine size={16} aria-hidden="true" className="shrink-0 text-foreground-icon-tertiary rtl:-scale-x-100" />
    </button>
  );
}

/** The agent's logo; while it works, a ring turns around it. */
export function AgentMark({ agent, working, size = "md" }: { agent: string; working: boolean; size?: "sm" | "md" }) {
  return (
    <span className={cx("relative flex shrink-0 items-center justify-center rounded-full border border-border-button-default bg-background-primary-default text-foreground-icon-secondary", size === "md" ? "size-8" : "size-6")}>
      <AgentIcon agent={agent} size={size === "md" ? 16 : 13} className="block" />
      {working ? <span aria-hidden="true" className="absolute -inset-0.75 animate-spin rounded-full border-2 border-transparent border-t-accent-500 motion-reduce:animate-none [animation-duration:1.4s]" /> : null}
    </span>
  );
}

function NewConversation({ boardId, cardId, onClose, onStarted }: { boardId: string; cardId: string; onClose: () => void; onStarted: (run: Run) => void }) {
  const [agent, setAgent] = useState<SessionAgent>("claude-code");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  async function start() {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      const { run } = await send<{ run: Run }>(cardApi(boardId, cardId, "/runs"), "POST", { agent, text });
      onStarted(run);
    } catch (failure) {
      reportProblem(failure, "The conversation did not start");
      setBusy(false);
    }
  }
  return (
    <Modal isOpen onOpenChange={(open) => { if (!open) onClose(); }} size="md">
      <ModalHeader title="New conversation" description="The agent works on your computer, in this board's project, with your own settings and permissions." />
      <ModalBody className="grid gap-4 pt-3">
        <RadioGroup aria-label="Agent" value={agent} onChange={(value) => setAgent(value as SessionAgent)} className="grid grid-cols-2 gap-2">
          {(["claude-code", "codex"] as const).map((entry) => (
            <RadioCard key={entry} value={entry} title={<span className="inline-flex items-center gap-2"><AgentIcon agent={entry} size={16} className="text-foreground-icon-secondary" />{agentName(entry)}</span>} />
          ))}
        </RadioGroup>
        <Textarea
          aria-label="What the agent should do"
          rows={4}
          autoResize
          maxRows={12}
          autoFocus
          value={text}
          placeholder="What should it do? It reads the card first."
          onChange={setText}
          onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); void start(); } }}
        />
      </ModalBody>
      <ModalFooter>
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button variant="primary" leadingIcon={RiSendPlane2Line} isDisabled={!text.trim() || busy} onClick={() => void start()}>Start</Button>
      </ModalFooter>
    </Modal>
  );
}

// ---------- the live conversation ----------

/** Keeps the newest in view as the thread grows, unless the owner scrolled up to read. */
function useFollow(growth: unknown) {
  const bottom = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    if (follow.current) bottom.current?.scrollIntoView({ block: "end" });
  }, [growth]);
  return {
    bottom,
    onWheel: (event: React.WheelEvent) => { if (event.deltaY < 0) follow.current = false; },
    onTouchMove: () => { follow.current = false; },
    onBottom: () => { follow.current = true; },
    resume: () => { follow.current = true; },
  };
}

function RunDrawer({ runId, onClose }: { runId: string; onClose: () => void }) {
  const { run, items } = useRun(runId);
  const follow = useFollow(items);
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const working = run?.state === "working" || run?.state === "starting";
  const plan = items.find((item) => item.kind === "plan")?.plan ?? null;
  const last = items.filter((item) => item.kind !== "plan").at(-1);
  // Between the owner's message and the agent's first word or step.
  const waitingForFirst = working && (!last || last.kind === "user" || last.kind === "notice");

  async function sendMessage() {
    if (!run) return;
    setBusy(true);
    try {
      await send(`/runs/${run.id}/messages`, "POST", { text });
      setText("");
      follow.resume();
    } catch (failure) {
      reportProblem(failure, "The message was not sent");
    } finally {
      setBusy(false);
    }
  }
  const stop = () => { if (run) send(`/runs/${run.id}/cancel`, "POST").catch((failure: unknown) => reportProblem(failure, "Could not stop it")); };

  return (
    <Drawer isOpen onOpenChange={(open) => { if (!open) onClose(); }} size="lg" aria-label="Conversation">
      {run ? (
        <>
          <DrawerHeader
            title={<span className="inline-flex items-center gap-2"><AgentMark agent={run.agent} working={working} size="sm" />{run.title ?? `${agentName(run.agent)} conversation`}</span>}
            description={`${agentName(run.agent)} · started ${at(run.createdAt)}`}
          >
            <RunSettings run={run} />
          </DrawerHeader>
          <DrawerBody className="pt-4">
            <div className="flex flex-col gap-5" onWheel={follow.onWheel} onTouchMove={follow.onTouchMove}>
              {run.continues && run.sessionId ? <History agent={run.agent} sessionId={run.sessionId} before={run.createdAt} /> : null}
              {plan?.length ? <Plan entries={plan} /> : null}
              <Thread items={items} live={working} renderPermission={(item) => <Permission item={item} run={run} />} />
              {waitingForFirst ? <AgentThinking variant="wave" tone="subtle" label="Working" /> : null}
              {run.state === "failed" && run.error ? <p role="status" className="rounded-xl bg-background-secondary-default px-3 py-2 text-body-2-regular text-text-error-primary">{run.error}</p> : null}
              <div ref={follow.bottom} onPointerEnter={follow.onBottom} />
            </div>
          </DrawerBody>
          <DrawerFooter className="block pb-3">
            <ChatComposer
              value={text}
              onValueChange={setText}
              onSubmit={() => void sendMessage()}
              onStop={stop}
              busy={busy}
              working={working || run.state === "waiting"}
              placeholder={working ? "It reads this when the turn ends" : "Write to the agent"}
              status={STATE[run.state].label}
              statusEnd={usageText(run)}
            />
          </DrawerFooter>
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center"><Spinner /></div>
      )}
    </Drawer>
  );
}

function usageText(run: Run) {
  if (!run.usage) return null;
  const share = run.usage.size ? `${Math.round((run.usage.used / run.usage.size) * 100)}% of context` : null;
  const cost = run.usage.cost !== null ? `$${run.usage.cost.toFixed(2)}` : null;
  return [share, cost].filter(Boolean).join(" · ") || null;
}

// ---------- a session begun in a terminal ----------

/** How many of a session's last messages show first; "Show earlier" adds as many again. */
const PAGE = 120;

/** The archive's messages as a thread's items; a call keeps its name and input for the thread to describe. */
function archiveItems(messages: SessionMessage[]): RunItem[] {
  return messages.map((message): RunItem => {
    const item = { seq: message.i, rev: 0, key: `archive:${message.i}`, at: message.at ?? "" };
    if (message.role === "tool" && message.tool) {
      return { ...item, kind: "tool", tool: { title: message.tool.name, toolKind: "call", status: "completed", input: message.tool.input, output: message.tool.result, paths: [] } };
    }
    if (message.role === "note") return { ...item, kind: "notice", text: message.text };
    return { ...item, kind: message.role, text: message.text };
  });
}

/**
 * The archived part of a session: its last messages, the earlier ones on request. A session still
 * going on in a terminal grows here as the computer uploads it; `before` keeps a fixed part.
 */
function useArchive(agent: SessionAgent, sessionId: string, before?: string) {
  const [state, setState] = useState<{ items: RunItem[]; from: number } | null>(null);
  const shown = useRef(PAGE);
  const load = useCallback(async () => {
    const query = new URLSearchParams({ last: String(shown.current), ...(before ? { before } : {}) });
    const window = await api<{ from: number; messages: SessionMessage[] }>(`/sessions/${encodeURIComponent(agent)}/${encodeURIComponent(sessionId)}?${query}`);
    setState({ items: archiveItems(window.messages), from: window.from });
  }, [agent, sessionId, before]);
  const fail = (failure: unknown) => reportProblem(failure, "The conversation did not load");
  useEffect(() => { shown.current = PAGE; load().catch(fail); }, [load]);
  useSessionGrowth((grownAgent, grownSession) => {
    if (before || grownAgent !== agent || grownSession !== sessionId) return;
    // The new messages join the ones on screen.
    shown.current += 40;
    load().catch(fail);
  });
  const more = () => { shown.current += PAGE; load().catch(fail); };
  return { items: state?.items ?? null, earlier: state ? state.from > 0 : false, more };
}

function ArchiveThread({ items, earlier, more }: { items: RunItem[] | null; earlier: boolean; more: () => void }) {
  if (!items) return <div className="flex justify-center py-6"><Spinner /></div>;
  return (
    <>
      {earlier ? <Button variant="secondary" size="small" className="self-center" onClick={more}>Show earlier</Button> : null}
      <Thread items={items} live={false} />
    </>
  );
}

/** What was said in the terminal before the board took the session over. */
function History({ agent, sessionId, before }: { agent: SessionAgent; sessionId: string; before: string }) {
  const { items, earlier, more } = useArchive(agent, sessionId, before);
  return (
    <>
      <ArchiveThread items={items} earlier={earlier} more={more} />
      <p className="flex items-center gap-3 text-caption-1-regular text-text-tertiary before:h-px before:flex-1 before:bg-separator-border after:h-px after:flex-1 after:bg-separator-border">Continued on the board</p>
    </>
  );
}

/**
 * A session begun in a terminal, as a chat that follows it while it goes on there. Writing here takes
 * it over: the computer resumes the same session, and it carries on as a conversation of this card.
 */
function SessionDrawer({ boardId, cardId, session, offline, onClose, onContinued }: { boardId: string; cardId: string; session: CardSession; offline: boolean; onClose: () => void; onContinued: (run: Run) => void }) {
  const { items, earlier, more } = useArchive(session.agent, session.sessionId);
  const follow = useFollow(items);
  // A session written to in the last minutes may still be open in a terminal.
  const recent = session.updatedAt ? Date.now() - Date.parse(session.updatedAt) < 15 * 60_000 : false;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  async function continueHere() {
    setBusy(true);
    try {
      const { run } = await api<{ run: Run }>(cardApi(boardId, cardId, "/runs"), { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ agent: session.agent, sessionId: session.sessionId, text }) });
      onContinued(run);
    } catch (failure) {
      reportProblem(failure, "The session did not continue");
      setBusy(false);
    }
  }
  return (
    <Drawer isOpen onOpenChange={(open) => { if (!open) onClose(); }} size="lg" aria-label="Conversation">
      <DrawerHeader
        title={<span className="inline-flex items-center gap-2"><AgentMark agent={session.agent} working={false} size="sm" />{session.title ?? `${agentName(session.agent)} session`}</span>}
        description={`${agentName(session.agent)} in a terminal${session.updatedAt ? ` · ${at(session.updatedAt)}` : ""}`}
      />
      <DrawerBody className="pt-4">
        <div className="flex flex-col gap-5" onWheel={follow.onWheel} onTouchMove={follow.onTouchMove}>
          <ArchiveThread items={items} earlier={earlier} more={more} />
          <div ref={follow.bottom} onPointerEnter={follow.onBottom} />
        </div>
      </DrawerBody>
      <DrawerFooter className="block pb-3">
        <ChatComposer
          value={text}
          onValueChange={setText}
          onSubmit={() => void continueHere()}
          busy={busy}
          disabled={offline}
          placeholder="Continue here"
          status={offline ? "The computer is offline" : recent ? "Still open in a terminal? Close it there first" : "Continues this session on your computer"}
        />
      </DrawerFooter>
    </Drawer>
  );
}

/** The agent's own settings for the session, as it reported them: model and effort. */
function RunSettings({ run }: { run: Run }) {
  const shown = run.config.filter((option) => option.category === "model" || option.category === "thought_level");
  const usage = run.usage ? `${Math.round((run.usage.used / run.usage.size) * 100)}% of context${run.usage.cost !== null ? ` · $${run.usage.cost.toFixed(2)}` : ""}` : null;
  if (!shown.length && !usage) return null;
  return (
    <div className="mt-2 flex flex-wrap items-center gap-2">
      {shown.map((option) => (
        <Select
          key={option.id}
          aria-label={option.name}
          size="sm"
          className="w-auto"
          value={option.value}
          onChange={(value) => send(`/runs/${run.id}/config`, "POST", { configId: option.id, value: String(value) }).catch((failure: unknown) => reportProblem(failure, `Could not change ${option.name.toLowerCase()}`))}
        >
          {option.options.map((choice) => <SelectItem key={choice.value} id={choice.value} textValue={choice.name}>{choice.name}</SelectItem>)}
        </Select>
      ))}
      {usage ? <span className="ms-auto text-caption-1-regular text-text-tertiary tabular-nums">{usage}</span> : null}
    </div>
  );
}

function Plan({ entries }: { entries: PlanEntry[] }) {
  const done = entries.filter((entry) => entry.status === "completed").length;
  return (
    <section className="grid gap-1.5 rounded-2xl border border-border-button-default bg-background-primary-default px-3 py-2.5">
      <h3 className="flex items-center justify-between text-caption-1-semibold text-text-secondary">Plan<span className="font-normal text-text-tertiary tabular-nums">{done} of {entries.length}</span></h3>
      <ol className="grid gap-1">
        {entries.map((entry, index) => (
          <li key={index} className={cx("flex items-start gap-2 text-body-2-regular", entry.status === "completed" ? "text-text-tertiary line-through" : "text-text-primary")}>
            <span className="mt-0.5 flex size-4 shrink-0 items-center justify-center">
              {entry.status === "completed" ? <RiCheckLine size={14} aria-hidden="true" className="text-state-success-text" /> : entry.status === "in_progress" ? <Spinner size="xs" aria-hidden /> : <span aria-hidden="true" className="size-2 rounded-full border border-border-button-hover" />}
            </span>
            {entry.content}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The agent asks before a step; the owner answers here, as in the terminal. */
function Permission({ item, run }: { item: RunItem; run: Run }) {
  const permission = item.permission!;
  const [busy, setBusy] = useState(false);
  const requestId = item.key.slice("permission:".length);
  const chosen = permission.options.find((option) => option.id === permission.answer);
  async function answer(optionId: string) {
    setBusy(true);
    try {
      await send(`/runs/${run.id}/permissions/${requestId}`, "POST", { optionId });
    } catch (failure) {
      reportProblem(failure, "The answer did not reach the agent");
      setBusy(false);
    }
  }
  return (
    <section className={cx("grid gap-2 rounded-2xl border px-3 py-2.5", permission.answer ? "border-border-button-default" : "border-accent-500 bg-background-primary-default")}>
      <h3 className="flex items-center gap-2 text-body-2-medium text-text-primary"><RiLockLine size={14} aria-hidden="true" className="text-foreground-icon-tertiary" />{agentName(run.agent)} asks: {permission.title}</h3>
      {permission.input && permission.input !== permission.title ? <pre className="max-h-40 overflow-y-auto font-mono text-caption-1-regular whitespace-pre-wrap break-words text-text-secondary">{permission.input}</pre> : null}
      {permission.answer ? (
        <p className="text-caption-1-regular text-text-tertiary">{permission.answer === "cancelled" ? "No answer: the turn ended." : `You chose: ${chosen?.name ?? permission.answer}`}</p>
      ) : (
        <div className="flex flex-wrap gap-2">
          {permission.options.map((option) => (
            <Button key={option.id} size="small" variant={option.kind.startsWith("allow") ? (option.kind === "allow_once" ? "primary" : "secondary") : "secondary"} isDisabled={busy} onClick={() => void answer(option.id)}>{option.name}</Button>
          ))}
        </div>
      )}
    </section>
  );
}
