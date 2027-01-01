// The boardchief_* tools agents work with a board through: Claude Code, Codex and Claude in the cloud
// alike, at the board's own address (src/server/mcp.ts).
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { ContentBlock } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import { CARD_COLORS, CARD_TYPES, cardReference, STATUS_LABELS, STATUSES, type Board, type BoardEvent, type Card, type CardColor, type CardType, type CardWithDecisions, type Decision, type Media, type UnsortedNote, type Status } from "../core/model.ts";
import type { DecisionLink, SessionMeta } from "../core/sessions.ts";

/** A mistake the agent can put right: its message is the tool's answer. */
export class ToolError extends Error {}

const enc = encodeURIComponent;
const cardPath = (board: string, card: string, rest = "") => `/boards/${enc(board)}/cards/${enc(card)}${rest}`;

/** An owner's file as the agent gets it: a line that says where it is, and its content when it comes along. */
export interface ShownFile { line: string; content?: ContentBlock }

/** One request's way to the board. */
export interface Host {
  /** The board's address, for links. */
  base: string;
  /** The board's HTTP API, as "agent". */
  call<T>(method: string, path: string, body?: unknown): Promise<T>;
  /** Which agent this is. */
  agent: string | undefined;
  /** An owner's file, for the agent to look at. */
  show(board: string, media: Media): Promise<ShownFile>;
}

const where = {
  board: z.string().optional().describe("Board id: the one in .boardchief/project.json at the top of the project's repository. Not needed with a boardchief:<board>/<card> reference."),
};

function pickBoard({ board }: { board?: string | undefined }) {
  if (!board) throw new ToolError("Say which board: the id in .boardchief/project.json at the top of the project's repository, or one from boardchief_list_boards.");
  return board;
}

/** A card id, or a boardchief:<board>/<card>[#decision] reference, as board and card. */
function cardRef(input: { board?: string | undefined; cardId: string }) {
  const ref = /^boardchief:([^/\s]+)\/([^#\s]+)/u.exec(input.cardId.trim());
  return ref ? { board: ref[1]!, cardId: ref[2]! } : { board: pickBoard(input), cardId: input.cardId.trim() };
}

export function registerTools(server: McpServer, { base: BASE, call, agent, show }: Host) {
// ---------- how things read ----------

const boardUrl = (board: string) => `${BASE}/b/${enc(board)}`;
const cardUrl = (board: string, card: string) => `${BASE}/b/${enc(board)}/c/${enc(card)}`;

function oneLine(text: string, max: number) {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function tile(card: Card): string {
  const flags = [
    card.review?.waitingOn === "owner" ? "waiting on the owner" : card.review?.waitingOn === "agent" ? "the owner answered: read its review" : null,
    card.blockedBy ? `blocked by ${card.blockedBy}` : null,
    card.type ? `type: ${card.type}` : null,
    card.color ? `color: ${card.color}` : null,
    card.branch ? `branch: ${card.branch}` : null,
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

function fullCard(board: string, card: CardWithDecisions, links: Record<string, DecisionLink>, files: Record<string, ShownFile> = {}): string {
  const parts = [
    `# ${card.title}`,
    `boardchief:${board}/${card.id} · ${STATUS_LABELS[card.status]}${card.type ? ` · type: ${card.type}` : ""}${card.color ? ` · color: ${card.color}` : ""}${card.branch ? ` · branch: ${card.branch}` : ""}${card.tags.length ? ` · tags: ${card.tags.join(", ")}` : ""}${card.blockedBy ? ` · blocked by ${card.blockedBy}` : ""}`,
    `link: ${cardUrl(board, card.id)}${card.commits.length ? `\ncommits: ${card.commits.join(", ")}` : ""}`,
    `## Goal\n${card.goal ?? "(not set)"}`,
    `## Done when\n${card.doneWhen.length ? card.doneWhen.map((line) => `- ${line}`).join("\n") : "(not set)"}`,
    `## Status\n${card.statusNote ?? "(not set)"}`,
    `## Next step\n${card.nextStep ?? "(not set)"}`,
    `## Decisions\n${card.decisions.length ? card.decisions.map((decision) => decisionLine(decision, links[decision.id])).join("\n") : "(none)"}`,
  ];
  if (card.details.trim()) parts.push(`## Details\n${card.details.trim()}`);
  if (card.media.length) {
    parts.push(`## Attachments\n${card.media.map((item) => `- ${item.caption ?? item.name}${files[item.id] ? ` → ${files[item.id]!.line}` : ""}`).join("\n")}`);
  }
  const review = card.review;
  if (review && (review.thread.length || review.questions.length || review.checks.length)) {
    const lines = [`## Review (${review.waitingOn === "owner" ? "waiting on the owner" : review.waitingOn === "agent" ? "the owner answered: your turn" : "closed"})`];
    for (const question of review.questions) lines.push(`- question ${question.id}: ${question.prompt}${question.options ? ` [${question.options.join(" / ")}]` : ""} → ${question.answer ?? "(not answered)"}`);
    for (const check of review.checks) lines.push(`- step ${check.id}: ${check.text} → ${check.done ? "works" : check.problem ? `problem: ${check.problem}` : "(not checked)"}`);
    const recent = review.thread.slice(-6);
    if (review.thread.length > recent.length) lines.push(`(${review.thread.length - recent.length} earlier turns)`);
    for (const turn of recent) {
      lines.push(`- ${turn.at.slice(0, 16).replace("T", " ")} ${turn.by}${turn.kind === "note" ? "" : ` (${turn.kind})`}: ${turn.text ?? ""}`);
      // The owner's files, where the agent can look at them.
      for (const item of turn.media ?? []) if (files[item.id]) lines.push(`  attached: ${item.caption ?? item.name} → ${files[item.id]!.line}`);
    }
    parts.push(lines.join("\n"));
  }
  return parts.join("\n\n");
}

// ---------- tools ----------


function tool<Shape extends z.ZodRawShape>(name: string, description: string, shape: Shape, annotations: { readOnlyHint?: boolean; destructiveHint?: boolean }, run: (input: z.infer<z.ZodObject<Shape>>) => Promise<string | { text: string; files: ShownFile[] }>) {
  server.registerTool(name, { description, inputSchema: shape, annotations }, (async (input: z.infer<z.ZodObject<Shape>>) => {
    try {
      const result = await run(input);
      if (typeof result === "string") return { content: [{ type: "text" as const, text: result }] };
      return { content: [{ type: "text" as const, text: result.text }, ...result.files.flatMap((file) => file.content ?? [])] };
    } catch (failure) {
      return { isError: true, content: [{ type: "text" as const, text: failure instanceof Error ? failure.message : String(failure) }] };
    }
  }) as never);
}

const read = { readOnlyHint: true };
const write = { readOnlyHint: false, destructiveHint: false };

const statusSchema = z.enum(STATUSES as unknown as [Status, ...Status[]]);
const cardColorSchema = z.enum(CARD_COLORS as unknown as [CardColor, ...CardColor[]]);
const cardTypeSchema = z.enum(CARD_TYPES as unknown as [CardType, ...CardType[]]);
const cardIdSchema = z.string().describe("The card's id, or a boardchief:<board>/<card> reference.");
const mediaSchema = z.array(z.object({
  id: z.string().describe("The file's id, m-…, from uploading it."),
  caption: z.string().optional().describe("What it shows, in a few words."),
})).optional();
const layout = {
  goal: z.string().nullable().optional().describe("What the card is for: one plain sentence, at most 240 characters, only when the title does not say it."),
  doneWhen: z.array(z.string()).optional().describe("At most 6 checks that decide the card is done, one short line each (at most 120 characters). Replaces the list."),
  statusNote: z.string().nullable().optional().describe("Where the work stands now, in one or two plain sentences the owner reads at a glance (at most 200 characters): no commit ids, test counts or paths. Replaces the old one."),
  nextStep: z.string().nullable().optional().describe("The one next action, one short sentence (at most 160 characters)."),
  details: z.string().optional().describe("Only what git and the code do not hold, in Markdown: measurements, links, open questions. No lists of commits or files. Replaces the old details."),
  media: mediaSchema.describe("Pictures, videos or documents attached to the card (replaces the list; pass [] to clear)."),
  type: cardTypeSchema.nullable().optional().describe("Kind of card: feature, bug, refactor, chore, docs, idea (null to clear). Use this instead of putting the kind in tags."),
  color: cardColorSchema.nullable().optional().describe("Optional card color for visual grouping on the board: red, orange, yellow, green, blue, purple (null to clear)."),
  tags: z.array(z.string()).optional().describe('Replaces the tags: optional short topic words (never "owner", "agent", or card types).'),
  branch: z.string().nullable().optional().describe("Git branch this card's work lives on, when not on the default branch (null to clear)."),
  commits: z.array(z.string()).optional().describe("Commit hashes for this card (7–40 hex chars)."),
};
const strip = <T extends { board?: unknown; cardId?: unknown }>({ board: _board, cardId: _card, ...rest }: T) => rest;

tool("boardchief_list_boards", "List the boards on the server, with their links.", {}, read, async () => {
  const { boards } = await call<{ boards: Board[] }>("GET", "/boards");
  return boards.length ? boards.map((board) => `- ${board.id} · ${board.title} · ${boardUrl(board.id)}`).join("\n") : "No boards yet.";
});

tool(
  "boardchief_create_board",
  "Create a board for a project, when the owner asks to set BoardChief up for it (look in boardchief_list_boards first: it may have one). Then write its id to .boardchief/project.json at the top of the repository, as the answer says, and commit that file with the project.",
  { title: z.string().describe("The project's name."), id: z.string().optional().describe("Short id for links, a-z, 0-9 and dashes; made from the title by default.") },
  write,
  async (input) => {
    const { board } = await call<{ board: Board }>("POST", "/boards", input);
    return `Created “${board.title}” · ${boardUrl(board.id)}\nWrite .boardchief/project.json: {"board": "${board.id}"}`;
  },
);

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
      const text = [card.id, card.title, card.goal, card.statusNote, card.nextStep, card.type, card.color, card.branch, ...card.tags].join(" ").toLowerCase();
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
  `One card in full: its parts, decisions (and which have a conversation), Details, and the review: the owner's answers, checked steps, the thread. Files the owner attached (pictures, videos, documents) come with the answer where they can be read: pictures and text.`,
  { ...where, cardId: cardIdSchema },
  read,
  async (input) => {
    const { board, cardId } = cardRef(input);
    const { card, conversations } = await call<{ card: CardWithDecisions; conversations: Record<string, DecisionLink> }>("GET", cardPath(board, cardId));
    const reviewOwners = (card.review?.thread.slice(-6) ?? []).filter((turn) => turn.by === "owner").flatMap((turn) => turn.media ?? []);
    const seen = new Set<string>();
    const media = [...card.media, ...reviewOwners].filter((item) => (seen.has(item.id) ? false : (seen.add(item.id), true)));
    const files = Object.fromEntries(await Promise.all(media.map(async (item) => [item.id, await show(board, item)] as const)));
    return { text: fullCard(board, card, conversations, files), files: Object.values(files) };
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
    if (input.status === "done") throw new ToolError("Only the owner marks cards done: create it in another column.");
    const { card } = await call<{ card: Card }>("POST", `/boards/${enc(board)}/cards`, strip(input));
    return `Created ${cardReference(board, card)} in ${STATUS_LABELS[card.status]}.\n${cardUrl(board, card.id)}`;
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
    return `Updated ${cardReference(board, card)}.`;
  },
);

tool(
  "boardchief_move_card",
  "Move a card to a column: top, bottom, or after another card. In Progress when you start it (pass branch when working on a separate git branch). Finished work goes through boardchief_ask_owner; only the owner moves a card to Done.",
  {
    ...where,
    cardId: cardIdSchema,
    status: statusSchema.describe("The column."),
    afterId: z.string().nullable().optional().describe("Put it right after this card in the column; null for first."),
    position: z.enum(["top", "bottom"]).optional().describe("Top or bottom of the column, when afterId is not given."),
    branch: layout.branch,
  },
  write,
  async (input) => {
    const { board, cardId } = cardRef(input);
    const { card } = await call<{ card: Card }>("POST", cardPath(board, cardId, "/move"), strip(input));
    return `${cardReference(board, card)} is in ${STATUS_LABELS[card.status]}.`;
  },
);

tool(
  "boardchief_record_decision",
  `Record a decision the moment it is made (the owner chose, an approach was agreed, a cause found, an option dropped), not at the end: say why in the text; where the conversation is kept, the call marks this place in it and the card links there. decisionId amends one, e.g. to add its commits.`,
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
    if (!input.decisionId && !input.text?.trim()) throw new ToolError("Say what was decided: text.");
    const { decision } = await call<{ decision: Decision }>("POST", cardPath(board, cardId, "/decisions"), { ...strip(input), agent });
    return `${input.decisionId ? "Amended" : "Recorded"} ${decision.id} · boardchief:${board}/${decision.cardId}#${decision.id}.`;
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
    if (!id) throw new ToolError(`Not a decision id: ${input.decisionId}.`);
    const query = new URLSearchParams(Object.entries({ before: input.before, after: input.after, thinking: input.thinking }).filter(([, value]) => value !== undefined).map(([key, value]) => [key, String(value)]));
    const found = await call<{ boardId: string; cardId: string; decision: Decision; link: DecisionLink | null; meta: SessionMeta | null; excerpt: { from: number; to: number; text: string } | null }>("GET", `/decisions/${enc(id)}/conversation?${query}`);
    const head = [`# ${found.decision.id} on boardchief:${found.boardId}/${found.cardId}`, decisionLine(found.decision, found.link ?? undefined), `card: ${cardUrl(found.boardId, found.cardId)}`];
    if (!found.link || !found.excerpt) return [...head, "\nIts conversation is not on the board: it was recorded outside an uploaded session, or the upload has not arrived yet."].join("\n");
    const meta = found.meta;
    const ran = [found.link.agent, found.link.model, found.link.effort ? `effort ${found.link.effort}` : null, meta?.gitBranch ? `branch ${meta.gitBranch}` : null].filter(Boolean).join(", ");
    return [...head, `\n## Conversation “${meta?.title ?? found.link.sessionId}” (${ran}), messages ${found.excerpt.from}–${found.excerpt.to - 1}\n`, found.excerpt.text].join("\n");
  },
);

tool(
  "boardchief_ask_owner",
  `Hand the work to the owner, once the card is finished or you cannot go on without them (not after each change): the card goes to Review, waiting on them, and into their Swipeview. Send what is new since they last looked, steps to try (one action each), and questions only where they decide. If the result can be seen and the session says how to upload files, attach a screenshot or short video as proof, to the note or its step; if they choose between looks, attach each variant to the question. Questions or steps start a new round; a note alone replies in the current one.`,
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
    })).optional().describe("Decisions only (choice, yes-no, or open text when you need a specific value like a name or URL). Never use text questions to ask whether something looks good or works — put those in checks."),
    checks: z.array(z.union([
      z.string(),
      z.object({ text: z.string(), media: mediaSchema.describe("What it should look like.") }),
    ])).optional().describe("Steps or results the owner verifies, one per item (works / problem with feedback): anything you ask \"does this work or look right?\"."),
    commits: z.array(z.string()).optional().describe("Commit hashes made for this card (merged with existing)."),
  },
  write,
  async (input) => {
    const { board, cardId } = cardRef(input);
    const { card } = await call<{ card: Card }>("POST", cardPath(board, cardId, "/review/ask"), { ...strip(input), agent });
    return `${cardReference(board, card)} is in Review, waiting on the owner: ${cardUrl(board, card.id)} (Swipeview: ${cardUrl(board, card.id)}/swipeview)`;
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
    return `${cardReference(board, card)}: the owner's reply is on the card${card.status === "done" ? ", and it is Done" : ""}. ${cardUrl(board, card.id)}`;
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
  `The board's Unsorted: notes the owner jotted down for an agent to sort into cards, oldest first. Files attached to a note (pictures, videos, documents) come with the answer where they can be read: pictures and text.`,
  { ...where },
  read,
  async (input) => {
    const board = pickBoard(input);
    const { notes } = await call<{ notes: UnsortedNote[] }>("GET", `/boards/${enc(board)}/unsorted`);
    if (!notes.length) return "Unsorted is empty.";
    const files: ShownFile[] = [];
    const lines = [`# Unsorted on ${board} (${notes.length})`];
    for (const note of notes) {
      lines.push(`\n## ${note.id} · ${note.createdAt.slice(0, 16).replace("T", " ")}`, note.text || "(no text)");
      for (const item of note.media) {
        const file = await show(board, item);
        files.push(file);
        lines.push(`attached: ${item.name} → ${file.line}`);
      }
    }
    lines.push("\nSort them into cards (create, merge, or add to an existing card), then call boardchief_mark_sorted.");
    return { text: lines.join("\n"), files };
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

}
