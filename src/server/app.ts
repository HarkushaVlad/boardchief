// The HTTP API the board page and agents use. Open pages hear about changes over /api/socket
// (socket.ts).
import { Hono } from "hono";
import { isStatus, type Actor } from "../core/model.ts";
import { OWNER_VERDICTS, type OwnerVerdict } from "../core/review.ts";
import { mediaFile, readMedia, saveMedia } from "../core/media.ts";
import type { Media } from "../core/model.ts";
import { appendSessionBatch, excerptText, isSessionAgent, readCardLinks, readDecisionLinks, readSessionMessages, readSessionMeta, readSessionWindow, sessionOffsets, type CardSessionLink, type DecisionLink, type SessionAgent } from "../core/sessions.ts";
import { InvalidError, NotFoundError, Store } from "../core/store.ts";
import { AccessDenied } from "./access.ts";
import { mcpEndpoint } from "./mcp.ts";
import { sameOrigin, type Hub } from "./socket.ts";

type Body = Record<string, unknown>;

const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/u;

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
  /** Only this machine may ask: the server has no login, so no web page may reach it by another name. */
  local?: boolean;
  /** Checks Cloudflare Access's token on every request, where Access is the login in front. */
  verifyAccess?: (token: string | undefined) => Promise<unknown>;
  /** Where the agents' conversations are archived. */
  sessionsRoot: string;
  /** Where pictures and videos attached to reviews are kept. */
  mediaRoot: string;
  /** The live connections to open pages. */
  hub: Hub;
}

export function createApp(store: Store, options: AppOptions) {
  const app = new Hono();

  // For the container's health check; says nothing about the board.
  app.get("/healthz", (c) => c.text("ok"));

  const { local, verifyAccess, sessionsRoot, mediaRoot, hub } = options;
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

  // The board has no login of its own, so a page from elsewhere must not use the owner's browser to
  // change it: requests say where they come from, and a local board answers to local names only.
  app.use("*", async (c, next) => {
    const host = new URL(c.req.url).host;
    if (local && !LOCAL_HOST.test(host)) return c.json({ error: "This board answers on this computer only." }, 403);
    if (c.req.path.startsWith("/api/") && !sameOrigin(c.req.header("origin"), host)) return c.json({ error: "Another site may not use the board." }, 403);
    await next();
  });

  // The old address of a renamed board or of a card with a former id, page or API, leads to the new one. Not a permanent redirect:
  // browsers keep those, and a board can get its old id back.
  app.use("*", async (c, next) => {
    const { pathname, search } = new URL(c.req.url);
    const [, start, board, middle, card, rest] = /^(\/b\/|\/api\/boards\/)([^/]+)(?:(\/c\/|\/cards\/)([^/]+))?(.*)$/u.exec(pathname) ?? [];
    if (start && board) {
      const boardNow = store.currentBoardId(decodeURIComponent(board));
      const cardNow = card && store.currentCardId(boardNow, decodeURIComponent(card));
      if (boardNow !== decodeURIComponent(board) || (card && cardNow !== decodeURIComponent(card))) {
        return c.redirect(`${start}${encodeURIComponent(boardNow)}${card ? `${middle}${encodeURIComponent(cardNow!)}` : ""}${rest}${search}`, 307);
      }
    }
    await next();
  });

  app.onError((error, c) => {
    if (error instanceof NotFoundError) return c.json({ error: error.message }, 404);
    if (error instanceof InvalidError) return c.json({ error: error.message }, 422);
    console.error(error);
    return c.json({ error: "Something went wrong on the board's server." }, 500);
  });

  const api = new Hono();

  api.get("/boards", (c) => {
    const waiting = store.waitingOnOwner();
    return c.json({ boards: store.listBoards().map((board) => ({ ...board, waiting: waiting[board.id] ?? 0 })) });
  });

  api.post("/boards", async (c) => {
    const body = await c.req.json<Body>();
    return c.json({ board: store.createBoard(defined({ id: typeof body.id === "string" ? body.id : undefined, title: String(body.title ?? "") })) }, 201);
  });

  api.get("/boards/:board", async (c) => {
    const boardId = c.req.param("board");
    const session = c.req.query("session")?.trim();
    const cards = store.cards(boardId);
    let sessionCards: string[] | undefined;
    if (session) {
      const links = await readCardLinks(sessionsRoot);
      const ids = new Set<string>();
      for (const [cardId, entries] of Object.entries(links)) {
        if (entries.some((entry) => entry.sessionId === session)) ids.add(store.currentCardId(boardId, cardId));
      }
      sessionCards = cards.filter((card) => ids.has(card.id)).map((card) => card.id);
    }
    return c.json({ board: store.board(boardId), cards, decisions: store.decisions(boardId), unsorted: store.unsorted(boardId).length, ...(sessionCards ? { sessionCards } : {}) });
  });

  api.get("/boards/:board/cards/:card", async (c) => {
    const boardId = c.req.param("board");
    const card = store.card(boardId, c.req.param("card"));
    const [links, cardLinks] = await Promise.all([readDecisionLinks(sessionsRoot), readCardLinks(sessionsRoot)]);
    // Where each decision was made, for the decisions whose conversation has arrived.
    const conversations: Record<string, DecisionLink> = {};
    for (const decision of card.decisions) if (links[decision.id]) conversations[decision.id] = links[decision.id]!;
    // Merge commits stored on the card, recorded on its decisions, and captured from BoardChief-Card trailers.
    const commits = new Set<string>(card.commits);
    for (const decision of card.decisions) {
      for (const hash of decision.commits) commits.add(hash);
      for (const hash of conversations[decision.id]?.commits ?? []) commits.add(hash);
    }
    for (const [id, entries] of Object.entries(cardLinks)) {
      if (store.currentCardId(boardId, id) !== card.id) continue;
      for (const entry of entries) for (const hash of entry.commits ?? []) commits.add(hash);
    }
    return c.json({ card: { ...card, commits: [...commits] }, conversations });
  });

  api.post("/boards/:board/cards", async (c) => {
    const boardId = c.req.param("board");
    const body = await c.req.json<Body>();
    const status = isStatus(body.status) ? body.status : undefined;
    const card = store.createCard(boardId, defined({
      title: String(body.title ?? ""),
      status,
      position: body.position === "bottom" ? "bottom" as const : body.position === "top" ? "top" as const : undefined,
      goal: nullableString(body.goal),
      doneWhen: stringList(body.doneWhen),
      statusNote: nullableString(body.statusNote),
      nextStep: nullableString(body.nextStep),
      details: typeof body.details === "string" ? body.details : undefined,
      media: await attached(boardId, body.media),
      tags: stringList(body.tags),
      type: nullableString(body.type),
      color: nullableString(body.color),
      branch: nullableString(body.branch),
      commits: stringList(body.commits),
    }), actorOf(body));
    return c.json({ card }, 201);
  });

  api.patch("/boards/:board/cards/:card", async (c) => {
    const boardId = c.req.param("board");
    const body = await c.req.json<Body>();
    const card = store.updateCard(boardId, c.req.param("card"), defined({
      title: typeof body.title === "string" ? body.title : undefined,
      goal: nullableString(body.goal),
      doneWhen: stringList(body.doneWhen),
      statusNote: nullableString(body.statusNote),
      nextStep: nullableString(body.nextStep),
      details: typeof body.details === "string" ? body.details : undefined,
      media: await attached(boardId, body.media),
      tags: stringList(body.tags),
      type: nullableString(body.type),
      color: nullableString(body.color),
      blockedBy: nullableString(body.blockedBy),
      branch: nullableString(body.branch),
      commits: stringList(body.commits),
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
      branch: nullableString(body.branch),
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
    // Documents download under their own name; nothing uploaded is sniffed into something else.
    const shown = media.type.startsWith("image/") || media.type.startsWith("video/") || media.type === "application/pdf";
    return c.body(new Uint8Array(bytes), 200, {
      "content-type": media.type,
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "content-disposition": `${shown ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(media.name)}`,
    });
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
      commits: stringList(body.commits),
      agent: typeof body.agent === "string" && /^[a-z0-9-]{1,40}$/u.test(body.agent) ? body.agent : undefined,
    }), "agent");
    return c.json({ card });
  });

  api.post("/boards/:board/cards/:card/review/respond", async (c) => {
    const body = await c.req.json<Body>();
    if (!(OWNER_VERDICTS as readonly unknown[]).includes(body.verdict)) throw new InvalidError(`verdict must be one of: ${OWNER_VERDICTS.join(", ")}.`);
    const boardId = c.req.param("board");
    const cardId = c.req.param("card");
    const card = store.respondToReview(boardId, cardId, defined({
      verdict: body.verdict as OwnerVerdict,
      answers: body.answers && typeof body.answers === "object" ? body.answers as Record<string, string | null> : undefined,
      checks: body.checks && typeof body.checks === "object" ? body.checks as Record<string, boolean | string> : undefined,
      comment: nullableString(body.comment),
      media: await attached(boardId, body.media),
      moveTo: isStatus(body.moveTo) ? body.moveTo : undefined,
      inChat: body.inChat === true ? true : undefined,
    }));
    return c.json({ card });
  });

  // ---------- unsorted ----------

  api.get("/boards/:board/unsorted", (c) => c.json({ notes: store.unsorted(c.req.param("board"), { sorted: c.req.query("sorted") !== undefined }) }));

  api.post("/boards/:board/unsorted", async (c) => {
    const boardId = c.req.param("board");
    const body = await c.req.json<Body>();
    return c.json({ note: store.addUnsorted(boardId, { text: body.text, media: await attached(boardId, body.media) }) }, 201);
  });

  /** An agent sorted notes into cards: { notes: [ids], cards: [ids] }. */
  api.post("/boards/:board/unsorted/sorted", async (c) => {
    const body = await c.req.json<Body>();
    return c.json({ notes: store.markSorted(c.req.param("board"), stringList(body.notes) ?? [], stringList(body.cards) ?? []) });
  });

  api.patch("/boards/:board/unsorted/:note", async (c) => {
    const boardId = c.req.param("board");
    const body = await c.req.json<Body>();
    return c.json({ note: store.editUnsorted(boardId, c.req.param("note"), { text: body.text, media: await attached(boardId, body.media) }) });
  });

  api.delete("/boards/:board/unsorted/:note", (c) => {
    store.removeUnsorted(c.req.param("board"), c.req.param("note"));
    return c.body(null, 204);
  });

  api.get("/boards/:board/events", (c) => c.json({ events: store.events(c.req.param("board"), Math.min(500, Math.max(1, Number(c.req.query("limit")) || 100))) }));

  // ---------- conversations ----------

  const OLD_PLUGIN = "The BoardChief plugin on this computer is out of date: update it, and conversations are uploaded again.";

  api.post("/sessions/offsets", async (c) => {
    const body = await c.req.json<Body>();
    if (typeof body.capture !== "number") throw new InvalidError(OLD_PLUGIN);
    const sessions = Array.isArray(body.sessions) ? body.sessions.filter((entry): entry is { agent: SessionAgent; sessionId: string; size: number } => isSessionAgent((entry as Body)?.agent) && typeof (entry as Body)?.sessionId === "string" && typeof (entry as Body)?.size === "number") : [];
    return c.json({ offsets: await sessionOffsets(sessionsRoot, sessions, body.capture) });
  });

  api.post("/sessions/append", async (c) => {
    const body = await c.req.json<Body>();
    if (!isSessionAgent(body.agent) || typeof body.sessionId !== "string") throw new InvalidError("Say which conversation: agent and sessionId.");
    if (typeof body.offset !== "number" || typeof body.nextOffset !== "number" || !Array.isArray(body.lines)) throw new InvalidError("An upload needs offset, nextOffset and lines.");
    if (typeof body.capture !== "number") throw new InvalidError(OLD_PLUGIN);
    const result = await appendSessionBatch(sessionsRoot, {
      capture: body.capture,
      agent: body.agent,
      sessionId: body.sessionId,
      offset: body.offset,
      nextOffset: body.nextOffset,
      lines: stringList(body.lines) ?? [],
      cwd: nullableString(body.cwd),
      name: nullableString(body.name),
    });
    hub.sessionChanged(body.agent, body.sessionId);
    return c.json(result);
  });

  api.get("/sessions/:agent/:session", async (c) => {
    const agent = c.req.param("agent");
    if (!isSessionAgent(agent)) throw new NotFoundError(`No agent ${agent}.`);
    const number = (name: string) => (c.req.query(name) === undefined ? undefined : Number(c.req.query(name)));
    const window = await readSessionWindow(sessionsRoot, agent, c.req.param("session"), { from: number("from"), to: number("to"), around: number("around"), last: number("last") });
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

  /** The agents' sessions that worked with a card, newest first, each with how many other cards it worked with. */
  api.get("/boards/:board/cards/:card/sessions", async (c) => {
    const boardId = c.req.param("board");
    const cardId = c.req.param("card");
    store.card(boardId, cardId);
    // Every session with the cards it worked with. A conversation may name a board or a card by a former id.
    const worked = new Map<string, Map<string, CardSessionLink>>();
    for (const [id, links] of Object.entries(await readCardLinks(sessionsRoot))) {
      for (const link of links) {
        const board = link.board ? store.currentBoardId(link.board) : boardId;
        const card = `${board}/${store.currentCardId(board, id)}`;
        const cards = worked.get(link.sessionId) ?? new Map<string, CardSessionLink>();
        worked.set(link.sessionId, cards);
        // Named by both ids: the later message is the session's last about the card.
        if (link.message >= (cards.get(card)?.message ?? 0)) cards.set(card, link);
      }
    }
    const sessions = [];
    for (const cards of worked.values()) {
      const link = cards.get(`${boardId}/${cardId}`);
      const meta = link && await readSessionMeta(sessionsRoot, link.agent, link.sessionId);
      if (meta) sessions.push({ ...link, title: meta.title, updatedAt: meta.updatedAt, otherCards: cards.size - 1 });
    }
    sessions.sort((a, b) => (b.updatedAt ?? "").localeCompare(a.updatedAt ?? ""));
    return c.json({ sessions });
  });

  app.route("/api", api);

  // Agents use the address people open: MCP requests are POSTs to it, or ask it for an event stream.
  const mcp = mcpEndpoint((path, init) => app.request(path, init));
  app.on(["POST", "DELETE"], "/", mcp);
  app.get("/", (c, next) => (c.req.header("accept")?.includes("text/event-stream") ? mcp(c) : next()));
  return app;
}
