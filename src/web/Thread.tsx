// An agent's conversation from the archive, drawn as a chat: the owner's messages, the agent's
// answers, and its work between them folded into one line of steps ("6 steps · Edited sync.ts") that
// opens to the list. Each step reads as a sentence ("Read sync.ts", "Ran the tests"), never as the
// call's JSON; only a command and its output, a diff or a thought open further. One message can be
// marked (the place a decision was recorded): it shows its label and opens if it is a step.
import { memo, useEffect, useState, type Ref } from "react";
import {
  RiArrowDownSLine,
  RiAttachment2,
  RiBrainLine,
  RiCheckLine,
  RiChat3Line,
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
import type { SessionMessage } from "../core/conversation.ts";
import { Markdown } from "./Markdown.tsx";
import { Chip } from "@/components/base/badges/chip";
import { cx } from "@/utils/cx";

// ---------- what a step says ----------

export interface Step {
  icon: RemixiconComponentType;
  /** A sentence: "Read sync.ts", "Ran npm test". */
  label: string;
  /** What opens under it: a command, its output, a diff, a thought. Never a call's raw JSON. */
  command?: string | undefined;
  output?: string | undefined;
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
  owner_replied: () => "Recorded your answer on the card",
  unsorted: () => "Read the unsorted notes",
  mark_sorted: () => "Marked notes as sorted",
  create_board: () => "Created a board",
  launch_board: () => "Opened the board",
};

/** What an agent does in its Claude Projects thread, besides posting: a post is a message. */
const THREAD_TOOLS: Record<string, (input: Record<string, unknown>) => Omit<Step, "icon">> = {
  update_progress_checklist: (input) => ({ label: "Updated the checklist", output: str(input.text) }),
  no_reply_needed: () => ({ label: "Had nothing to add" }),
  react: (input) => ({ label: `Reacted ${str(input.emoji)}`.trim() }),
  unreact: () => ({ label: "Took a reaction back" }),
  edit_message: (input) => ({ label: "Edited its message", output: str(input.text) }),
  read_thread: () => ({ label: "Read the thread" }),
  read_project_chat: () => ({ label: "Read the project's chat" }),
  read_messages_by_id: () => ({ label: "Read messages in the project" }),
  read_project_file: () => ({ label: "Read a project file" }),
  list_threads: () => ({ label: "Listed the project's threads" }),
  rename_thread: () => ({ label: "Renamed the thread" }),
  set_thread_resolved: (input) => ({ label: input.resolved === false ? "Reopened the thread" : "Marked the thread resolved" }),
};

/**
 * A tool call by name and input, as one step: the agent's own tools (Claude Code's, Codex's,
 * Antigravity's and OpenCode's), the
 * board's, and anything else by its name. Used for the archive, where calls come as name and JSON.
 */
export function describeCall(name: string, input: string | null, result: string | null): Step {
  const args = parse(input) ?? {};
  const short = name.replace(/^mcp__.+?__/u, "");
  // The tool's own name follows the server's: mcp__boardchief__boardchief_get_card, boardchief_boardchief_get_card.
  const board = /(?:^|__|_)boardchief_([a-z]+(?:_[a-z]+)*)$/u.exec(name)?.[1];
  if (board) return { icon: RiLayoutColumnLine, label: BOARD_TOOLS[board]?.(args) ?? `Used ${board.replace(/_/gu, " ")}` };
  if (name.startsWith("mcp__hearthbot__") && THREAD_TOOLS[short]) return { icon: RiChat3Line, ...THREAD_TOOLS[short](args) };
  switch (short) {
    case "send_message":
      if (str(args.Message)) return { icon: RiChat3Line, label: "Wrote to a helper agent", output: str(args.Message) };
      return { icon: RiChat3Line, label: str(args.session_id) === "@parent" ? "Wrote to the coordinator" : "Wrote to another session", output: str(args.message) };
    case "SendMessage":
      return { icon: RiChat3Line, label: `Wrote to ${clipLine(str(args.to), 60) || "another agent"}`, output: str(args.message) || undefined };
    case "SendUserFile":
      return { icon: RiAttachment2, label: `Sent you ${Array.isArray(args.files) ? (args.files as unknown[]).map((file) => base(str(file))).join(", ") : "a file"}` };
    case "Bash":
    case "bash":
    case "exec_command":
    case "shell":
    case "local_shell": {
      const command = str(args.command) || str(args.cmd) || (Array.isArray(args.command) ? (args.command as string[]).join(" ") : "");
      return { icon: RiTerminalBoxLine, label: str(args.description) || clipLine(command) || "Ran a command", command, output: result ?? undefined };
    }
    case "run_command":
      return { icon: RiTerminalBoxLine, label: str(args.toolSummary) || clipLine(str(args.CommandLine)) || "Ran a command", command: str(args.CommandLine), output: result ?? undefined };
    case "read_file":
    case "view_file":
      return { icon: RiFileTextLine, label: `Read ${base(str(args.Path) || str(args.AbsolutePath))}` };
    case "list_dir":
      return { icon: RiFileTextLine, label: `Listed ${base(str(args.Path) || str(args.DirectoryPath)) || "a folder"}` };
    case "write_file":
    case "write_to_file":
      return { icon: RiEditLine, label: `Wrote ${base(str(args.Path) || str(args.TargetFile))}` };
    case "edit_file":
    case "replace_file_content":
    case "multi_replace_file_content":
      return { icon: RiEditLine, label: `Edited ${base(str(args.Path) || str(args.TargetFile))}` };
    case "grep_search":
      return { icon: RiSearchLine, label: `Searched for “${clipLine(str(args.Query), 50)}”` };
    case "find_by_name":
      return { icon: RiSearchLine, label: `Found files ${clipLine(str(args.Pattern), 50)}` };
    case "search_web":
      return { icon: RiGlobalLine, label: `Searched the web for “${clipLine(str(args.query), 60)}”` };
    case "read_url_content":
      return { icon: RiGlobalLine, label: `Opened ${host(str(args.Url))}` };
    case "invoke_subagent":
      return { icon: RiRobot2Line, label: "Asked a helper agent" };
    case "Read":
    case "read":
      return { icon: RiFileTextLine, label: `Read ${base(str(args.file_path) || str(args.filePath) || str(args.path))}` };
    case "Write":
    case "write":
      return { icon: RiEditLine, label: `Wrote ${base(str(args.file_path) || str(args.filePath) || str(args.path))}` };
    case "Edit":
    case "edit":
    case "MultiEdit":
    case "multiedit":
    case "NotebookEdit":
      return { icon: RiEditLine, label: `Edited ${base(str(args.file_path) || str(args.filePath) || str(args.path) || str(args.notebook_path))}` };
    case "apply_patch":
      return { icon: RiEditLine, label: "Edited files", command: str(args.input) || str(args.patchText) || input || undefined };
    case "Grep":
    case "grep":
      return { icon: RiSearchLine, label: `Searched for “${clipLine(str(args.pattern), 50)}”` };
    case "Glob":
    case "glob":
      return { icon: RiSearchLine, label: `Found files ${clipLine(str(args.pattern), 50)}` };
    case "WebSearch":
    case "web_search":
    case "websearch":
      return { icon: RiGlobalLine, label: `Searched the web for “${clipLine(str(args.query), 60)}”` };
    case "WebFetch":
    case "webfetch":
      return { icon: RiGlobalLine, label: `Opened ${host(str(args.url))}` };
    case "TodoWrite":
    case "todowrite":
    case "update_plan":
      return { icon: RiListCheck2, label: "Updated the plan" };
    case "Task":
    case "task":
    case "Agent":
      return { icon: RiRobot2Line, label: str(args.description) ? `Asked a helper: ${clipLine(str(args.description), 60)}` : "Asked a helper agent" };
    case "Skill":
    case "skill":
      return { icon: RiSparklingLine, label: `Used the ${str(args.skill) || str(args.name) || "a"} skill` };
    case "ToolSearch":
      return { icon: RiToolsLine, label: "Loaded tools" };
    case "AskUserQuestion":
    case "question":
      return { icon: RiChat3Line, label: "Asked you a question" };
    case "ExitPlanMode":
      return { icon: RiFlagLine, label: "Proposed a plan" };
  }
  if (/^mcp__Claude_Browser__|^mcp__claude-in-chrome__/u.test(name)) return { icon: RiGlobalLine, label: `Used the browser (${short.replace(/_/gu, " ")})` };
  return { icon: RiToolsLine, label: `Used ${short.replace(/_/gu, " ")}` };
}

// ---------- the thread ----------

type Block =
  | { type: "message"; message: SessionMessage }
  | { type: "steps"; key: number; messages: SessionMessage[] };

/** The agent's work between two messages is one block of steps. */
function blocks(messages: SessionMessage[]): Block[] {
  const out: Block[] = [];
  for (const message of messages) {
    if (message.role === "tool" || message.role === "thinking") {
      const last = out.at(-1);
      if (last?.type === "steps") last.messages.push(message);
      else out.push({ type: "steps", key: message.i, messages: [message] });
      continue;
    }
    out.push({ type: "message", message });
  }
  return out;
}

/** A message marked in the thread: which one, what its label says, and a ref to bring it into view. */
export interface Mark {
  message: number;
  label: string;
  ref?: Ref<HTMLLIElement> | undefined;
}

export function Thread({ messages, mark }: { messages: SessionMessage[]; mark?: Mark | undefined }) {
  return (
    <ol className="flex flex-col gap-5">
      {blocks(messages).map((block) => {
        if (block.type === "steps") {
          const marked = mark && block.messages.some((message) => message.i === mark.message) ? mark : undefined;
          return <li key={`steps:${block.key}`} ref={marked?.ref}><Steps messages={block.messages} mark={marked} /></li>;
        }
        const { message } = block;
        const marked = mark?.message === message.i ? mark : undefined;
        return <li key={message.i} ref={marked?.ref} className="grid grid-cols-1 gap-1.5">{marked ? <MarkChip label={marked.label} end={message.role === "user"} /> : null}<MessageView message={message} /></li>;
      })}
    </ol>
  );
}

/** The label over a marked message, on the side the message stands: the owner's on the end. */
function MarkChip({ label, end = false }: { label: string; end?: boolean }) {
  return <Chip variant="caption" color="blue" className={end ? "justify-self-end" : "justify-self-start"}>{label}</Chip>;
}

function MessageView({ message }: { message: SessionMessage }) {
  if (message.role === "user") return <UserMessage text={message.text} />;
  if (message.role === "assistant") return <AgentMessage text={message.text} />;
  if (message.role === "peer") return <Folded icon={RiRobot2Line} label={message.from ?? "Another agent"} preview={clipLine(message.text, 160)}>{message.text}</Folded>;
  if (message.title) return <Folded label={message.title}>{message.text}</Folded>;
  return <p className="text-center text-caption-1-regular wrap-anywhere text-text-tertiary">{message.text}</p>;
}

/** Files in a message are markers in the transcript ("[image]", "[Image #1]", "[file: plan.pdf]"); they show as chips. */
const PICTURE = /^\[(?:image|Image #\d+)\]$/u;
const FILE = /^\[file: (.+)\]$/u;

const FILE_CHIP = "inline-flex max-w-full items-center gap-1.5 rounded-full bg-background-secondary-default px-2.5 py-1 text-caption-1-medium text-text-secondary";

/** The owner's words as typed; lines they quoted ("> ...") read as a quote. */
function UserMessage({ text }: { text: string }) {
  const lines = text.split("\n");
  const pictures = lines.filter((line) => PICTURE.test(line.trim())).length;
  const files = lines.flatMap((line) => FILE.exec(line.trim())?.[1] ?? []);
  const words = lines.filter((line) => !PICTURE.test(line.trim()) && !FILE.test(line.trim())).join("\n").trim();
  if (!words && !pictures && !files.length) return null;
  return (
    <div className="ms-auto flex w-fit max-w-[85%] flex-col items-end gap-1.5">
      {pictures ? (
        <span className={FILE_CHIP}>
          <RiImageLine aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
          {pictures === 1 ? "Picture" : `${pictures} pictures`}
        </span>
      ) : null}
      {files.map((file, index) => (
        <span key={index} className={FILE_CHIP}>
          <RiAttachment2 aria-hidden className="size-3.5 shrink-0 text-foreground-icon-tertiary" />
          <span className="truncate">{file}</span>
        </span>
      ))}
      {words ? (
        <div className="grid gap-2 rounded-2xl bg-background-secondary-default px-3.5 py-2.5 text-body-regular text-text-primary">
          {quotes(words).map((part, index) => part.quoted
            ? <blockquote key={index} className="max-h-72 overflow-y-auto border-s-2 border-separator-border ps-3 text-body-2-regular wrap-anywhere whitespace-pre-wrap text-text-secondary">{part.text}</blockquote>
            : <p key={index} className="wrap-anywhere whitespace-pre-wrap">{part.text}</p>)}
        </div>
      ) : null}
    </div>
  );
}

/** A message cut into what it quotes and the owner's own words, in order. */
function quotes(text: string): { quoted: boolean; text: string }[] {
  const parts: { quoted: boolean; lines: string[] }[] = [];
  for (const line of text.split("\n")) {
    const quoted = /^>(?: |$)/u.test(line);
    const last = parts.at(-1);
    const words = quoted ? line.slice(2) : line;
    if (last?.quoted === quoted) last.lines.push(words);
    else parts.push({ quoted, lines: [words] });
  }
  return parts.map(({ quoted, lines }) => ({ quoted, text: lines.join("\n").trim() })).filter((part) => part.text);
}

/** An answer: Markdown, and copy on hover. */
const AgentMessage = memo(function AgentMessage({ text }: { text: string }) {
  if (!text) return null;
  return (
    <div className="group/message flex flex-col gap-1">
      <div className="text-body-regular text-text-primary"><Markdown>{text}</Markdown></div>
      <CopyButton text={text} />
    </div>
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
const PANEL = "h-(--disclosure-panel-height) overflow-clip transition-[height] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none";

/** What was not said to the reader: a message between agents, or a long note. One line, the text on request. */
function Folded({ icon: Icon, label, preview, children }: { icon?: RemixiconComponentType; label: string; preview?: string; children: string }) {
  return (
    <Disclosure className="group/folded">
      <Heading level={4} className="flex">
        <AriaButton slot="trigger" className={TRIGGER}>
          <span className="flex min-w-0 items-center gap-2 text-body-2-regular text-text-tertiary group-hover/trigger:text-text-secondary">
            {Icon ? <Icon aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" /> : null}
            <span className={cx("truncate", preview && "max-w-1/2 shrink-0")}>{label}</span>
            {preview ? <span className="truncate group-data-[expanded]/folded:invisible">· {preview}</span> : null}
          </span>
          <RiArrowDownSLine aria-hidden className={cx(CHEVRON, "group-data-[expanded]/folded:rotate-180")} />
        </AriaButton>
      </Heading>
      <DisclosurePanel className={PANEL}>
        <Markdown className="mt-2 rounded-xl bg-background-secondary-default px-3 py-2.5 text-body-2-regular text-text-secondary">{children}</Markdown>
      </DisclosurePanel>
    </Disclosure>
  );
}

function stepOf(message: SessionMessage): Step {
  if (message.role === "thinking") return { icon: RiBrainLine, label: "Thought it through", output: message.text };
  const tool = message.tool!;
  return describeCall(tool.name, tool.input, tool.result);
}

/** The agent's work between messages: "6 steps · Edited sync.ts", the list on request. */
function Steps({ messages, mark }: { messages: SessionMessage[]; mark?: Mark | undefined }) {
  const steps = messages.map(stepOf);
  const tools = steps.filter((step) => step.icon !== RiBrainLine);
  const summary = tools.length ? `${tools.length} ${tools.length === 1 ? "step" : "steps"}` : "Thought it through";
  return (
    <Disclosure className="group/steps" defaultExpanded={Boolean(mark)}>
      <Heading level={4} className="flex">
        <AriaButton slot="trigger" className={TRIGGER}>
          <span className="flex min-w-0 items-center gap-2 text-body-2-regular text-text-tertiary group-hover/trigger:text-text-secondary">
            <span className="shrink-0">{summary}</span>
            {tools.length ? <span className="truncate">· {tools.at(-1)!.label}</span> : null}
          </span>
          <RiArrowDownSLine aria-hidden className={cx(CHEVRON, "group-data-[expanded]/steps:rotate-180")} />
        </AriaButton>
      </Heading>
      <DisclosurePanel className={PANEL}>
        <ol className="ms-2 mt-1 flex flex-col border-s border-separator-border ps-3">
          {steps.map((step, index) => {
            const marked = mark?.message === messages[index]!.i;
            return <li key={messages[index]!.i} className={cx(marked && "grid gap-1 py-1")}>{marked ? <MarkChip label={mark.label} /> : null}<StepRow step={step} open={marked} /></li>;
          })}
        </ol>
      </DisclosurePanel>
    </Disclosure>
  );
}

function StepRow({ step, open }: { step: Step; open: boolean }) {
  const Icon = step.icon;
  const line = (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <Icon aria-hidden className="size-4 shrink-0 text-foreground-icon-tertiary" />
      <span className="truncate text-body-2-regular text-text-secondary">{step.label}</span>
    </span>
  );
  if (!step.command && !step.output) return <div className="flex py-1">{line}</div>;
  return (
    <Disclosure className="group/step" defaultExpanded={open}>
      <Heading level={5} className="flex">
        <AriaButton slot="trigger" className={TRIGGER}>
          {line}
          <RiArrowDownSLine aria-hidden className={cx(CHEVRON, "group-data-[expanded]/step:rotate-180")} />
        </AriaButton>
      </Heading>
      <DisclosurePanel className={PANEL}>
        <div className="mb-2 grid gap-2 rounded-xl bg-background-secondary-default p-3" dir="ltr">
          {step.command ? <pre className="font-mono text-caption-1-regular whitespace-pre-wrap break-words text-text-primary">{step.command}</pre> : null}
          {step.output ? <pre className="max-h-72 overflow-y-auto font-mono text-caption-1-regular whitespace-pre-wrap break-words text-text-secondary">{step.output}</pre> : null}
        </div>
      </DisclosurePanel>
    </Disclosure>
  );
}
