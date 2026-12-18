// The HTTP API the board page and agents use. Every change any process makes to the database
// reaches open pages through /stream, which watches SQLite's data_version.
import { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import { isStatus, type Actor } from "../core/model.ts";
import { OWNER_VERDICTS, type OwnerVerdict } from "../core/review.ts";
import { appendSessionBatch, excerptText, isSessionAgent, readDecisionLinks, readSessionMessages, readSessionMeta, readSessionWindow, sessionOffsets, type DecisionLink } from "../core/sessions.ts";
import { InvalidError, NotFoundError, Store } from "../core/store.ts";
import { AccessDenied } from "./access.ts";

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
}

export function createApp(store: Store, options: AppOptions) {
  const app = new Hono();

  // For the container's health check; says nothing about the board.
  app.get("/healthz", (c) => c.text("ok"));

  const { verifyAccess, sessionsRoot } = options;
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
    return c.json({ board: store.board(boardId), cards: store.cards(boardId), decisions: store.decisions(boardId) });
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
      groupId: nullableString(body.groupId),
      isGroup: body.isGroup === true ? true : undefined,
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
      groupId: nullableString(body.groupId),
    }), actorOf(body));
    return c.json({ card });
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
    }), actorOf(body));
    return c.json({ decision }, 201);
  });

  api.delete("/boards/:board/cards/:card/decisions/:decision", (c) => {
    store.withdrawDecision(c.req.param("board"), c.req.param("card"), c.req.param("decision"));
    return c.body(null, 204);
  });

  api.post("/boards/:board/cards/:card/review/ask", async (c) => {
    const body = await c.req.json<Body>();
    const questions = Array.isArray(body.questions) ? body.questions as Array<{ prompt: string; kind: "choice" | "yes-no" | "text"; options?: string[] }> : undefined;
    const card = store.askOwner(c.req.param("board"), c.req.param("card"), defined({
      note: nullableString(body.note),
      questions,
      checks: stringList(body.checks),
    }), "agent");
    return c.json({ card });
  });

  api.post("/boards/:board/cards/:card/review/respond", async (c) => {
    const body = await c.req.json<Body>();
    if (!(OWNER_VERDICTS as readonly unknown[]).includes(body.verdict)) throw new InvalidError(`verdict must be one of: ${OWNER_VERDICTS.join(", ")}.`);
    const card = store.respondToReview(c.req.param("board"), c.req.param("card"), defined({
      verdict: body.verdict as OwnerVerdict,
      answers: body.answers && typeof body.answers === "object" ? body.answers as Record<string, string> : undefined,
      checks: body.checks && typeof body.checks === "object" ? body.checks as Record<string, true | string> : undefined,
      comment: nullableString(body.comment),
      moveTo: isStatus(body.moveTo) ? body.moveTo : undefined,
    }));
    return c.json({ card });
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
    return c.json(await appendSessionBatch(sessionsRoot, {
      agent: body.agent,
      sessionId: body.sessionId,
      offset: body.offset,
      nextOffset: body.nextOffset,
      lines: stringList(body.lines) ?? [],
      cwd: nullableString(body.cwd),
    }));
  });

  api.get("/sessions/:agent/:session", async (c) => {
    const agent = c.req.param("agent");
    if (!isSessionAgent(agent)) throw new NotFoundError(`No agent ${agent}.`);
    const number = (name: string) => (c.req.query(name) === undefined ? undefined : Number(c.req.query(name)));
    const window = await readSessionWindow(sessionsRoot, agent, c.req.param("session"), { from: number("from"), to: number("to"), around: number("around") });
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

  /** Tells open pages that something changed, so they read the board again. */
  api.get("/stream", (c) => streamSSE(c, async (stream) => {
    let version = dataVersion(store);
    let alive = true;
    stream.onAbort(() => { alive = false; });
    await stream.writeSSE({ event: "ready", data: String(version) });
    while (alive) {
      await stream.sleep(500);
      const next = dataVersion(store);
      if (next !== version) {
        version = next;
        await stream.writeSSE({ event: "changed", data: String(version) });
      }
    }
  }));

  app.route("/api", api);
  return app;
}

/** Changes when any connection, this process's or another's, commits a write. */
function dataVersion(store: Store): string {
  const pragma = (store.db.prepare("PRAGMA data_version").get() as { data_version: number }).data_version;
  const latest = (store.db.prepare("SELECT max(id) AS id FROM events").get() as { id: number | null }).id ?? 0;
  return `${pragma}:${latest}`;
}
