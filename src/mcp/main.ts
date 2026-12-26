// BoardChief on the agent's computer: an MCP server on stdio with the boardchief_* tools (tools.ts),
// which works with a board through its HTTP API, as "agent". Claude Code and Codex start it; it finds
// the board from the project the agent works in (.boardchief/project.json) and reaches the server as
// src/agent/connection.ts says. While it runs it also uploads the project's conversations, so recorded
// decisions link to where they were made.
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { BASE, boardOf, call, download, findProject, projectDirs, upload } from "../agent/connection.ts";
import { instructions } from "../agent/instructions.ts";
import { syncInBackground } from "../agent/sync.ts";
import { registerTools } from "./tools.ts";

// BoardChief is opt-in per project. In a folder without a board the server shows no tools and no
// instructions, so the agent does not know it is there; /boardchief connects the folder
// (src/agent/connect.ts), and the tools appear then, without a restart.
let project = findProject(process.cwd());
const server = new McpServer({ name: "boardchief", version: "0.4.0" }, project ? { instructions: instructions() } : {});

/** Which agent this is, from the name its MCP client gave: claude-code, codex, or that name. */
function clientAgent(): string | undefined {
  const name = server.server.getClientVersion()?.name.toLowerCase();
  if (!name) return undefined;
  if (name.includes("claude")) return "claude-code";
  if (name.includes("codex")) return "codex";
  return name.replace(/[^a-z0-9-]+/gu, "-").slice(0, 40) || undefined;
}

const where = {
  board: z.string().optional().describe("Board id. Leave it out for the board of the project in cwd."),
  cwd: z.string().optional().describe("Absolute path of the project, when it is not the folder the agent runs in."),
};

const tools = registerTools(server, {
  base: BASE,
  call,
  where,
  pickBoard: (input) => input.board ?? boardOf(resolve(input.cwd ?? process.cwd())),
  agent: clientAgent,
  show: async (board, media) => ({ line: await download(board, media) }),
  attach: upload,
  decided: syncSoon,
});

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
  for (const tool of tools) tool.disable();
  // Wait for /boardchief to connect this folder, then show the tools.
  const manifests = projectDirs(process.cwd()).map((dir) => join(dir, ".boardchief", "project.json"));
  const watch = setInterval(() => {
    if (!manifests.some((file) => existsSync(file))) return;
    project = findProject(process.cwd());
    if (!project) return;
    clearInterval(watch);
    for (const tool of tools) tool.enable();
    startSync(project.dir);
  }, 2_000);
  watch.unref();
}

await server.connect(new StdioServerTransport());
