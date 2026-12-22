// BoardChief for agents: an MCP server on stdio that works with a board through its HTTP API, as
// "agent". Claude Code and Codex start it; it finds the board from the project the agent works in
// (.boardchief/project.json) and reaches the server as src/agent/connection.ts says. While it runs it
// also uploads the project's conversations, so recorded decisions link to where they were made.
import { resolve } from "node:path";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { McpServer, type RegisteredTool } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { STATUS_LABELS, STATUSES, type Board, type BoardEvent, type Card, type CardWithDecisions, type Decision, type UnsortedNote, type Status } from "../core/model.ts";
import type { DecisionLink, SessionMeta } from "../core/sessions.ts";
import { BASE, BoardError, boardOf, call, cardPath, download, enc, findProject, projectDirs, upload } from "../agent/connection.ts";
import { INSTRUCTIONS } from "../agent/instructions.ts";
import { syncInBackground } from "../agent/sync.ts";



// ---------- which board ----------

const where = {
  board: z.string().optional().describe("Board id. Leave it out for the board of the project in cwd."),
  cwd: z.string().optional().describe("Absolute path of the project, when it is not the folder the agent runs in."),
};

function pickBoard(input: { board?: string | undefined; cwd?: string | undefined }) {
  return input.board ?? boardOf(resolve(input.cwd ?? process.cwd()));
}

/** A card id, or a boardchief:<board>/<card>[#decision] reference, as board and card. */
function cardRef(input: { board?: string | undefined; cwd?: string | undefined; cardId: string }) {
  const ref = /^boardchief:([^/\s]+)\/([^#\s]+)/u.exec(input.cardId.trim());
  return ref ? { board: ref[1]!, cardId: ref[2]! } : { board: pickBoard(input), cardId: input.cardId.trim() };
}

// ---------- how things read ----------

const boardUrl = (board: string) => `${BASE}/b/${enc(board)}`;
const cardUrl = (board: string, card: string) => `${BASE}/b/${enc(board)}/c/${enc(card)}`;
const reference = (board: string, card: Card) => `“${card.title}” · boardchief:${board}/${card.id}`;

function oneLine(text: string, max: number) {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function tile(card: Card): string {
  const flags = [
    card.review?.waitingOn === "owner" ? "waiting on the owner" : card.review?.waitingOn === "agent" ? "the owner answered: read its review" : null,
    card.blockedBy ? `blocked by ${card.blockedBy}` : null,
    card.tags.length ? card.tags.join(", ") : null,
  ].filter(Boolean);
  const next = card.nextStep ? `\n    next: ${oneLine(card.nextStep, 140)}` : "";
  return `- ${card.id} · ${card.title}${flags.length ? ` [${flags.join("; ")}]` : ""}${next}`;
}

function decisionLine(decision: Decision, link: DecisionLink | undefined) {
  return [
    `- ${decision.id} (${decision.by}, ${decision.at.slice(0, 10)}): ${decision.text}`,
    decision.rejected ? `  set aside: ${decision.rejected}` : null,
    decision.commits.length || link?.commits.length ? `  commits: ${[...new Set([...decision.commits, ...(link?.commits ?? [])])].join(", ")}` : null,
    link ? `  conversation: ${link.agent}${link.model ? `, ${link.model}` : ""} (boardchief_read_decision)` : null,
  ].filter(Boolean).join("\n");
}

function fullCard(board: string, card: CardWithDecisions, links: Record<string, DecisionLink>, files: Record<string, string> = {}): string {
  const parts = [
    `# ${card.title}`,
    `boardchief:${board}/${card.id} · ${STATUS_LABELS[card.status]}${card.tags.length ? ` · tags: ${card.tags.join(", ")}` : ""}${card.blockedBy ? ` · blocked by ${card.blockedBy}` : ""}`,
    `link: ${cardUrl(board, card.id)}`,
    `## Goal\n${card.goal ?? "(not set)"}`,
    `## Done when\n${card.doneWhen.length ? card.doneWhen.map((line) => `- ${line}`).join("\n") : "(not set)"}`,
    `## Status\n${card.statusNote ?? "(not set)"}`,
    `## Next step\n${card.nextStep ?? "(not set)"}`,
    `## Decisions\n${card.decisions.length ? card.decisions.map((decision) => decisionLine(decision, links[decision.id])).join("\n") : "(none)"}`,
  ];
  if (card.details.trim()) parts.push(`## Details\n${card.details.trim()}`);
  const review = card.review;
  if (review && (review.thread.length || review.questions.length || review.checks.length)) {
    const lines = [`## Review (${review.waitingOn === "owner" ? "waiting on the owner" : review.waitingOn === "agent" ? "the owner answered: your turn" : "closed"})`];
    for (const question of review.questions) lines.push(`- question ${question.id}: ${question.prompt}${question.options ? ` [${question.options.join(" / ")}]` : ""} → ${question.answer ?? "(not answered)"}`);
    for (const check of review.checks) lines.push(`- step ${check.id}: ${check.text} → ${check.done ? "works" : check.problem ? `problem: ${check.problem}` : "(not checked)"}`);
    const recent = review.thread.slice(-6);
    if (review.thread.length > recent.length) lines.push(`(${review.thread.length - recent.length} earlier turns)`);
    for (const turn of recent) {
      lines.push(`- ${turn.at.slice(0, 16).replace("T", " ")} ${turn.by}${turn.kind === "note" ? "" : ` (${turn.kind})`}: ${turn.text ?? ""}`);
      // The owner's pictures, brought to this computer so the agent can look at them.
      for (const item of turn.media ?? []) if (files[item.id]) lines.push(`  attached: ${item.caption ?? item.name} → ${files[item.id]}`);
    }
    parts.push(lines.join("\n"));
  }
  return parts.join("\n\n");
}

// ---------- tools ----------

// BoardChief is opt-in per project. In a folder without a board the server shows no tools and no
// instructions, so the agent does not know it is there; /boardchief connects the folder
// (src/agent/connect.ts), and the tools appear then, without a restart.
let project = findProject(process.cwd());
const server = new McpServer({ name: "boardchief", version: "0.3.0" }, project ? { instructions: INSTRUCTIONS } : {});

/** Which agent this is, from the name its MCP client gave: claude-code, codex, or that name. */
function clientAgent(): string | undefined {
  const name = server.server.getClientVersion()?.name.toLowerCase();
  if (!name) return undefined;
  if (name.includes("claude")) return "claude-code";
  if (name.includes("codex")) return "codex";
  return name.replace(/[^a-z0-9-]+/gu, "-").slice(0, 40) || undefined;
}
const tools: RegisteredTool[] = [];

function tool<Shape extends z.ZodRawShape>(name: string, description: string, shape: Shape, annotations: { readOnlyHint?: boolean; destructiveHint?: boolean }, run: (input: z.infer<z.ZodObject<Shape>>) => Promise<string>) {
  const registered = server.registerTool(name, { description, inputSchema: shape, annotations }, (async (input: z.infer<z.ZodObject<Shape>>) => {
    try {
      return { content: [{ type: "text" as const, text: await run(input) }] };
    } catch (failure) {
      return { isError: true, content: [{ type: "text" as const, text: failure instanceof Error ? failure.message : String(failure) }] };
    }
  }) as never);
  if (!project) registered.disable();
  tools.push(registered);
}

const read = { readOnlyHint: true };
const write = { readOnlyHint: false, destructiveHint: false };

const statusSchema = z.enum(STATUSES as unknown as [Status, ...Status[]]);
const cardIdSchema = z.string().describe("The card's id, or a boardchief:<board>/<card> reference.");
const layout = {
  goal: z.string().nullable().optional().describe("What the card is for: one plain sentence, at most 240 characters, only when the title does not say it."),
  doneWhen: z.array(z.string()).optional().describe("At most 6 checks that decide the card is done, one short line each (at most 120 characters). Replaces the list."),
  statusNote: z.string().nullable().optional().describe("Where the work stands now, in one or two plain sentences the owner reads at a glance (at most 200 characters): no commit ids, test counts or paths. Replaces the old one."),
  nextStep: z.string().nullable().optional().describe("The one next action, one short sentence (at most 160 characters)."),
  details: z.string().optional().describe("Only what git and the code do not hold, in Markdown: measurements, links, open questions. No lists of commits or files. Replaces the old details."),
  tags: z.array(z.string()).optional().describe('Replaces the tags. "owner" when the owner must act, "agent" when an agent can.'),
};
const strip = <T extends { board?: unknown; cwd?: unknown; cardId?: unknown }>({ board: _board, cwd: _cwd, cardId: _card, ...rest }: T) => rest;

tool("boardchief_list_boards", "List the boards on the server, with their links.", {}, read, async () => {
  const { boards } = await call<{ boards: Board[] }>("GET", "/boards");
  return boards.length ? boards.map((board) => `- ${board.id} · ${board.title} · ${boardUrl(board.id)}`).join("\n") : "No boards yet.";
});

tool(
  "boardchief_get_board",
  "The board and its link: cards by column in the owner's order, with next steps and flags (your turn, answered, blocked). Done and Archived are counted, not listed, unless asked for. Narrow with query or status.",
  {
    ...where,
    query: z.string().optional().describe("Only cards whose text contains all these words."),
    status: z.array(statusSchema).optional().describe("Only these columns."),
  },
  read,
  async (input) => {
    const board = pickBoard(input);
    const data = await call<{ board: Board; cards: Card[] }>("GET", `/boards/${enc(board)}`);
    const words = (input.query ?? "").toLowerCase().split(/\s+/u).filter(Boolean);
    const matches = (card: Card) => {
      if (!words.length) return true;
      const text = [card.id, card.title, card.goal, card.statusNote, card.nextStep, ...card.tags].join(" ").toLowerCase();
      return words.every((word) => text.includes(word));
    };
    const shown: Status[] = input.status ?? (words.length ? [...STATUSES] : ["in-progress", "review", "todo", "backlog"]);
    const lines = [`# ${data.board.title} (${board}) · ${boardUrl(board)}`];
    for (const status of shown) {
      const cards = data.cards.filter((card) => card.status === status && matches(card)).sort((a, b) => (a.rank < b.rank ? -1 : 1));
      if (!cards.length && (words.length || input.status)) continue;
      lines.push(`\n## ${STATUS_LABELS[status]} (${cards.length})`, ...cards.map(tile));
    }
    const hidden = STATUSES.filter((status) => !shown.includes(status)).map((status) => `${STATUS_LABELS[status]} ${data.cards.filter((card) => card.status === status).length}`);
    if (hidden.length) lines.push(`\nNot shown: ${hidden.join(", ")}.`);
    return lines.join("\n");
  },
);

tool(
  "boardchief_get_card",
  "One card in full: its parts, decisions (and which have a conversation), Details, and the review: the owner's answers, checked steps, the thread. Files the owner attached (pictures, videos, documents) are saved on this computer; their paths follow the turn: read them.",
  { ...where, cardId: cardIdSchema },
  read,
  async (input) => {
    const { board, cardId } = cardRef(input);
    const { card, conversations } = await call<{ card: CardWithDecisions; conversations: Record<string, DecisionLink> }>("GET", cardPath(board, cardId));
    const owners = (card.review?.thread.slice(-6) ?? []).filter((turn) => turn.by === "owner").flatMap((turn) => turn.media ?? []);
    const files = Object.fromEntries(await Promise.all(owners.map(async (item) => [item.id, await download(board, item)] as const)));
    return fullCard(board, card, conversations, files);
  },
);

tool(
  "boardchief_create_card",
  "Create a card with Goal and Done when. Backlog unless the owner chose it (Todo) or you start it now (In Progress); never Done.",
  {
    ...where,
    title: z.string().describe("Short and specific: what will be true when it is done."),
    status: statusSchema.optional().describe("Column; Backlog by default."),
    position: z.enum(["top", "bottom"]).optional().describe("Where in the column; top by default."),
    ...layout,
  },
  write,
  async (input) => {
    const board = pickBoard(input);
    if (input.status === "done") throw new BoardError("Only the owner marks cards done: create it in another column.");
    const { card } = await call<{ card: Card }>("POST", `/boards/${enc(board)}/cards`, strip(input));
    return `Created ${reference(board, card)} in ${STATUS_LABELS[card.status]}.\n${cardUrl(board, card.id)}`;
  },
);

tool(
  "boardchief_update_card",
  "Change a card's title, parts, tags or blocker. Only the fields sent change; each replaces its old value. Columns: boardchief_move_card. Decisions: boardchief_record_decision.",
  {
    ...where,
    cardId: cardIdSchema,
    title: z.string().optional(),
    blockedBy: z.string().nullable().optional().describe("The id of the card this one waits for, or null."),
    ...layout,
  },
  write,
  async (input) => {
    const { board, cardId } = cardRef(input);
    const { card } = await call<{ card: Card }>("PATCH", cardPath(board, cardId), strip(input));
    return `Updated ${reference(board, card)}.`;
  },
);

tool(
  "boardchief_move_card",
  "Move a card to a column: top, bottom, or after another card. In Progress when you start it. Finished work goes through boardchief_ask_owner; only the owner moves a card to Done.",
  {
    ...where,
    cardId: cardIdSchema,
    status: statusSchema.describe("The column."),
    afterId: z.string().nullable().optional().describe("Put it right after this card in the column; null for first."),
    position: z.enum(["top", "bottom"]).optional().describe("Top or bottom of the column, when afterId is not given."),
  },
  write,
  async (input) => {
    const { board, cardId } = cardRef(input);
    const { card } = await call<{ card: Card }>("POST", cardPath(board, cardId, "/move"), strip(input));
    return `${reference(board, card)} is in ${STATUS_LABELS[card.status]}.`;
  },
);

tool(
  "boardchief_record_decision",
  "Record a decision the moment it is made (the owner chose, an approach was agreed, a cause found, an option dropped), not at the end: the call marks this place in the conversation, and the card links to it. decisionId amends one, e.g. to add its commits.",
  {
    ...where,
    cardId: cardIdSchema,
    text: z.string().optional().describe("What was decided and why, 1–3 sentences a newcomer understands without the conversation. Required for a new one."),
    rejected: z.string().nullable().optional().describe("What was set aside and why, in one sentence. Leave it out when nothing was."),
    by: z.enum(["owner", "agent"]).optional().describe('"owner" when the owner decided or agreed, even to your proposal; "agent" when you decided on your own.'),
    commits: z.array(z.string()).optional().describe("Hashes of the commits that carry it out."),
    decisionId: z.string().optional().describe("Amend this decision instead of adding one."),
  },
  write,
  async (input) => {
    const { board, cardId } = cardRef(input);
    if (!input.decisionId && !input.text?.trim()) throw new BoardError("Say what was decided: text.");
    const { decision } = await call<{ decision: Decision }>("POST", cardPath(board, cardId, "/decisions"), { ...strip(input), agent: clientAgent() });
    syncSoon();
    return `${input.decisionId ? "Amended" : "Recorded"} ${decision.id} · boardchief:${board}/${cardId}#${decision.id}.`;
  },
);

tool(
  "boardchief_read_decision",
  "One decision and the part of the conversation it was made in, from the decision before it to a few messages after. For a boardchief:<board>/<card>#<decision> reference, or to learn why.",
  {
    decisionId: z.string().describe("The decision's id (d-…), or a boardchief:<board>/<card>#<decision> reference."),
    before: z.number().int().min(1).max(400).optional().describe("Messages before the decision at most; 40 by default."),
    after: z.number().int().min(0).max(100).optional().describe("Messages after it; 6 by default."),
    thinking: z.boolean().optional().describe("Include the agent's thinking; off by default."),
  },
  read,
  async (input) => {
    const id = /#?(d-[0-9a-f]{6})\b/u.exec(input.decisionId)?.[1];
    if (!id) throw new BoardError(`Not a decision id: ${input.decisionId}.`);
    const query = new URLSearchParams(Object.entries({ before: input.before, after: input.after, thinking: input.thinking }).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]));
    const found = await call<{ boardId: string; cardId: string; decision: Decision; link: DecisionLink | null; meta: SessionMeta | null; excerpt: { from: number; to: number; text: string } | null }>("GET", `/decisions/${enc(id)}/conversation?${query}`);
    const head = [`# ${found.decision.id} on boardchief:${found.boardId}/${found.cardId}`, decisionLine(found.decision, found.link ?? undefined), `card: ${cardUrl(found.boardId, found.cardId)}`];
    if (!found.link || !found.excerpt) return [...head, "\nIts conversation is not on the board: it was recorded outside an uploaded session, or the upload has not arrived yet."].join("\n");
    const meta = found.meta;
    const ran = [found.link.agent, found.link.model, found.link.effort ? `effort ${found.link.effort}` : null, meta?.gitBranch ? `branch ${meta.gitBranch}` : null].filter(Boolean).join(", ");
    return [...head, `\n## Conversation “${meta?.title ?? found.link.sessionId}” (${ran}), messages ${found.excerpt.from}–${found.excerpt.to - 1}\n`, found.excerpt.text].join("\n");
  },
);

const mediaSchema = z.array(z.object({
  path: z.string().describe("Absolute path of a file on this computer, 8 MB at most: a picture (png, jpg, webp, gif, avif), a video (mp4, webm) or a document (pdf, txt, md, csv, json, zip, docx, xlsx, pptx)."),
  caption: z.string().optional().describe("What it shows, in a few words."),
})).optional();

/** Uploads the files an agent attached and returns their references for the review. */
async function attach(board: string, media: Array<{ path: string; caption?: string | undefined }> | undefined) {
  if (!media?.length) return undefined;
  return Promise.all(media.map(async (entry) => ({ id: (await upload(board, entry.path)).id, ...(entry.caption ? { caption: entry.caption } : {}) })));
}

tool(
  "boardchief_ask_owner",
  "Hand the work to the owner, once the card is finished or you cannot go on without them (not after each change): the card goes to Review, waiting on them, and into their Swipeview. Send what is new since they last looked, steps to try (one action each), and questions only where they decide. If the result can be seen, attach a screenshot or short video as proof, to the note or its step; if they choose between looks, attach each variant to the question. Questions or steps start a new round; a note alone replies in the current one.",
  {
    ...where,
    cardId: cardIdSchema,
    note: z.string().optional().describe("1–3 sentences: what changed and what you are unsure about. Not what the steps, questions or Status already say."),
    media: mediaSchema.describe("Proof of the work, shown with the note."),
    questions: z.array(z.object({
      prompt: z.string().describe("The question, answerable without reading code."),
      kind: z.enum(["choice", "yes-no", "text"]),
      options: z.array(z.string()).optional().describe("For choice: 2–8 options; the owner may answer in their own words instead. With variants attached, name each option after its caption."),
      media: mediaSchema.describe("The variants to choose between, or what the question is about."),
    })).optional().describe("What the owner decides."),
    checks: z.array(z.union([
      z.string(),
      z.object({ text: z.string(), media: mediaSchema.describe("What it should look like.") }),
    ])).optional().describe("Steps the owner tries, one action each: only what you could not check yourself."),
  },
  write,
  async (input) => {
    const { board, cardId } = cardRef(input);
    const body = {
      ...(input.note !== undefined ? { note: input.note } : {}),
      ...(input.media ? { media: await attach(board, input.media) } : {}),
      ...(input.questions ? { questions: await Promise.all(input.questions.map(async ({ media, ...question }) => ({ ...question, ...(media ? { media: await attach(board, media) } : {}) }))) } : {}),
      ...(input.checks ? { checks: await Promise.all(input.checks.map(async (check) => (typeof check === "string" ? check : { text: check.text, ...(check.media ? { media: await attach(board, check.media) } : {}) }))) } : {}),
    };
    const { card } = await call<{ card: Card }>("POST", cardPath(board, cardId, "/review/ask"), body);
    return `${reference(board, card)} is in Review, waiting on the owner: ${cardUrl(board, card.id)} (Swipeview: ${cardUrl(board, card.id)}/swipeview)`;
  },
);

tool(
  "boardchief_owner_replied",
  "Record the owner's reply to a card's review that they gave you in this conversation, so the card and their Swipeview no longer wait on it: their answers, the steps they tried, what to change, or done. Only what the owner said, in their words, never your own judgement; done only when they said the card is done.",
  {
    ...where,
    cardId: cardIdSchema,
    verdict: z.enum(["done", "answer", "send-back"]).describe("done: the owner said it is done. send-back: something to change or a step that fails. answer: only answers, the work goes on."),
    answers: z.record(z.string(), z.string()).optional().describe("Answers by question id (as boardchief_get_card lists them): an option, yes or no, or their own words."),
    checks: z.record(z.string(), z.union([z.literal(true), z.string()])).optional().describe("Steps by id: true when it works, or what is wrong, in their words."),
    comment: z.string().optional().describe("Anything else the owner said about the card, in their words."),
  },
  write,
  async (input) => {
    const { board, cardId } = cardRef(input);
    const { card } = await call<{ card: Card }>("POST", cardPath(board, cardId, "/review/respond"), {
      verdict: input.verdict,
      answers: input.answers ?? {},
      checks: input.checks ?? {},
      comment: input.comment ?? null,
      inChat: true,
    });
    return `${reference(board, card)}: the owner's reply is on the card${card.status === "done" ? ", and it is Done" : ""}. ${cardUrl(board, card.id)}`;
  },
);

tool(
  "boardchief_history",
  "Recent changes on the board, newest first: what, when, owner or agent.",
  { ...where, limit: z.number().int().min(1).max(200).optional().describe("How many entries; 30 by default.") },
  read,
  async (input) => {
    const board = pickBoard(input);
    const { events } = await call<{ events: BoardEvent[] }>("GET", `/boards/${enc(board)}/events?limit=${input.limit ?? 30}`);
    return events.length ? events.map((event) => `- ${event.at.slice(0, 16).replace("T", " ")} ${event.actor}: ${event.summary}`).join("\n") : "Nothing yet.";
  },
);

tool(
  "boardchief_unsorted",
  "The board's Unsorted: notes the owner jotted down for an agent to sort into cards, oldest first. Files attached to a note (pictures, videos, documents) are saved on this computer; their paths follow the note: read them.",
  { ...where },
  read,
  async (input) => {
    const board = pickBoard(input);
    const { notes } = await call<{ notes: UnsortedNote[] }>("GET", `/boards/${enc(board)}/unsorted`);
    if (!notes.length) return "Unsorted is empty.";
    const lines = [`# Unsorted on ${board} (${notes.length})`];
    for (const note of notes) {
      lines.push(`\n## ${note.id} · ${note.createdAt.slice(0, 16).replace("T", " ")}`, note.text || "(no text)");
      for (const item of note.media) lines.push(`attached: ${item.name} → ${await download(board, item)}`);
    }
    lines.push("\nSort them into cards (create, merge, or add to an existing card), then call boardchief_mark_sorted.");
    return lines.join("\n");
  },
);

tool(
  "boardchief_mark_sorted",
  "Mark Unsorted notes sorted, naming the cards they went into: they leave Unsorted.",
  {
    ...where,
    notes: z.array(z.string()).min(1).describe("The ids of the notes sorted."),
    cards: z.array(cardIdSchema).describe("The cards they went into, new or existing."),
  },
  write,
  async (input) => {
    const board = pickBoard(input);
    const cards = input.cards.map((cardId) => cardRef({ board, cardId }).cardId);
    await call("POST", `/boards/${enc(board)}/unsorted/sorted`, { notes: input.notes, cards });
    return `Sorted ${input.notes.length} ${input.notes.length === 1 ? "note" : "notes"} into ${cards.length} ${cards.length === 1 ? "card" : "cards"} · ${boardUrl(board)}`;
  },
);

// ---------- conversations ----------

// Codex has no hooks, so the MCP server uploads the project's conversations while it runs: at start,
// a little after each decision (once the call is in the transcript), and every few minutes.
let pending: NodeJS.Timeout | null = null;
function syncSoon() {
  if (!project || pending) return;
  const dir = project.dir;
  pending = setTimeout(() => { pending = null; syncInBackground(dir); }, 15_000);
}
function startSync(dir: string) {
  if (process.env.BOARDCHIEF_NO_SYNC === "1") return;
  syncInBackground(dir);
  setInterval(() => syncInBackground(dir), 5 * 60_000).unref();
}

if (project) startSync(project.dir);
else {
  // Wait for /boardchief to connect this folder, then show the tools.
  const manifests = projectDirs(process.cwd()).map((dir) => join(dir, ".boardchief", "project.json"));
  const watch = setInterval(() => {
    if (!manifests.some((file) => existsSync(file))) return;
    project = findProject(process.cwd());
    if (!project) return;
    clearInterval(watch);
    for (const registered of tools) registered.enable();
    startSync(project.dir);
  }, 2_000);
  watch.unref();
}

await server.connect(new StdioServerTransport());
