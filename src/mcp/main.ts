// BoardChief for agents: an MCP server on stdio that works with a board through its HTTP API.
// Claude Code and Codex start it; it finds the board from the project the agent works in
// (.boardchief/project.json) and acts as "agent".
//
// Settings come from ~/.config/boardchief/agent.env (KEY=value lines), so the Access secret stays out
// of Claude's and Codex's own config files:
//   BOARDCHIEF_URL        where the board's server is (default http://127.0.0.1:4317)
//   BOARDCHIEF_ACCESS_ID  with BOARDCHIEF_ACCESS_SECRET: a Cloudflare Access service token, when the
//                         board sits behind Cloudflare Access
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { STATUS_LABELS, STATUSES, type Board, type BoardEvent, type Card, type CardWithDecisions, type Decision, type Status } from "../core/model.ts";

const SETTINGS = join(homedir(), ".config", "boardchief", "agent.env");
if (existsSync(SETTINGS)) process.loadEnvFile(SETTINGS);

const BASE = (process.env.BOARDCHIEF_URL ?? "http://127.0.0.1:4317").replace(/\/+$/u, "");

const INSTRUCTIONS = `BoardChief is the owner's planning board. Every piece of work is a card; read the card before working on it and keep it true while you work.

A card's layout, and what goes in each part:
- Goal: what the card is for, 1–3 sentences. Set once; change it only when the owner changes the aim.
- Done when: acceptance criteria, one checkable line each.
- Status: where the work stands now, in a few sentences. Replace it, do not append a diary.
- Next step: the one next concrete action.
- Decisions: record_decision the moment a choice is made: what was decided and why, what was set aside, who decided, the commits.
- Details: anything longer (measurements, links, notes), Markdown.

Write like a careful engineer's notebook: facts, numbers, file paths, commits. No filler, no praise, no restating the title, no "I have successfully…". If a line would not help the owner decide or check something, leave it out.

Flow: Backlog → Todo (chosen next) → In Progress (move a card there when you start it) → Review → Done.
When your work on a card is finished, call ask_owner on it: a short note with only what is new, the steps the owner should try, and questions with choices when something needs their decision. That puts the card in Review. Never mark a card done: only the owner does, after reviewing. Read the owner's answers in the card's review (get_card) before continuing; a card sent back is in Todo with their answers.

Tags: "owner" when the owner must act, "agent" when an agent can do it. Refer to a card as “<title>” · boardchief:<board>/<card>.`;

// ---------- the board's API ----------

class BoardError extends Error {}

function headers(): Record<string, string> {
  const result: Record<string, string> = { "content-type": "application/json" };
  const id = process.env.BOARDCHIEF_ACCESS_ID;
  const secret = process.env.BOARDCHIEF_ACCESS_SECRET;
  if (id || secret) {
    if (!id || !secret) throw new BoardError("Set both BOARDCHIEF_ACCESS_ID and BOARDCHIEF_ACCESS_SECRET, or neither.");
    result["cf-access-client-id"] = id;
    result["cf-access-client-secret"] = secret;
  }
  return result;
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`${BASE}/api${path}`, { method, headers: headers(), ...(body === undefined ? {} : { body: JSON.stringify({ ...body as object, actor: "agent" }) }) });
  } catch (failure) {
    throw new BoardError(`The board's server at ${BASE} does not answer (${failure instanceof Error ? failure.message : String(failure)}).`);
  }
  if (response.status === 204) return undefined as T;
  const text = await response.text();
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new BoardError(`The board's server at ${BASE} answered ${response.status} with something that is not the board's API${response.redirected || /<html/iu.test(text) ? " (a login page? check the Access token)" : ""}.`);
  }
  if (!response.ok) throw new BoardError((data as { error?: string }).error ?? `The board answered ${response.status}.`);
  return data as T;
}

const enc = encodeURIComponent;
const cardPath = (board: string, card: string, rest = "") => `/boards/${enc(board)}/cards/${enc(card)}${rest}`;

// ---------- which board ----------

/** The board named in the project's .boardchief/project.json; a git worktree uses its main checkout's. */
function boardOf(cwd: string): string {
  const read = (dir: string) => {
    const file = join(dir, ".boardchief", "project.json");
    if (!existsSync(file)) return null;
    const board = (JSON.parse(readFileSync(file, "utf8")) as { board?: unknown }).board;
    if (typeof board !== "string" || !board) throw new BoardError(`${file} names no board: add "board": "<board id>".`);
    return board;
  };
  const here = read(cwd);
  if (here) return here;
  let main: string | null = null;
  try {
    main = dirname(execFileSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim());
  } catch {
    // not a git checkout
  }
  const there = main ? read(main) : null;
  if (there) return there;
  throw new BoardError(`No board for ${cwd}: pass board, or add .boardchief/project.json with {"board": "<board id>"} to the project.`);
}

const where = {
  board: z.string().optional().describe("Board id. Leave it out to use the board of the project in cwd."),
  cwd: z.string().optional().describe("The project's absolute path, to find its board. Defaults to the directory the agent runs in."),
};

function pickBoard(input: { board?: string | undefined; cwd?: string | undefined }) {
  return input.board ?? boardOf(resolve(input.cwd ?? process.cwd()));
}

// ---------- how things read ----------

const boardUrl = (board: string) => `${BASE}/b/${enc(board)}`;
const cardUrl = (board: string, card: string) => `${BASE}/b/${enc(board)}/c/${enc(card)}`;

function tile(card: Card): string {
  const flags = [
    card.isGroup ? "group" : null,
    card.review?.waitingOn === "owner" ? "waiting on the owner" : card.review?.waitingOn === "agent" ? "owner answered: read the review" : null,
    card.blockedBy ? `blocked by ${card.blockedBy}` : null,
    card.tags.length ? card.tags.join(", ") : null,
  ].filter(Boolean);
  const next = card.nextStep ? `\n    next: ${oneLine(card.nextStep, 140)}` : "";
  return `- ${card.id} · ${card.title}${flags.length ? ` [${flags.join("; ")}]` : ""}${card.groupId ? ` (in ${card.groupId})` : ""}${next}`;
}

function oneLine(text: string, max: number) {
  const line = text.replace(/\s+/gu, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1)}…` : line;
}

function decisionLine(decision: Decision) {
  return `- ${decision.id} (${decision.by}, ${decision.at.slice(0, 10)}): ${decision.text}${decision.rejected ? `\n  set aside: ${decision.rejected}` : ""}${decision.commits.length ? `\n  commits: ${decision.commits.join(", ")}` : ""}`;
}

function fullCard(board: string, card: CardWithDecisions): string {
  const parts = [
    `# ${card.title}`,
    `id: ${card.id} · ${STATUS_LABELS[card.status]}${card.groupId ? ` · in group ${card.groupId}` : ""}${card.isGroup ? " · group" : ""}${card.tags.length ? ` · tags: ${card.tags.join(", ")}` : ""}${card.blockedBy ? ` · blocked by ${card.blockedBy}` : ""}`,
    `link: ${cardUrl(board, card.id)}`,
    `## Goal\n${card.goal ?? "(not set)"}`,
    `## Done when\n${card.doneWhen.length ? card.doneWhen.map((line) => `- ${line}`).join("\n") : "(not set)"}`,
    `## Status\n${card.statusNote ?? "(not set)"}`,
    `## Next step\n${card.nextStep ?? "(not set)"}`,
    `## Decisions\n${card.decisions.length ? card.decisions.map(decisionLine).join("\n") : "(none)"}`,
  ];
  if (card.details.trim()) parts.push(`## Details\n${card.details.trim()}`);
  const review = card.review;
  if (review && (review.thread.length || review.questions.length || review.checks.length)) {
    const lines = [`## Review (${review.waitingOn ? `waiting on the ${review.waitingOn}` : "closed"})`];
    for (const question of review.questions) lines.push(`- question ${question.id}: ${question.prompt}${question.options ? ` [${question.options.join(" / ")}]` : ""} → ${question.answer ?? "(not answered)"}`);
    for (const check of review.checks) lines.push(`- step ${check.id}: ${check.text} → ${check.done ? "works" : check.problem ? `problem: ${check.problem}` : "(not checked)"}`);
    const recent = review.thread.slice(-6);
    if (review.thread.length > recent.length) lines.push(`(${review.thread.length - recent.length} earlier turns)`);
    for (const turn of recent) lines.push(`- ${turn.at.slice(0, 16).replace("T", " ")} ${turn.by}${turn.kind === "note" ? "" : ` (${turn.kind})`}: ${turn.text ?? ""}`);
    parts.push(lines.join("\n"));
  }
  return parts.join("\n\n");
}

// ---------- tools ----------

const server = new McpServer({ name: "boardchief", version: "0.1.0" }, { instructions: INSTRUCTIONS });

function tool<Shape extends z.ZodRawShape>(name: string, description: string, shape: Shape, run: (input: z.infer<z.ZodObject<Shape>>) => Promise<string>) {
  server.registerTool(name, { description, inputSchema: shape }, (async (input: z.infer<z.ZodObject<Shape>>) => {
    try {
      return { content: [{ type: "text" as const, text: await run(input) }] };
    } catch (failure) {
      return { isError: true, content: [{ type: "text" as const, text: failure instanceof Error ? failure.message : String(failure) }] };
    }
  }) as never);
}

const statusSchema = z.enum(STATUSES as unknown as [Status, ...Status[]]);
const layout = {
  goal: z.string().nullable().optional().describe("What the card is for, 1–3 sentences."),
  doneWhen: z.array(z.string()).optional().describe("Acceptance criteria, one checkable line each. Replaces the list."),
  statusNote: z.string().nullable().optional().describe("Where the work stands now. Replaces the old status."),
  nextStep: z.string().nullable().optional().describe("The one next concrete action."),
  details: z.string().optional().describe("Longer notes in Markdown. Replaces the old details."),
  tags: z.array(z.string()).optional().describe('Replaces the tags. "owner" when the owner must act, "agent" when an agent can.'),
};

tool("boardchief_list_boards", "List the boards on the server.", {}, async () => {
  const { boards } = await call<{ boards: Board[] }>("GET", "/boards");
  return boards.length ? boards.map((board) => `- ${board.id} · ${board.title} · ${boardUrl(board.id)}`).join("\n") : "No boards yet.";
});

tool(
  "boardchief_get_board",
  "The board at a glance: its cards by column in the owner's order, with next steps and flags. Done and Archived are counted unless asked for. Filter with query (words in title, goal, status, next step or tags) or status.",
  {
    ...where,
    query: z.string().optional().describe("Only cards whose text contains all these words."),
    status: z.array(statusSchema).optional().describe("Only these columns."),
  },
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

tool("boardchief_get_card", "One card in full: its layout, decisions, details and review (the owner's answers).", { ...where, cardId: z.string() }, async (input) => {
  const board = pickBoard(input);
  const { card } = await call<{ card: CardWithDecisions }>("GET", cardPath(board, input.cardId));
  return fullCard(board, card);
});

tool(
  "boardchief_create_card",
  "Create a card. New work goes to Backlog unless the owner chose it (Todo) or you start it now (In Progress). Fill Goal and Done when; a group holds related cards (isGroup), and a card joins one with groupId.",
  {
    ...where,
    title: z.string().describe("Short and specific: what will be true when it is done."),
    status: statusSchema.optional().describe("Column; Backlog by default. Never Done."),
    position: z.enum(["top", "bottom"]).optional().describe("Where in the column; top by default."),
    groupId: z.string().nullable().optional(),
    isGroup: z.boolean().optional(),
    ...layout,
  },
  async (input) => {
    const board = pickBoard(input);
    if (input.status === "done") throw new BoardError("Only the owner marks cards done; create it in another column.");
    const { board: _board, cwd: _cwd, ...body } = input;
    const { card } = await call<{ card: Card }>("POST", `/boards/${enc(board)}/cards`, body);
    return `Created “${card.title}” · boardchief:${board}/${card.id} in ${STATUS_LABELS[card.status]}.\n${cardUrl(board, card.id)}`;
  },
);

tool(
  "boardchief_update_card",
  "Change a card's title or layout. Only the fields you send change; each one replaces the old value.",
  {
    ...where,
    cardId: z.string(),
    title: z.string().optional(),
    blockedBy: z.string().nullable().optional().describe("The card id this one waits for, or null."),
    groupId: z.string().nullable().optional(),
    ...layout,
  },
  async (input) => {
    const board = pickBoard(input);
    const { board: _board, cwd: _cwd, cardId, ...body } = input;
    const { card } = await call<{ card: Card }>("PATCH", cardPath(board, cardId), body);
    return `Updated “${card.title}” · boardchief:${board}/${card.id}.`;
  },
);

tool(
  "boardchief_move_card",
  "Move a card to a column, at the top or after another card. Move a card to In Progress when you start it. To finish, use ask_owner instead: only the owner marks a card done.",
  {
    ...where,
    cardId: z.string(),
    status: statusSchema,
    afterId: z.string().nullable().optional().describe("Put it right after this card (null: first)."),
    position: z.enum(["top", "bottom"]).optional(),
  },
  async (input) => {
    const board = pickBoard(input);
    const { board: _board, cwd: _cwd, cardId, ...body } = input;
    const { card } = await call<{ card: Card }>("POST", cardPath(board, cardId, "/move"), body);
    return `“${card.title}” is in ${STATUS_LABELS[card.status]}.`;
  },
);

tool(
  "boardchief_record_decision",
  "Record a decision on a card the moment it is made: what was decided and why, in one or two sentences; what was set aside and why; who decided; the commits that carry it out. Pass decisionId to amend one (for example to add commits).",
  {
    ...where,
    cardId: z.string(),
    text: z.string().optional().describe("What was decided, and why."),
    rejected: z.string().nullable().optional().describe("What was set aside, and why."),
    by: z.enum(["owner", "agent"]).optional().describe("Who decided. The owner when they chose it, even if you proposed it."),
    commits: z.array(z.string()).optional().describe("Commit hashes."),
    decisionId: z.string().optional().describe("Amend this decision instead of adding one."),
  },
  async (input) => {
    const board = pickBoard(input);
    const { board: _board, cwd: _cwd, cardId, ...body } = input;
    const { decision } = await call<{ decision: Decision }>("POST", cardPath(board, cardId, "/decisions"), body);
    return `Recorded ${decision.id} on boardchief:${board}/${cardId}.`;
  },
);

tool(
  "boardchief_ask_owner",
  "Hand work to the owner: the card goes to Review, waiting on them, and shows up in their Swipeview. Write a short note with only what is new since they last looked, steps they can try (each one checkable), and questions when something needs their decision (choice with 2–8 options, yes-no, or text). Questions or steps start a new round; a note alone replies within the current one.",
  {
    ...where,
    cardId: z.string(),
    note: z.string().optional().describe("What is new: what you did and what you are unsure about. A few lines."),
    questions: z.array(z.object({
      prompt: z.string(),
      kind: z.enum(["choice", "yes-no", "text"]),
      options: z.array(z.string()).optional().describe("For choice: 2–8 options."),
    })).optional(),
    checks: z.array(z.string()).optional().describe("Steps for the owner to try, one each."),
  },
  async (input) => {
    const board = pickBoard(input);
    const { board: _board, cwd: _cwd, cardId, ...body } = input;
    const { card } = await call<{ card: Card }>("POST", cardPath(board, cardId, "/review/ask"), body);
    return `“${card.title}” is in Review, waiting on the owner. They answer in Swipeview: ${BASE}/b/${enc(board)}/swipeview`;
  },
);

tool("boardchief_history", "What happened on the board lately, newest first.", { ...where, limit: z.number().int().min(1).max(200).optional() }, async (input) => {
  const board = pickBoard(input);
  const { events } = await call<{ events: BoardEvent[] }>("GET", `/boards/${enc(board)}/events?limit=${input.limit ?? 30}`);
  return events.length ? events.map((event) => `- ${event.at.slice(0, 16).replace("T", " ")} ${event.actor}: ${event.summary}`).join("\n") : "Nothing yet.";
});

await server.connect(new StdioServerTransport());
