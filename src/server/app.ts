// The HTTP API the board page and agents use. Open pages hear about changes over /api/socket
// (socket.ts).
import { basename } from "node:path";
import { Hono } from "hono";
import { isStatus, type Actor } from "../core/model.ts";
import { OWNER_VERDICTS, type OwnerVerdict } from "../core/review.ts";
import { MEDIA_LIMIT, mediaFile, readMedia, saveMedia } from "../core/media.ts";
import type { SessionAgent } from "../core/conversation.ts";
import type { Attachment, OutgoingMessage, Run, SentFile } from "../core/run.ts";
import type { Media } from "../core/model.ts";
import { appendSessionBatch, excerptText, isSessionAgent, readCardLinks, readDecisionLinks, readSessionMessages, readSessionMeta, readSessionWindow, sessionOffsets, type DecisionLink } from "../core/sessions.ts";
import { InvalidError, NotFoundError, Store } from "../core/store.ts";
import { AccessDenied } from "./access.ts";
import type { Runs } from "../core/runs.ts";
import type { Hub } from "./socket.ts";

type Body = Record<string, unknown>;

function actorOf(body: Body): Actor {
  return body.actor === "agent" ? "agent" : "owner";
}

function stringList(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : undefined;
}

function nullableString(value: unknown): string | null | undefined {
  return value === null ? null : typeof value === "string" ? value : undefined;
}

/** Only the fields a request actually sent, so a missing field never clears one. */
function defined<T extends Record<string, unknown>>(value: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as never;
}

export interface AppOptions {
  /** Checks Cloudflare Access's token on every request; absent when the board is only on this machine. */
  verifyAccess?: (token: string | undefined) => Promise<unknown>;
  /** Where the agents' conversations are archived. */
  sessionsRoot: string;
  /** Where pictures and videos attached to reviews are kept. */
  mediaRoot: string;
  /** The conversations started from the board, and the live connections that carry them. */
  runs: Runs;
  hub: Hub;
}

export function createApp(store: Store, options: AppOptions) {
  const app = new Hono();

  // For the container's health check; says nothing about the board.
  app.get("/healthz", (c) => c.text("ok"));

  const { verifyAccess, sessionsRoot, mediaRoot, runs, hub } = options;
  if (verifyAccess) {
    app.use("*", async (c, next) => {
      try {
        await verifyAccess(c.req.header("cf-access-jwt-assertion"));
      } catch (error) {
        return c.json({ error: error instanceof AccessDenied ? error.message : "Cloudflare Access could not be checked." }, 403);
      }
      await next();
    });
  }

  app.onError((error, c) => {
    if (error instanceof NotFoundError) return c.json({ error: error.message }, 404);
    if (error instanceof InvalidError) return c.json({ error: error.message }, 422);
    console.error(error);
    return c.json({ error: "Something went wrong on the board's server." }, 500);
  });

  const api = new Hono();

  api.get("/boards", (c) => c.json({ boards: store.listBoards() }));

  api.post("/boards", async (c) => {
    const body = await c.req.json<Body>();
    return c.json({ board: store.createBoard(defined({ id: typeof body.id === "string" ? body.id : undefined, title: String(body.title ?? "") })) }, 201);
  });

  api.get("/boards/:board", (c) => {
    const boardId = c.req.param("board");
    return c.json({ board: store.board(boardId), cards: store.cards(boardId), decisions: store.decisions(boardId), runs: runs.active(boardId), computer: hub.online(boardId)?.name ?? null });
  });

  api.get("/boards/:board/cards/:card", async (c) => {
    const card = store.card(c.req.param("board"), c.req.param("card"));
    const links = await readDecisionLinks(sessionsRoot);
    // Where each decision was made, for the decisions whose conversation has arrived.
    const conversations: Record<string, DecisionLink> = {};
    for (const decision of card.decisions) if (links[decision.id]) conversations[decision.id] = links[decision.id]!;
    return c.json({ card, conversations });
  });

  api.post("/boards/:board/cards", async (c) => {
    const body = await c.req.json<Body>();
    const status = isStatus(body.status) ? body.status : undefined;
    const card = store.createCard(c.req.param("board"), defined({
      title: String(body.title ?? ""),
      status,
      position: body.position === "bottom" ? "bottom" as const : body.position === "top" ? "top" as const : undefined,
      goal: nullableString(body.goal),
      doneWhen: stringList(body.doneWhen),
      statusNote: nullableString(body.statusNote),
      nextStep: nullableString(body.nextStep),
      details: typeof body.details === "string" ? body.details : undefined,
      tags: stringList(body.tags),
    }), actorOf(body));
    return c.json({ card }, 201);
  });

  api.patch("/boards/:board/cards/:card", async (c) => {
    const body = await c.req.json<Body>();
    const card = store.updateCard(c.req.param("board"), c.req.param("card"), defined({
      title: typeof body.title === "string" ? body.title : undefined,
      goal: nullableString(body.goal),
      doneWhen: stringList(body.doneWhen),
      statusNote: nullableString(body.statusNote),
      nextStep: nullableString(body.nextStep),
      details: typeof body.details === "string" ? body.details : undefined,
      tags: stringList(body.tags),
      blockedBy: nullableString(body.blockedBy),
    }), actorOf(body));
    return c.json({ card });
  });

  api.post("/boards/:board/columns/:status/order", async (c) => {
    const body = await c.req.json<Body>();
    const status = c.req.param("status");
    if (!isStatus(status)) throw new InvalidError(`Unknown column ${status}.`);
    store.orderColumn(c.req.param("board"), status, stringList(body.ids) ?? [], actorOf(body));
    return c.body(null, 204);
  });

  api.post("/boards/:board/cards/:card/move", async (c) => {
    const body = await c.req.json<Body>();
    if (!isStatus(body.status)) throw new InvalidError("Say which column: status.");
    const card = store.moveCard(c.req.param("board"), c.req.param("card"), defined({
      status: body.status,
      afterId: nullableString(body.afterId),
      position: body.position === "bottom" ? "bottom" as const : body.position === "top" ? "top" as const : undefined,
    }), actorOf(body));
    return c.json({ card });
  });

  api.delete("/boards/:board/cards/:card", (c) => {
    store.deleteCard(c.req.param("board"), c.req.param("card"));
    return c.body(null, 204);
  });

  api.post("/boards/:board/cards/:card/decisions", async (c) => {
    const body = await c.req.json<Body>();
    const decision = store.recordDecision(c.req.param("board"), c.req.param("card"), defined({
      decisionId: typeof body.decisionId === "string" ? body.decisionId : undefined,
      text: typeof body.text === "string" ? body.text : undefined,
      rejected: nullableString(body.rejected),
      by: body.by === "agent" || body.by === "owner" ? body.by : undefined,
      commits: stringList(body.commits),
      agent: typeof body.agent === "string" && /^[a-z0-9-]{1,40}$/u.test(body.agent) ? body.agent : undefined,
    }), actorOf(body));
    return c.json({ decision }, 201);
  });

  api.delete("/boards/:board/cards/:card/decisions/:decision", (c) => {
    store.withdrawDecision(c.req.param("board"), c.req.param("card"), c.req.param("decision"));
    return c.body(null, 204);
  });

  // ---------- media ----------

  /** The raw file in the body; its name in x-file-name. */
  api.post("/boards/:board/media", async (c) => {
    const boardId = c.req.param("board");
    store.board(boardId);
    const media = await saveMedia(mediaRoot, boardId, {
      name: decodeURIComponent(c.req.header("x-file-name") ?? ""),
      type: (c.req.header("content-type") ?? "").split(";")[0]!.trim(),
      bytes: new Uint8Array(await c.req.arrayBuffer()),
    });
    return c.json({ media }, 201);
  });

  api.get("/boards/:board/media/:id", async (c) => {
    const { media, bytes } = await mediaFile(mediaRoot, c.req.param("board"), c.req.param("id"), c.req.query("thumb") !== undefined);
    return c.body(new Uint8Array(bytes), 200, { "content-type": media.type, "cache-control": "private, max-age=31536000, immutable" });
  });

  /** Media the agent named by id (with an optional caption), as stored references. */
  async function attached(boardId: string, value: unknown): Promise<Media[] | undefined> {
    if (!Array.isArray(value)) return undefined;
    return Promise.all(value.map(async (entry) => {
      const ref = typeof entry === "string" ? { id: entry } : entry as { id?: unknown; caption?: unknown };
      if (typeof ref.id !== "string") throw new InvalidError("Name attached files by their id, from the upload.");
      const media = await readMedia(mediaRoot, boardId, ref.id);
      return typeof ref.caption === "string" && ref.caption.trim() ? { ...media, caption: ref.caption.trim() } : media;
    }));
  }

  api.post("/boards/:board/cards/:card/review/ask", async (c) => {
    const boardId = c.req.param("board");
    const body = await c.req.json<Body>();
    const questions = Array.isArray(body.questions)
      ? await Promise.all((body.questions as Body[]).map(async (entry) => ({ ...(entry as { prompt: string; kind: "choice" | "yes-no" | "text"; options?: string[] }), media: await attached(boardId, entry.media) })))
      : undefined;
    const checks = Array.isArray(body.checks)
      ? await Promise.all((body.checks as unknown[]).map(async (entry) => (typeof entry === "string" ? entry : { text: String((entry as Body).text ?? ""), media: await attached(boardId, (entry as Body).media) })))
      : undefined;
    const card = store.askOwner(boardId, c.req.param("card"), defined({
      note: nullableString(body.note),
      media: await attached(boardId, body.media),
      questions: questions?.map((question) => defined(question)),
      checks: checks?.map((check) => (typeof check === "string" ? check : defined(check))),
    }), "agent");
    return c.json({ card });
  });

  api.post("/boards/:board/cards/:card/review/respond", async (c) => {
    const body = await c.req.json<Body>();
    if (!(OWNER_VERDICTS as readonly unknown[]).includes(body.verdict)) throw new InvalidError(`verdict must be one of: ${OWNER_VERDICTS.join(", ")}.`);
    const boardId = c.req.param("board");
    const cardId = c.req.param("card");
    // Sent back into a conversation: checked before anything is recorded, so a refusal changes nothing.
    const to = body.verdict === "send-back" && body.to && typeof body.to === "object" ? body.to as Body : null;
    if (to) {
      if (!hub.online(boardId)) throw new InvalidError("The computer that runs agents for this board is offline: send it back without a conversation, or try again once it is on.");
      if (typeof to.run === "string" && runs.run(to.run).cardId !== cardId) throw new InvalidError("That conversation is about another card.");
      if (typeof to.run !== "string" && !isSessionAgent(to.agent)) throw new InvalidError("Say where the agent fixes it: a conversation, or claude-code or codex.");
    }
    const card = store.respondToReview(boardId, cardId, defined({
      verdict: body.verdict as OwnerVerdict,
      answers: body.answers && typeof body.answers === "object" ? body.answers as Record<string, string | null> : undefined,
      checks: body.checks && typeof body.checks === "object" ? body.checks as Record<string, boolean | string> : undefined,
      comment: nullableString(body.comment),
      media: await attached(boardId, body.media),
      moveTo: isStatus(body.moveTo) ? body.moveTo : undefined,
    }));
    if (!to) return c.json({ card });
    // The agent gets what the owner found, with the pictures, and fixes it where it was told.
    const turn = card.review!.thread.at(-1)!;
    const text = `I checked “${card.title}” and sent it back (boardchief:${boardId}/${cardId}):\n\n${turn.text ?? ""}\n\nRead the card's review with boardchief_get_card and fix what it says, then hand it over again.`;
    const sent = { message: { mentions: [], pictures: turn.media ?? [], files: [] }, attachments: (turn.media ?? []).map((media): Attachment => ({ kind: "picture", media })) };
    if (typeof to.run === "string") {
      const run = runs.run(to.run);
      sayInRun(run, text, sent);
      return c.json({ card, run: runs.run(run.id) });
    }
    const run = await startRun(boardId, cardId, to.agent as SessionAgent, text, sent, typeof to.sessionId === "string" ? to.sessionId : undefined);
    return c.json({ card, run });
  });

  api.get("/boards/:board/events", (c) => c.json({ events: store.events(c.req.param("board"), Math.min(500, Math.max(1, Number(c.req.query("limit")) || 100))) }));

  // ---------- conversations ----------

  api.post("/sessions/offsets", async (c) => {
    const body = await c.req.json<Body>();
    const sessions = Array.isArray(body.sessions) ? body.sessions.filter((entry): entry is { agent: "claude-code" | "codex"; sessionId: string } => isSessionAgent((entry as Body)?.agent) && typeof (entry as Body)?.sessionId === "string") : [];
    return c.json({ offsets: await sessionOffsets(sessionsRoot, sessions) });
  });

  api.post("/sessions/append", async (c) => {
    const body = await c.req.json<Body>();
    if (!isSessionAgent(body.agent) || typeof body.sessionId !== "string") throw new InvalidError("Say which conversation: agent and sessionId.");
    if (typeof body.offset !== "number" || typeof body.nextOffset !== "number" || !Array.isArray(body.lines)) throw new InvalidError("An upload needs offset, nextOffset and lines.");
    const result = await appendSessionBatch(sessionsRoot, {
      agent: body.agent,
      sessionId: body.sessionId,
      offset: body.offset,
      nextOffset: body.nextOffset,
      lines: stringList(body.lines) ?? [],
      cwd: nullableString(body.cwd),
    });
    hub.sessionChanged(body.agent, body.sessionId);
    return c.json(result);
  });

  api.get("/sessions/:agent/:session", async (c) => {
    const agent = c.req.param("agent");
    if (!isSessionAgent(agent)) throw new NotFoundError(`No agent ${agent}.`);
    const number = (name: string) => (c.req.query(name) === undefined ? undefined : Number(c.req.query(name)));
    const window = await readSessionWindow(sessionsRoot, agent, c.req.param("session"), { from: number("from"), to: number("to"), around: number("around"), last: number("last"), before: c.req.query("before") });
    if (!window.meta) throw new NotFoundError("That conversation has not been uploaded.");
    return c.json(window);
  });

  /** A decision with the talk that led to it, as text for an agent. */
  api.get("/decisions/:decision/conversation", async (c) => {
    const found = store.findDecision(c.req.param("decision"));
    const link = (await readDecisionLinks(sessionsRoot))[found.decision.id];
    if (!link) return c.json({ ...found, link: null, meta: null, excerpt: null });
    const messages = await readSessionMessages(sessionsRoot, link.agent, link.sessionId);
    const number = (name: string) => (c.req.query(name) === undefined ? undefined : Number(c.req.query(name)));
    const excerpt = excerptText(messages, link.message, { before: number("before"), after: number("after"), thinking: c.req.query("thinking") === "true" });
    return c.json({ ...found, link, meta: await readSessionMeta(sessionsRoot, link.agent, link.sessionId), excerpt });
  });

  // ---------- conversations started from the board ----------

  /**
   * A card's conversations: those started from the board, and the agents' own sessions (in a
   * terminal) that worked with the card, each with how many other cards it worked with.
   */
  api.get("/boards/:board/cards/:card/runs", async (c) => {
    const boardId = c.req.param("board");
    const cardId = c.req.param("card");
    store.card(boardId, cardId);
    const started = runs.forCard(boardId, cardId);
    const fromBoard = new Set(started.map((run) => run.sessionId));
    const links = await readCardLinks(sessionsRoot);
    const sessions = [];
    for (const link of links[cardId] ?? []) {
      if ((link.board && link.board !== boardId) || fromBoard.has(link.sessionId)) continue;
      const meta = await readSessionMeta(sessionsRoot, link.agent, link.sessionId);
      if (!meta) continue;
      const others = Object.entries(links).filter(([id, entries]) => id !== cardId && entries.some((entry) => entry.sessionId === link.sessionId)).length;
      sessions.push({ ...link, title: meta.title, updatedAt: meta.updatedAt, otherCards: others });
    }
    sessions.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    return c.json({ runs: started, sessions, computer: hub.online(boardId)?.name ?? null });
  });

  /**
   * What the owner sends with a message, checked: project files named with @, pictures already on the
   * board, and files (at most 8 MB together) that go to the computer only.
   */
  async function outgoing(boardId: string, body: Body): Promise<{ message: Omit<OutgoingMessage, "text">; attachments: Attachment[] }> {
    const mentions = (stringList(body.mentions) ?? []).filter((path) => !path.startsWith("/") && !path.split("/").includes(".."));
    const pictures = await Promise.all((Array.isArray(body.pictures) ? body.pictures : []).map((id) => readMedia(mediaRoot, boardId, String(id))));
    const files: SentFile[] = [];
    let bytes = 0;
    for (const raw of Array.isArray(body.files) ? body.files as Body[] : []) {
      if (typeof raw.name !== "string" || typeof raw.data !== "string") throw new InvalidError("A file needs a name and its bytes.");
      bytes += Math.floor((raw.data.length * 3) / 4);
      files.push({ name: basename(raw.name), type: typeof raw.type === "string" && raw.type ? raw.type : "application/octet-stream", data: raw.data });
    }
    if (bytes > MEDIA_LIMIT) throw new InvalidError(`The files come to ${(bytes / 1024 / 1024).toFixed(1)} MB; send at most ${MEDIA_LIMIT / 1024 / 1024} MB with one message.`);
    const attachments: Attachment[] = [
      ...pictures.map((media): Attachment => ({ kind: "picture", media })),
      ...files.map((file): Attachment => ({ kind: "file", name: file.name, type: file.type, size: Math.floor((file.data.length * 3) / 4) })),
    ];
    return { message: { mentions, pictures, files }, attachments };
  }

  /** What the message field offers for an agent on this board's computer: its slash commands, the project's files. */
  api.get("/boards/:board/composer", (c) => {
    const agent = c.req.query("agent");
    if (!isSessionAgent(agent)) throw new InvalidError("Say which agent: claude-code or codex.");
    return c.json({ commands: hub.commands(agent) });
  });

  api.get("/boards/:board/files", (c) => c.json({ paths: hub.files(c.req.param("board"), c.req.query("q") ?? "") }));

  /**
   * Starts a conversation on a card: a new one, or one that takes over a session begun in a terminal
   * (`sessionId`). The agent starts from the card: the owner's message, and where the work is written down.
   */
  async function startRun(boardId: string, cardId: string, agent: SessionAgent, text: string, sent: { message: Omit<OutgoingMessage, "text">; attachments: Attachment[] }, sessionId?: string) {
    const computer = hub.online(boardId);
    if (!computer) throw new InvalidError("The computer that runs agents for this board is offline.");
    let from: { sessionId: string; title: string | null } | undefined;
    if (sessionId !== undefined) {
      const meta = await readSessionMeta(sessionsRoot, agent, sessionId);
      if (!meta) throw new InvalidError("That session has not been uploaded.");
      from = { sessionId: meta.sessionId, title: meta.title };
    }
    const run = runs.start(boardId, cardId, agent, text, sent.attachments, from);
    const card = store.card(boardId, cardId);
    const said = runs.items(run.id)[0]!.text!;
    const prompt = from ? `${said}\n\n(Sent from the board, on the card “${card.title}” · boardchief:${boardId}/${cardId}.)` : `${said}\n\n(This conversation is about the card “${card.title}” · boardchief:${boardId}/${cardId}. Read it with boardchief_get_card first, and keep it true as you work.)`;
    hub.send(boardId, { type: "prompt", run: run.id, agent: run.agent, sessionId: from?.sessionId ?? null, cwd: computer.dir, text: prompt, ...sent.message, board: boardId, card: cardId });
    hub.changed();
    return run;
  }

  /** The owner's next message in a conversation; the agent takes it when its turn ends. */
  function sayInRun(run: Run, text: string, sent: { message: Omit<OutgoingMessage, "text">; attachments: Attachment[] }) {
    const computer = hub.online(run.boardId);
    if (!computer) throw new InvalidError("The computer that runs agents for this board is offline.");
    const item = runs.say(run.id, text, sent.attachments);
    hub.send(run.boardId, { type: "prompt", run: run.id, agent: run.agent, sessionId: run.sessionId, cwd: run.cwd ?? computer.dir, text: item.text!, ...sent.message, board: run.boardId, card: run.cardId });
    hub.runChanged(run.id, [item]);
    hub.changed();
    return item;
  }

  api.post("/boards/:board/cards/:card/runs", async (c) => {
    const boardId = c.req.param("board");
    const body = await c.req.json<Body>();
    if (!isSessionAgent(body.agent)) throw new InvalidError("Say which agent: claude-code or codex.");
    const run = await startRun(boardId, c.req.param("card"), body.agent, String(body.text ?? ""), await outgoing(boardId, body), body.sessionId === undefined ? undefined : String(body.sessionId));
    return c.json({ run }, 201);
  });

  api.get("/runs/:run", (c) => {
    const run = runs.run(c.req.param("run"));
    return c.json({ run, items: runs.items(run.id, Number(c.req.query("since")) || 0) });
  });

  api.post("/runs/:run/messages", async (c) => {
    const run = runs.run(c.req.param("run"));
    const body = await c.req.json<Body>();
    const item = sayInRun(run, String(body.text ?? ""), await outgoing(run.boardId, body));
    return c.json({ item }, 201);
  });

  api.post("/runs/:run/cancel", (c) => {
    const run = runs.run(c.req.param("run"));
    hub.send(run.boardId, { type: "cancel", run: run.id });
    return c.body(null, 204);
  });

  api.post("/runs/:run/permissions/:request", async (c) => {
    const run = runs.run(c.req.param("run"));
    const body = await c.req.json<Body>();
    if (typeof body.optionId !== "string") throw new InvalidError("Pick one of the request's options: optionId.");
    if (!hub.online(run.boardId)) throw new InvalidError("The computer that runs agents for this board is offline.");
    const item = runs.answer(run.id, c.req.param("request"), body.optionId);
    hub.send(run.boardId, { type: "permission", run: run.id, requestId: c.req.param("request"), optionId: body.optionId });
    hub.runChanged(run.id, [item]);
    hub.changed();
    return c.json({ item });
  });

  api.post("/runs/:run/config", async (c) => {
    const run = runs.run(c.req.param("run"));
    const body = await c.req.json<Body>();
    if (typeof body.configId !== "string" || typeof body.value !== "string") throw new InvalidError("Say which setting and its value: configId, value.");
    const option = run.config.find((entry) => entry.id === body.configId);
    if (!option?.options.some((choice) => choice.value === body.value)) throw new InvalidError("Pick one of the setting's values.");
    hub.send(run.boardId, { type: "config", run: run.id, configId: body.configId, value: body.value });
    runs.setConfig(run.id, body.configId, body.value);
    hub.runChanged(run.id, []);
    return c.json({ run: runs.run(run.id) });
  });

  app.route("/api", api);
  return app;
}
