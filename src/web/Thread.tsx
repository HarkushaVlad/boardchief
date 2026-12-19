// A conversation with an agent, drawn as a chat: the owner's messages, the agent's answers, and its
// work between them folded into one line of steps ("6 steps · Edited sync.ts") that opens to the
// list. Each step reads as a sentence ("Read sync.ts", "Ran the tests"), never as the call's JSON;
// only a command and its output, a diff or a thought open further.
//
// The same thread draws a conversation started from the board (live, from the computer's stream)
// and a session from a terminal (from the archive).
import { memo, useEffect, useState, type ReactNode } from "react";
import { motion, useReducedMotion } from "motion/react";
import {
  RiArrowDownSLine,
  RiBrainLine,
  RiCheckLine,
  RiChat3Line,
  RiCloseLine,
  RiDeleteBinLine,
  RiEditLine,
  RiFileCopyLine,
  RiFileTextLine,
  RiFlagLine,
  RiGlobalLine,
  RiImageLine,
  RiLayoutColumnLine,
  RiListCheck2,
  RiRobot2Line,
  RiSearchLine,
  RiSparklingLine,
  RiTerminalBoxLine,
  RiToolsLine,
  type RemixiconComponentType,
} from "@remixicon/react";
import { Button as AriaButton, Disclosure, DisclosurePanel, Heading } from "react-aria-components";
import type { Attachment, RunItem, ToolItem } from "../core/run.ts";
import { mediaUrl } from "./review.ts";
import { Markdown } from "./Markdown.tsx";
import { AgentThinking } from "@/components/application/agent-thinking/agent-thinking";
import { cx } from "@/utils/cx";

// ---------- what a step says ----------

export interface Step {
  icon: RemixiconComponentType;
  /** A sentence: "Read sync.ts", "Ran npm test". */
  label: string;
  /** What opens under it: a command, its output, a diff, a thought. Never a call's raw JSON. */
  command?: string | undefined;
  output?: string | undefined;
  status: ToolItem["status"];
}

const base = (path: string) => path.replace(/\/+$/u, "").split("/").at(-1) ?? path;
const clipLine = (text: string, max = 80) => {
  const line = text.trim().split("\n")[0] ?? "";
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
};
const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

function parse(input: string | null): Record<string, unknown> | null {
  if (!input) return null;
  try {
    const value = JSON.parse(input) as unknown;
    return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : null;
  } catch {
    return null;
  }
}

const str = (value: unknown) => (typeof value === "string" ? value : "");

/** The board's own tools, as what they did to the card. */
const BOARD_TOOLS: Record<string, (input: Record<string, unknown>) => string> = {
  get_card: () => "Read the card",
  get_board: () => "Read the board",
  list_boards: () => "Listed the boards",
  query_cards: () => "Looked through the cards",
  history: () => "Read the board's history",
  status: () => "Checked the board",
  update_card: () => "Updated the card",
  move_card: (input) => (str(input.status) ? `Moved the card to ${str(input.status)}` : "Moved the card"),
  create_card: (input) => (str(input.title) ? `Created the card “${clipLine(str(input.title), 60)}”` : "Created a card"),
  create_cards: () => "Created cards",
  record_decision: () => "Recorded a decision",
  read_decision: () => "Read a decision",
  ask_owner: () => "Handed the card over for review",
  launch_board: () => "Opened the board",
};

/**
 * A tool call by name and input, as one step: the agent's own tools (Claude Code's and Codex's), the
 * board's, and anything else by its name. Used for the archive, where calls come as name and JSON.
 */
export function describeCall(name: string, input: string | null, result: string | null): Step {
  const args = parse(input) ?? {};
  const short = name.replace(/^mcp__.+?__/u, "");
  const done = { status: "completed" as const };
  // The tool's own name follows the server's: mcp__boardchief__boardchief_get_card.
  const board = /(?:^|__)boardchief_([a-z]+(?:_[a-z]+)*)$/u.exec(name)?.[1];
  if (board) return { icon: RiLayoutColumnLine, label: BOARD_TOOLS[board]?.(args) ?? `Used ${board.replace(/_/gu, " ")}`, ...done };
  switch (short) {
    case "Bash":
    case "exec_command":
    case "shell":
    case "local_shell": {
      const command = str(args.command) || str(args.cmd) || (Array.isArray(args.command) ? (args.command as string[]).join(" ") : "");
      return { icon: RiTerminalBoxLine, label: str(args.description) || clipLine(command) || "Ran a command", command, output: result ?? undefined, ...done };
    }
    case "Read":
      return { icon: RiFileTextLine, label: `Read ${base(str(args.file_path) || str(args.path))}`, ...done };
    case "Write":
      return { icon: RiEditLine, label: `Wrote ${base(str(args.file_path))}`, ...done };
    case "Edit":
    case "MultiEdit":
    case "NotebookEdit":
      return { icon: RiEditLine, label: `Edited ${base(str(args.file_path) || str(args.notebook_path))}`, ...done };
    case "apply_patch":
      return { icon: RiEditLine, label: "Edited files", command: str(args.input) || input || undefined, ...done };
    case "Grep":
      return { icon: RiSearchLine, label: `Searched for “${clipLine(str(args.pattern), 50)}”`, ...done };
    case "Glob":
      return { icon: RiSearchLine, label: `Found files ${clipLine(str(args.pattern), 50)}`, ...done };
    case "WebSearch":
    case "web_search":
      return { icon: RiGlobalLine, label: `Searched the web for “${clipLine(str(args.query), 60)}”`, ...done };
    case "WebFetch":
      return { icon: RiGlobalLine, label: `Opened ${host(str(args.url))}`, ...done };
    case "TodoWrite":
    case "update_plan":
      return { icon: RiListCheck2, label: "Updated the plan", ...done };
    case "Task":
    case "Agent":
      return { icon: RiRobot2Line, label: str(args.description) ? `Asked a helper: ${clipLine(str(args.description), 60)}` : "Asked a helper agent", ...done };
    case "Skill":
      return { icon: RiSparklingLine, label: `Used the ${str(args.skill) || "a"} skill`, ...done };
    case "ToolSearch":
      return { icon: RiToolsLine, label: "Loaded tools", ...done };
    case "AskUserQuestion":
      return { icon: RiChat3Line, label: "Asked you a question", ...done };
    case "ExitPlanMode":
      return { icon: RiFlagLine, label: "Proposed a plan", ...done };
  }
  if (/^mcp__Claude_Browser__|^mcp__claude-in-chrome__/u.test(name)) return { icon: RiGlobalLine, label: `Used the browser (${short.replace(/_/gu, " ")})`, ...done };
  return { icon: RiToolsLine, label: `Used ${short.replace(/_/gu, " ")}`, ...done };
}

const KIND_ICONS: Record<string, RemixiconComponentType> = {
  read: RiFileTextLine,
  edit: RiEditLine,
  delete: RiDeleteBinLine,
  move: RiFileTextLine,
  search: RiSearchLine,
  execute: RiTerminalBoxLine,
  think: RiBrainLine,
  fetch: RiGlobalLine,
};

/** A live call, as the agent's adapter titled it; a call titled by its bare name reads like the archive's. */
function stepOf(tool: ToolItem): Step {
  // From the archive ("call"), or a live call its adapter titled by bare name.
  const named = tool.toolKind === "call" || /^mcp__|^[A-Z][A-Za-z]+$/u.test(tool.title);
  if (named) return { ...describeCall(tool.title, tool.input, tool.output), status: tool.status };
  // An MCP tool as Claude Code's adapter titles it: "server: tool_name".
  const mcp = /^([\w.-]+): ([a-z][\w]*)$/u.exec(tool.title);
  if (mcp) return { ...describeCall(`mcp__${mcp[1]}__${mcp[2]}`, tool.input, tool.output), status: tool.status };
  const label = tool.title.replace(/`/gu, "");
  const icon = KIND_ICONS[tool.toolKind] ?? RiToolsLine;
  if (tool.toolKind === "execute") return { icon, label, command: tool.input && tool.input !== label ? tool.input : undefined, output: tool.output ?? undefined, status: tool.status };
  if (tool.toolKind === "edit") return { icon, label, output: tool.output ?? undefined, status: tool.status };
  return { icon, label, status: tool.status };
}

// ---------- the thread ----------

type Block =
  | { type: "item"; item: RunItem }
  | { type: "steps"; key: string; items: RunItem[] };

/** The agent's work between two messages is one block of steps. */
function blocks(items: RunItem[]): Block[] {
  const out: Block[] = [];
  for (const item of items) {
    if (item.kind === "plan") continue;
    if (item.kind === "tool" || item.kind === "thinking") {
      const last = out.at(-1);
      if (last?.type === "steps") last.items.push(item);
      else out.push({ type: "steps", key: `steps:${item.key}`, items: [item] });
      continue;
    }
    out.push({ type: "item", item });
  }
  return out;
}

export function Thread({ boardId, items, live, renderPermission }: {
  boardId: string;
  items: RunItem[];
  /** The agent is at work: the last block is still growing. */
  live: boolean;
  renderPermission?: ((item: RunItem) => ReactNode) | undefined;
}) {
  const all = blocks(items);
  return (
    <ol className="flex flex-col gap-5">
      {all.map((block, index) => {
        const last = index === all.length - 1;
        if (block.type === "steps") return <li key={block.key}><Steps items={block.items} running={live && last} /></li>;
        const { item } = block;
        if (item.kind === "user") return <li key={item.key}><UserMessage boardId={boardId} text={item.text ?? ""} attachments={item.attachments ?? []} /></li>;
        if (item.kind === "assistant") return <li key={item.key}><AgentMessage text={item.text ?? ""} streaming={live && last} /></li>;
        if (item.kind === "permission") return <li key={item.key}>{renderPermission?.(item) ?? null}</li>;
        // The summary the agent carries over after compacting is long: folded, under the compaction line.
        if (item.text?.startsWith(SUMMARY)) return <li key={item.key}><CarriedOver text={item.text.slice(SUMMARY.length).trim()} /></li>;
        if (PICTURE_NOTE.test(item.text ?? "")) return null;
        return <li key={item.key} className="text-center text-caption-1-regular text-text-tertiary">{item.text}</li>;
      })}
    </ol>
  );
}

/** A picture in a message is a marker in the transcript ("[image]", "[Image #1]"); it shows as a chip. */
const PICTURE = /^\[(?:image|Image #\d+)\]$/u;

function UserMessage({ boardId, text, attachments }: { boardId: string; text: string; attachments: Attachment[] }) {
  const lines = text.split("\n");
  const pictures = lines.filter((line) => PICTURE.test(line.trim())).length;
  const words = lines.filter((line) => !PICTURE.test(line.trim())).join("\n").trim();
  if (!words && !pictures && !attachments.length) return null;
  return (
    <div className="ms-auto flex w-fit max-w-[85%] flex-col items-end gap-1.5">
      {attachments.length ? (
        <ul className="flex flex-wrap justify-end gap-1.5" aria-label="Attached">
          {attachments.map((entry, index) => (
            <li key={index}>
              {entry.kind === "picture" ? (
                <a href={mediaUrl(boardId, entry.media)} target="_blank" rel="noreferrer" className="block rounded-xl outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring">
                  <img src={mediaUrl(boardId, entry.media, true)} alt={entry.media.caption ?? entry.media.name} className="max-h-40 max-w-60 rounded-xl object-cover" />
                </a>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-full bg-background-secondary-default px-2.5 py-1 text-caption-1-medium text-text-secondary">
                  <RiFileTextLine aria-hidden className="size-3.5 text-foreground-icon-tertiary" />
                  {entry.name}
                </span>
              )}
            </li>
          ))}
        </ul>
      ) : null}
      {pictures ? (
        <span className="inline-flex items-center gap-1.5 rounded-full bg-background-secondary-default px-2.5 py-1 text-caption-1-medium text-text-secondary">
          <RiImageLine aria-hidden className="size-3.5 text-foreground-icon-tertiary" />
          {pictures === 1 ? "Picture" : `${pictures} pictures`}
        </span>
      ) : null}
      {words ? <p className="rounded-2xl bg-background-secondary-default px-3.5 py-2.5 text-body-regular break-words whitespace-pre-wrap text-text-primary">{words}</p> : null}
    </div>
  );
}

/** Where Claude Code saved a pasted picture: for the agent, not for the reader. */
const PICTURE_NOTE = /^\[Image: source: /u;

/** An answer: Markdown, a caret while it streams, and copy on hover. */
const AgentMessage = memo(function AgentMessage({ text, streaming }: { text: string; streaming: boolean }) {
  const reduce = useReducedMotion();
  if (!text) return null;
  return (
    <motion.div
      initial={reduce ? false : { opacity: 0, y: 4, filter: "blur(4px)" }}
      animate={{ opacity: 1, y: 0, filter: "blur(0px)" }}
      transition={{ duration: 0.32, ease: [0.22, 0.61, 0.36, 1] }}
      className="group/message flex flex-col gap-1"
    >
      <div className={cx("text-body-regular text-text-primary", streaming && "bc-caret")}><Markdown>{text}</Markdown></div>
      {streaming ? null : <CopyButton text={text} />}
    </motion.div>
  );
});

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <button
      type="button"
      aria-label={copied ? "Copied" : "Copy message"}
      title={copied ? "Copied" : "Copy message"}
      onClick={() => { navigator.clipboard.writeText(text).then(() => setCopied(true), () => undefined); }}
      className="flex size-7 cursor-pointer items-center justify-center rounded-md text-foreground-icon-tertiary opacity-0 transition-[opacity,color,background-color] duration-150 group-hover/message:opacity-100 hover:bg-background-secondary-default hover:text-foreground-icon-secondary focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-border-focus-ring focus-visible:outline-none"
    >
      {copied ? <RiCheckLine className="size-4" aria-hidden /> : <RiFileCopyLine className="size-4" aria-hidden />}
    </button>
  );
}

const TRIGGER = "group/trigger flex w-full cursor-pointer items-center gap-2 rounded-lg py-1 text-start outline-none focus-visible:ring-2 focus-visible:ring-border-focus-ring";
const CHEVRON = "size-4 shrink-0 text-foreground-icon-tertiary transition-transform duration-200";

/** The agent's work between messages: one line while it runs ("Reading sync.ts"), "6 steps" after. */
const SUMMARY = "Summary carried over after compaction:";

/** What the agent kept from before a compaction: one folded line, the summary on request. */
function CarriedOver({ text }: { text: string }) {
  return (
    <Disclosure className="group/summary">
      <Heading level={4} className="flex">
        <AriaButton slot="trigger" className={TRIGGER}>
          <span className="text-body-2-regular text-text-tertiary group-hover/trigger:text-text-secondary">Summary of the earlier part</span>
          <RiArrowDownSLine aria-hidden className={cx(CHEVRON, "group-data-[expanded]/summary:rotate-180")} />
        </AriaButton>
      </Heading>
      <DisclosurePanel className="h-(--disclosure-panel-height) overflow-clip transition-[height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none">
        <Markdown className="mt-2 rounded-xl bg-background-secondary-default px-3 py-2.5 text-body-2-regular text-text-secondary">{text}</Markdown>
      </DisclosurePanel>
    </Disclosure>
  );
}

function Steps({ items, running }: { items: RunItem[]; running: boolean }) {
  const steps = items.map((item): Step => item.kind === "thinking"
    ? { icon: RiBrainLine, label: "Thought it through", output: item.text ?? undefined, status: "completed" }
    : stepOf(item.tool!));
  const tools = steps.filter((step) => step.icon !== RiBrainLine);
  const current = steps.at(-1)!;
  const failed = steps.filter((step) => step.status === "failed").length;
  const summary = tools.length ? `${tools.length} ${tools.length === 1 ? "step" : "steps"}` : "Thought it through";
  return (
    <Disclosure className="group/steps">
      <Heading level={4} className="flex">
        <AriaButton slot="trigger" className={TRIGGER}>
          {running ? (
            <AgentThinking variant="wave" tone="subtle" label={current.icon === RiBrainLine ? "Thinking" : current.label} />
          ) : (
            <span className="flex min-w-0 items-center gap-2 text-body-2-regular text-text-tertiary group-hover/trigger:text-text-secondary">
              <span className="shrink-0">{summary}</span>
              {tools.length ? <span className="truncate">· {tools.at(-1)!.label}</span> : null}
              {failed ? <span className="shrink-0 text-text-error-primary">· {failed} failed</span> : null}
            </span>
          )}
          <RiArrowDownSLine aria-hidden className={cx(CHEVRON, "group-data-[expanded]/steps:rotate-180")} />
        </AriaButton>
      </Heading>
      <DisclosurePanel className="h-(--disclosure-panel-height) overflow-clip transition-[height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none">
        <ol className="ms-2 mt-1 flex flex-col border-s border-separator-border ps-3">
          {steps.map((step, index) => <li key={items[index]!.key}><StepRow step={step} /></li>)}
        </ol>
      </DisclosurePanel>
    </Disclosure>
  );
}

function StepRow({ step }: { step: Step }) {
  const Icon = step.icon;
  const line = (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <Icon aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" />
      <span className={cx("truncate text-body-2-regular", step.status === "failed" ? "text-text-error-primary" : "text-text-secondary")}>{step.label}</span>
      {step.status === "failed" ? <RiCloseLine aria-label="Failed" className="size-4 shrink-0 text-text-error-primary" /> : null}
    </span>
  );
  if (!step.command && !step.output) return <div className="flex py-1">{line}</div>;
  return (
    <Disclosure className="group/step">
      <Heading level={5} className="flex">
        <AriaButton slot="trigger" className={TRIGGER}>
          {line}
          <RiArrowDownSLine aria-hidden className={cx(CHEVRON, "group-data-[expanded]/step:rotate-180")} />
        </AriaButton>
      </Heading>
      <DisclosurePanel className="h-(--disclosure-panel-height) overflow-clip transition-[height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none">
        <div className="mb-2 grid gap-2 rounded-xl bg-background-secondary-default p-3" dir="ltr">
          {step.command ? <pre className="font-mono text-caption-1-regular whitespace-pre-wrap break-words text-text-primary">{step.command}</pre> : null}
          {step.output ? <pre className="max-h-72 overflow-y-auto font-mono text-caption-1-regular whitespace-pre-wrap break-words text-text-secondary">{step.output}</pre> : null}
        </div>
      </DisclosurePanel>
    </Disclosure>
  );
}
