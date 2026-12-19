// Conversations started from the board: the card's list of them, starting one, and the live panel
// where the owner watches the agent work, answers what it asks and writes to it. The computer runs
// the agents (connector/main.ts); the page sees what they do as they do it.
import { useEffect, useRef, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  RiAddLine,
  RiArrowRightSLine,
  RiBrainLine,
  RiCheckLine,
  RiCloseLine,
  RiDeleteBinLine,
  RiFileEditLine,
  RiFileTextLine,
  RiFileTransferLine,
  RiGlobalLine,
  RiLockLine,
  RiSearchLine,
  RiSendPlane2Line,
  RiStopCircleLine,
  RiTerminalBoxLine,
  RiToolsLine,
  type RemixiconComponentType,
} from "@remixicon/react";
import { Focusable } from "react-aria-components";
import type { SessionAgent, SessionMessage } from "../core/conversation.ts";
import type { PlanEntry, Run, RunItem, RunState } from "../core/run.ts";
import { api, cardApi, send, useCardRuns, useRun, type CardSession } from "./api.ts";
import { AgentIcon, agentName } from "./Conversation.tsx";
import { Markdown } from "./Markdown.tsx";
import { Panel, reportProblem } from "./ui.tsx";
import { Accordion, AccordionItem } from "@/components/base/accordion/accordion";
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

function RunDrawer({ runId, onClose }: { runId: string; onClose: () => void }) {
  const { run, items } = useRun(runId);
  const bottom = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  // Keeps the newest in view while the agent streams, unless the owner scrolled up to read.
  useEffect(() => {
    if (follow.current) bottom.current?.scrollIntoView({ block: "end" });
  }, [items]);
  const working = run?.state === "working" || run?.state === "starting";
  const plan = items.find((item) => item.kind === "plan")?.plan ?? null;
  const shown = items.filter((item) => item.kind !== "plan");
  const lastText = shown.at(-1);
  const streaming = working && (lastText?.kind === "assistant" || lastText?.kind === "thinking");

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
          <DrawerBody className="pt-3">
            <div
              className="grid gap-3"
              onWheel={(event) => { if (event.deltaY < 0) follow.current = false; }}
              onTouchMove={() => { follow.current = false; }}
            >
              {run.continues && run.sessionId ? <History agent={run.agent} sessionId={run.sessionId} before={run.createdAt} /> : null}
              {plan?.length ? <Plan entries={plan} /> : null}
              <ol className="grid gap-3">
                <AnimatePresence initial={false}>
                  {shown.map((item, index) => <Item key={item.key} item={item} run={run} live={streaming && index === shown.length - 1} />)}
                </AnimatePresence>
              </ol>
              {working && !streaming ? <p className="flex items-center gap-2 text-caption-1-regular text-text-tertiary"><Spinner size="xs" aria-hidden />Working…</p> : null}
              {run.state === "failed" && run.error ? <p role="status" className="rounded-xl bg-background-tertiary-default px-3 py-2 text-body-2-regular text-text-error-primary">{run.error}</p> : null}
              <div ref={bottom} onPointerEnter={() => { follow.current = true; }} />
            </div>
          </DrawerBody>
          <DrawerFooter className="block pb-4">
            <Composer run={run} onSent={() => { follow.current = true; }} />
          </DrawerFooter>
        </>
      ) : (
        <div className="flex flex-1 items-center justify-center"><Spinner /></div>
      )}
    </Drawer>
  );
}

// ---------- a session begun in a terminal ----------

/** How many of a session's last messages show first; "Show earlier" adds as many again. */
const PAGE = 120;

/** The archive's messages, drawn like a live conversation's items. */
function archiveItems(messages: SessionMessage[]): RunItem[] {
  return messages.map((message): RunItem => {
    const base = { seq: message.i, rev: 0, key: `archive:${message.i}`, at: message.at ?? "" };
    if (message.role === "tool" && message.tool) {
      const name = message.tool.name.replace(/^mcp__[^_]+(?:_[^_]+)*?__/u, "");
      return { ...base, kind: "tool", tool: { title: name, toolKind: "other", status: "completed", input: message.tool.input, output: message.tool.result ?? "", paths: [] } };
    }
    if (message.role === "note") return { ...base, kind: "notice", text: message.text };
    return { ...base, kind: message.role, text: message.text };
  });
}

/** The archived part of a session: the last messages, and the earlier ones on request. */
function useArchive(agent: SessionAgent, sessionId: string, before?: string) {
  const [state, setState] = useState<{ items: RunItem[]; from: number } | null>(null);
  const load = async (last: number) => {
    const query = new URLSearchParams({ last: String(last), ...(before ? { before } : {}) });
    const window = await api<{ from: number; messages: SessionMessage[] }>(`/sessions/${encodeURIComponent(agent)}/${encodeURIComponent(sessionId)}?${query}`);
    setState({ items: archiveItems(window.messages), from: window.from });
  };
  useEffect(() => {
    load(PAGE).catch((failure: unknown) => reportProblem(failure, "The conversation did not load"));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [agent, sessionId, before]);
  const more = () => { if (state) load(state.items.length + PAGE).catch((failure: unknown) => reportProblem(failure, "The conversation did not load")); };
  return { items: state?.items ?? null, earlier: state ? state.from > 0 : false, more };
}

function ArchiveList({ agent, items, earlier, more }: { agent: SessionAgent; items: RunItem[] | null; earlier: boolean; more: () => void }) {
  if (!items) return <div className="flex justify-center py-6"><Spinner /></div>;
  const shape = { agent } as Run;
  return (
    <>
      {earlier ? <Button variant="secondary" size="small" className="justify-self-center" onClick={more}>Show earlier</Button> : null}
      <ol className="grid gap-3">{items.map((item) => <Item key={item.key} item={item} run={shape} live={false} />)}</ol>
    </>
  );
}

/** What was said in the terminal before the board took the session over. */
function History({ agent, sessionId, before }: { agent: SessionAgent; sessionId: string; before: string }) {
  const { items, earlier, more } = useArchive(agent, sessionId, before);
  return (
    <>
      <ArchiveList agent={agent} items={items} earlier={earlier} more={more} />
      <p className="flex items-center gap-3 text-caption-1-regular text-text-tertiary before:h-px before:flex-1 before:bg-separator-border after:h-px after:flex-1 after:bg-separator-border">Continued on the board</p>
    </>
  );
}

/**
 * A session begun in a terminal, as a chat. Writing here takes it over: the computer resumes the
 * same session, and it carries on as a conversation of this card.
 */
function SessionDrawer({ boardId, cardId, session, offline, onClose, onContinued }: { boardId: string; cardId: string; session: CardSession; offline: boolean; onClose: () => void; onContinued: (run: Run) => void }) {
  const { items, earlier, more } = useArchive(session.agent, session.sessionId);
  const bottom = useRef<HTMLDivElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (items && first.current) { first.current = false; bottom.current?.scrollIntoView({ block: "end" }); }
  }, [items]);
  // A session written to in the last minutes may still be open in a terminal.
  const recent = session.updatedAt ? Date.now() - Date.parse(session.updatedAt) < 15 * 60_000 : false;
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  async function continueHere() {
    if (!text.trim() || busy) return;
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
      <DrawerBody className="pt-3">
        <div className="grid gap-3">
          <ArchiveList agent={session.agent} items={items} earlier={earlier} more={more} />
          <div ref={bottom} />
        </div>
      </DrawerBody>
      <DrawerFooter className="grid gap-2 pb-4">
        <p className="text-caption-1-regular text-text-tertiary">
          {offline ? "The computer is offline: the session continues here once it is back." : recent ? "Written to in the last minutes: if it is still open in a terminal, close it there first." : "Writing here continues this session on your computer."}
        </p>
        <div className="flex items-end gap-2">
          <Textarea aria-label="Message to the agent" className="flex-1" rows={1} autoResize maxRows={8} value={text} placeholder="Continue here" isDisabled={offline} onChange={setText} onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void continueHere(); } }} />
          <Button variant="primary" iconOnly leadingIcon={RiSendPlane2Line} aria-label="Continue here" isDisabled={offline || !text.trim() || busy} onClick={() => void continueHere()} />
        </div>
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

const TOOL_ICONS: Record<string, RemixiconComponentType> = {
  read: RiFileTextLine,
  edit: RiFileEditLine,
  delete: RiDeleteBinLine,
  move: RiFileTransferLine,
  search: RiSearchLine,
  execute: RiTerminalBoxLine,
  think: RiBrainLine,
  fetch: RiGlobalLine,
};

function Item({ item, run, live }: { item: RunItem; run: Run; live: boolean }) {
  const reduce = useReducedMotion();
  const motionProps = reduce ? {} : { initial: { opacity: 0, y: 6 }, animate: { opacity: 1, y: 0 }, transition: { duration: 0.18, ease: "easeOut" as const } };
  if (item.kind === "user") {
    return (
      <motion.li {...motionProps} className="flex justify-end">
        <p className="max-w-[88%] rounded-2xl bg-accent-500/12 px-3 py-2 text-body-2-regular whitespace-pre-wrap break-words text-text-primary">{item.text}</p>
      </motion.li>
    );
  }
  if (item.kind === "assistant") {
    return (
      <motion.li {...motionProps} className="grid gap-1">
        <span className="inline-flex items-center gap-1.5 text-caption-1-semibold text-text-tertiary"><AgentIcon agent={run.agent} size={12} />{agentName(run.agent)}</span>
        <div className={cx("text-body-2-regular text-text-primary", live && "bc-caret")}><Markdown>{item.text ?? ""}</Markdown></div>
      </motion.li>
    );
  }
  if (item.kind === "thinking") {
    return (
      <motion.li {...motionProps} className={cx("border-s-2 border-separator-border ps-3 text-body-2-regular whitespace-pre-wrap text-text-tertiary", live ? "line-clamp-4" : "line-clamp-2")}>
        {item.text}
      </motion.li>
    );
  }
  if (item.kind === "tool" && item.tool) return <motion.li {...motionProps}><ToolRow tool={item.tool} /></motion.li>;
  if (item.kind === "permission" && item.permission) return <motion.li {...motionProps}><Permission item={item} run={run} /></motion.li>;
  return <motion.li {...motionProps} className="text-center text-caption-1-regular text-text-tertiary">{item.text}</motion.li>;
}

function ToolRow({ tool }: { tool: NonNullable<RunItem["tool"]> }) {
  const Icon = TOOL_ICONS[tool.toolKind] ?? RiToolsLine;
  const running = tool.status === "pending" || tool.status === "in_progress";
  const status = running ? <Spinner size="xs" aria-label="Running" /> : tool.status === "failed" ? <RiCloseLine size={14} aria-label="Failed" className="text-text-error-primary" /> : <RiCheckLine size={14} aria-label="Done" className="text-state-success-text" />;
  const title = (
    <span className="flex min-w-0 items-center gap-2">
      <Icon size={14} aria-hidden="true" className="shrink-0 text-foreground-icon-tertiary" />
      <span className="truncate font-mono text-body-2-regular text-text-primary">{tool.title}</span>
      <span className="ms-auto flex shrink-0 items-center">{status}</span>
    </span>
  );
  if (!tool.input && !tool.output) return <div className="px-3 py-2">{title}</div>;
  return (
    <Accordion variant="contained">
      <AccordionItem id="call" title={title}>
        {tool.input && tool.input !== tool.title ? <pre className="font-mono text-caption-1-regular whitespace-pre-wrap break-words text-text-secondary">{tool.input}</pre> : null}
        {tool.output ? <pre className="mt-2 max-h-80 overflow-y-auto font-mono text-caption-1-regular whitespace-pre-wrap break-words text-text-tertiary">{tool.output}</pre> : null}
      </AccordionItem>
    </Accordion>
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

function Composer({ run, onSent }: { run: Run; onSent: () => void }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const working = run.state === "working" || run.state === "starting" || run.state === "waiting";
  async function sendMessage() {
    if (!text.trim() || busy) return;
    setBusy(true);
    try {
      await send(`/runs/${run.id}/messages`, "POST", { text });
      setText("");
      onSent();
    } catch (failure) {
      reportProblem(failure, "The message was not sent");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="flex items-end gap-2">
      <Textarea
        aria-label="Message to the agent"
        className="flex-1"
        rows={1}
        autoResize
        maxRows={8}
        value={text}
        placeholder={working ? "It takes this when the turn ends" : "Write to the agent"}
        onChange={setText}
        onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey) { event.preventDefault(); void sendMessage(); } }}
      />
      {working ? <Button variant="secondary" iconOnly leadingIcon={RiStopCircleLine} aria-label="Stop the agent" onClick={() => send(`/runs/${run.id}/cancel`, "POST").catch((failure: unknown) => reportProblem(failure, "Could not stop it"))} /> : null}
      <Button variant="primary" iconOnly leadingIcon={RiSendPlane2Line} aria-label="Send" isDisabled={!text.trim() || busy} onClick={() => void sendMessage()} />
    </div>
  );
}
