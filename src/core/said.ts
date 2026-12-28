// Who said what in a "user" turn of a transcript. Agents' programs put more than the owner's words
// there: the owner's messages from a Claude Projects thread come wrapped (<wake>, <relay>), other
// Claude sessions and helper agents write there too, and so does the program itself (reminders,
// finished background work, commands). Here each turn is read into what a person would see in the
// chat: the owner's words as they typed them, messages from others by name, and short notes.

export interface Said {
  /** peer: another Claude session or a helper agent. */
  role: "user" | "peer" | "note";
  text: string;
  /** On a peer's message: who wrote it. */
  from?: string | undefined;
  /** On a note that is long: what it is, in a few words; the text opens under it. */
  title?: string | undefined;
  /** The message's id in Claude Projects: the same message can be passed on more than once. */
  id?: string | undefined;
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", quot: '"', apos: "'", "#39": "'", amp: "&" };
const unescape = (text: string) => text.replace(/&(lt|gt|quot|apos|#39|amp);/gu, (_, name: string) => ENTITIES[name]!);

const attribute = (attributes: string, name: string) => {
  const value = new RegExp(`(?:^|\\s)${name}="([^"]*)"`, "u").exec(attributes)?.[1];
  return value === undefined ? undefined : unescape(value);
};

const tag = (text: string, name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "u").exec(text)?.[1]?.trim();

/** Text without the indent its wrapping gave every line. */
function dedent(text: string) {
  const lines = text.replace(/^\s*\n/u, "").trimEnd().split("\n");
  const indent = Math.min(...lines.filter((line) => line.trim()).map((line) => /^ */u.exec(line)![0].length));
  return Number.isFinite(indent) ? lines.map((line) => line.slice(indent)).join("\n") : "";
}

/** Reminders and settings the program adds for the agent alone. */
function withoutContext(text: string) {
  return text
    .replace(/<(system-reminder|environment_context|user_instructions|local-command-caveat)\b[^>]*>[\s\S]*?<\/\1>/gu, "")
    .replace(/^\s*# AGENTS\.md instructions[^\n]*\n+<INSTRUCTIONS>[\s\S]*?<\/INSTRUCTIONS>/u, "")
    .replace(/<image\b[^>]*>\s*(?:\[image\])?\s*<\/image>/gu, "[image]")
    .trim();
}

/** The owner's words: a reply's marker goes, and a long paste reads as a quote. */
function ownerText(text: string) {
  return text
    .replace(/<!-- reply \d+ -->[ \t]*\n?/gu, "")
    .replace(/<pasted_content\b[^>]*>\n?([\s\S]*?)\n?<\/pasted_content(?:\s[^>]*)?>/gu, (_, pasted: string) => `\n${pasted.split("\n").map((line) => `> ${line}`).join("\n")}\n`)
    .trim();
}

/** A message in a Projects thread: its words, and a marker for each file attached to it. */
function threadText(body: string) {
  const files: string[] = [];
  const words = body.replace(/<attachment\b([^>]*?)(?:\/>|>[\s\S]*?<\/attachment>)/gu, (_, attributes: string) => {
    files.push(attribute(attributes, "kind") === "image" ? "[image]" : `[file: ${attribute(attributes, "name") ?? "file"}]`);
    return "";
  });
  return [ownerText(dedent(unescape(words))), ...files].filter(Boolean).join("\n");
}

const COORDINATOR = "Coordinator";
const HELPER = "Helper agent";

/** What a wrapped turn holds, in order: messages, notes between sessions, finished work, events. */
const PARTS = new RegExp([
  /<cited\b(?<cited>[^>]*)>(?<citedBody>[\s\S]*?)<\/cited>/u,
  /<note>(?<note>[\s\S]*?)<\/note>/u,
  /<message\b(?<message>[^>]*)>(?<messageBody>[\s\S]*?)<\/message>/u,
  /<cross-session-message\b(?<session>[^>]*)>(?<sessionBody>[\s\S]*?)<\/cross-session-message>/u,
  /<agent-message\b[^>]*>(?<helper>[\s\S]*?)<\/agent-message>/u,
  /<task-notification>(?<task>[\s\S]*?)<\/task-notification>/u,
  /<event\b(?<event>[^>]*)>[\s\S]*?<\/event>/u,
].map((part) => part.source).join("|"), "gu");

/** A turn that opens with a wrapper, after the files it came with or a line announcing it. */
const WRAPPED = /^(?:@"[^"\n]*"\s*|\[image\]\s*|Another Claude session sent a message:\s*)*<(?:relay|wake|project_claude_message|cross-session-message|agent-message|task-notification)\b/u;

function readWrapped(text: string): Said[] {
  const said: Said[] = [];
  for (const { groups } of text.matchAll(PARTS)) {
    const part = groups!;
    if (part.cited !== undefined || part.message !== undefined) {
      const attributes = (part.cited ?? part.message)!;
      const author = attribute(attributes, "author") ?? attribute(attributes, "from");
      const body = threadText((part.citedBody ?? part.messageBody)!);
      const id = attribute(attributes, "id");
      if (author === "user" || author === "human") said.push({ role: "user", text: body, id });
      else said.push({ role: "peer", from: author === "coordinator" ? COORDINATOR : attribute(attributes, "name") ?? author ?? "Claude", text: body, id });
    } else if (part.note !== undefined) {
      said.push({ role: "peer", from: COORDINATOR, text: dedent(unescape(part.note)) });
    } else if (part.session !== undefined) {
      said.push({ role: "peer", from: attribute(part.session, "from-name") ?? "Another session", text: dedent(part.sessionBody!) });
    } else if (part.helper !== undefined) {
      said.push({ role: "peer", from: HELPER, text: dedent(part.helper.replace(/^\s*\[Subagent hand-back\][^\n]*\n/u, "")) });
    } else if (part.task !== undefined) {
      const summary = unescape(tag(part.task, "summary") ?? "Background work finished").replace(/\s+/gu, " ");
      said.push({ role: "note", text: summary.length > 160 ? `${summary.slice(0, 110)} … ${summary.slice(-40)}` : summary });
    } else if (part.event !== undefined) {
      said.push({ role: "note", text: "An event from outside woke the thread" });
    }
  }
  return said;
}

/** A command the owner ran in the agent's program: its line, and what it printed. */
function readCommand(text: string): Said[] | null {
  const name = tag(text, "command-name");
  if (name) return [{ role: "note", text: [name, tag(text, "command-args")].filter(Boolean).join(" ") }];
  const typed = tag(text, "bash-input");
  if (typed) return [{ role: "note", text: `Ran ${typed}` }];
  if (/^<(?:local-command-(?:stdout|stderr)|bash-std(?:out|err))>/u.test(text)) {
    const printed = text.replace(/<\/?(?:local-command-(?:stdout|stderr)|bash-std(?:out|err))>/gu, "").trim();
    return printed ? [note(printed, "What the command printed")] : [];
  }
  if (/^(?:<turn_aborted>|\[Request interrupted by user)/u.test(text)) return [{ role: "note", text: "The turn was interrupted" }];
  return null;
}

/** A note of one short line shows as it is; a longer one opens under a title. */
function note(text: string, title: string): Said {
  return text.length <= 160 && !text.includes("\n") ? { role: "note", text } : { role: "note", title, text };
}

/** What the program tells the agent about pictures, empty answers, limits and restarts. */
const FOR_THE_AGENT = /^\[(?:Image: |Your previous response |Usage limit |Earlier usage-limit |MESSAGE FROM NON-USER SOURCE)/u;

/** One user turn, as what was said in it. `meta`: the program marked the turn as its own, not the owner's. */
export function readSaid(raw: string, meta = false): Said[] {
  const text = withoutContext(raw);
  if (!text || FOR_THE_AGENT.test(text)) return [];
  if (WRAPPED.test(text)) return readWrapped(text).filter((said) => said.text);
  const command = readCommand(text);
  if (command) return command;
  if (!meta) return [{ role: "user", text: ownerText(text) }].filter((said) => said.text) as Said[];
  const skill = /^Base directory for this skill: \S*?([^/\s]+)\n/u.exec(text)?.[1];
  return [note(text, skill ? `Instructions of the ${skill} skill` : "Instructions for the agent")];
}

/** The coordinator's brief in the turn that opened a Projects thread: what the thread is for. */
export function threadBrief(raw: string): string | null {
  const note = /^\s*<relay\b[^>]*\breason="spawn"/u.test(raw) ? tag(raw, "note") : undefined;
  return note ? dedent(unescape(note)) : null;
}

/** The summary an agent carries over after compacting, without what the program wrote around it. */
export function readSummary(raw: string): Said {
  const text = withoutContext(raw).replace(/^<artifact-content-authored-by-others\/>[^\n]*\n[^\n]*\n/u, "").replace(/^This session is being continued from [^\n]*\n+/u, "").replace(/^Summary:\s*/u, "");
  return { role: "note", title: "Summary of the earlier part", text: text.trim() };
}

/** What Antigravity itself puts into a conversation: finished background work, helper agents, context from hooks. */
export function readSystemMessage(raw: string): Said[] {
  // The line before the wrapper names it too.
  const text = (/^<SYSTEM_MESSAGE>\n([\s\S]*)<\/SYSTEM_MESSAGE>/mu.exec(raw)?.[1] ?? raw).trim();
  const messages = [...text.matchAll(/^\[Message\] timestamp=\S+ sender=(\S+) priority=\S+ content=([\s\S]*?)(?=^\[Message\] timestamp=|(?![\s\S]))/gmu)];
  // What a hook told the agent is not part of the talk.
  if (/^The following system message was injected by a \w+ hook:/u.test(text)) return [];
  if (!messages.length) return text ? [note(text, "Instructions for the agent")] : [];
  return messages.map(([, sender, body]) => /\/task-\d+$/u.test(sender!)
    ? { role: "note", title: "A background command finished", text: body!.trim() }
    : { role: "peer", from: HELPER, text: body!.trim() });
}

/** The summary Antigravity carries over after compacting. */
export function readCheckpoint(raw: string): Said {
  const text = raw.replace(/^\{\{ CHECKPOINT \d+ \}\}\s*/u, "").replace(/^\*\*The earlier parts of this conversation have been truncated[^\n]*\n+/u, "");
  return { role: "note", title: "Summary of the earlier part", text: text.trim() };
}
