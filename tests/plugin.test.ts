// The plugin on the agent's computer, against a real board that wants a login's header: the hook tells
// a session about its board, and files travel by id.
import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";
import { promisify } from "node:util";
import { serve, type ServerType } from "@hono/node-server";
import { openDb } from "../src/core/db.ts";
import { Store } from "../src/core/store.ts";
import { AccessDenied } from "../src/server/access.ts";
import { createApp } from "../src/server/app.ts";
import { live } from "./live.ts";

const dir = mkdtempSync(join(tmpdir(), "boardchief-plugin-"));
const plugin = join(import.meta.dirname, "../plugin");
const project = join(dir, "project");
const store = new Store(openDb(join(dir, "board.db")));
let server: ServerType;

before(async () => {
  store.createBoard({ id: "iskra", title: "Iskra" });
  const verifyAccess = async (token: string | undefined) => { if (token !== "good") throw new AccessDenied("Sign in."); };
  const app = createApp(store, { ...live(store), sessionsRoot: join(dir, "sessions"), mediaRoot: join(dir, "media"), verifyAccess });
  const port: number = await new Promise((done) => { server = serve({ fetch: app.fetch, port: 0, hostname: "127.0.0.1" }, (info) => done(info.port)); });
  mkdirSync(join(project, ".boardchief"), { recursive: true });
  writeFileSync(join(project, ".boardchief", "project.json"), JSON.stringify({ board: "iskra" }));
  mkdirSync(join(dir, ".config", "boardchief"), { recursive: true });
  writeFileSync(join(dir, ".config", "boardchief", "agent.env"), `BOARDCHIEF_URL=http://127.0.0.1:${port}\nBOARDCHIEF_HEADER_1=Cf-Access-Jwt-Assertion: good\n`);
});

after(() => { server.close(); });

const env = { PATH: process.env.PATH, HOME: dir, TMPDIR: dir } as NodeJS.ProcessEnv;
const run = async (script: string, ...args: string[]) => (await promisify(execFile)(process.execPath, [join(plugin, script), ...args], { env })).stdout;
const hook = (event: string | object, cwd: string) => new Promise<string>((done, fail) => {
  const child = spawn(process.execPath, [join(plugin, "hook.ts")], { env });
  let out = "";
  child.stdout.on("data", (chunk: Buffer) => { out += chunk.toString(); });
  child.on("error", fail).on("close", () => done(out));
  child.stdin.end(JSON.stringify(typeof event === "string" ? { hook_event_name: event, cwd, session_id: "s1" } : { cwd, ...event }));
});

test("a session hears of its board and what the owner answers; elsewhere the plugin is silent", async () => {
  assert.match(await hook("SessionStart", project), /board `iskra`[\s\S]*files\.ts" attach iskra/u);
  assert.equal(await hook("SessionStart", dir), "");

  const card = store.createCard("iskra", { title: "Wake word" }, "agent");
  store.askOwner("iskra", card.id, { note: "Works." }, "agent");
  store.respondToReview("iskra", card.id, { verdict: "send-back", comment: "Quieter." });
  assert.match(await hook("UserPromptSubmit", project), /The owner answered[\s\S]*Wake word/u);
  assert.equal(await hook("UserPromptSubmit", project), "");
});

test("a file goes to the board and comes back by its id", async () => {
  const path = join(dir, "note.md");
  writeFileSync(path, "Привіт");
  const id = /^(m-[0-9a-f]{12})/u.exec(await run("files.ts", "attach", "iskra", path))![1]!;
  const saved = (await run("files.ts", "get", "iskra", id)).trim().split("  ")[1]!;
  assert.equal(readFileSync(saved, "utf8"), "Привіт");
  await assert.rejects(run("files.ts", "attach", "iskra", join(dir, "missing.png")), /Cannot read/u);
});

test("the login's headers print as JSON for an agent's MCP settings", async () => {
  assert.deepEqual(JSON.parse(await run("headers.ts")), { "Cf-Access-Jwt-Assertion": "good" });
});

test("Antigravity hears the same, as the JSON its hooks answer with", async () => {
  const told = async (event: object, cwd = project) => {
    const answer = JSON.parse(await hook({ conversationId: "a1", rootConversationId: "a1", ...event }, cwd)) as { injectSteps?: { systemMessage: { systemMessage: string } }[] };
    return answer.injectSteps?.[0]?.systemMessage.systemMessage ?? null;
  };
  const prompt = { hookEventName: "PreInvocation", invocationNum: 0 };
  assert.match((await told({ hookEventName: "SessionStart" }))!, /board `iskra`/u);
  assert.equal(await told({ hookEventName: "SessionStart" }, dir), null);
  assert.equal(await told({ hookEventName: "SessionStart", conversationId: "helper" }), null);

  const card = store.createCard("iskra", { title: "Night light" }, "agent");
  store.askOwner("iskra", card.id, { note: "Works." }, "agent");
  store.respondToReview("iskra", card.id, { verdict: "send-back", comment: "Dimmer." });
  assert.equal(await told({ ...prompt, invocationNum: 1 }), null, "not in the middle of a turn");
  assert.match((await told(prompt))!, /Night light/u);
  assert.equal(await told(prompt), null);
  assert.deepEqual(JSON.parse(await hook({ hookEventName: "Stop", conversationId: "a1" }, project)), { decision: "" });
});

test("SessionStart announces active cards linked to the current git branch", async () => {
  const repo = join(dir, "repo");
  mkdirSync(join(repo, ".boardchief"), { recursive: true });
  writeFileSync(join(repo, ".boardchief", "project.json"), JSON.stringify({ board: "iskra" }));
  await promisify(execFile)("git", ["init", "-b", "feat/audio", repo]);

  const first = store.createCard("iskra", { title: "Mic gain", status: "in-progress", branch: "feat/audio" });
  const second = store.createCard("iskra", { title: "Noise gate", status: "review", branch: "feat/audio" });
  store.createCard("iskra", { title: "Old audio", status: "done", branch: "feat/audio" });

  const out = await hook("SessionStart", repo);
  assert.match(out, new RegExp(`Current branch \`feat/audio\` is linked to[\\s\\S]*${first.id}[\\s\\S]*${second.id}`, "u"));
  assert.doesNotMatch(out, /Old audio/u);
});

test("a session linked to a card or branch only hears owner answers for its own cards", async () => {
  const mine = store.createCard("iskra", { title: "My card", status: "in-progress" }, "agent");
  const other = store.createCard("iskra", { title: "Other thread card", status: "in-progress" }, "agent");
  store.askOwner("iskra", mine.id, { note: "Ready." }, "agent");
  store.askOwner("iskra", other.id, { note: "Ready." }, "agent");
  store.respondToReview("iskra", mine.id, { verdict: "send-back", comment: "Fix mine." });
  store.respondToReview("iskra", other.id, { verdict: "send-back", comment: "Fix other." });

  mkdirSync(join(dir, "sessions"), { recursive: true });
  writeFileSync(join(dir, "sessions", "links.json"), JSON.stringify({
    version: 1,
    decisions: {},
    cards: { [mine.id]: [{ agent: "claude-code", sessionId: "s-mine", board: "iskra", message: 1, at: null }] },
  }));

  const news = await hook({ hook_event_name: "UserPromptSubmit", session_id: "s-mine" }, project);
  assert.match(news, /My card/u);
  assert.doesNotMatch(news, /Other thread card/u);
});
