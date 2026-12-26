// Connects this computer's agents to BoardChief, from this checkout:
//   Claude Code  the MCP server, the hooks (src/agent/hook.ts) and the /boardchief skill
//   Codex        the MCP server (which also uploads the conversations) and the boardchief skill
// All of them stay silent in a folder without a board: /boardchief switches a project on.
// Run it again after moving the checkout; it replaces its own entries and leaves the rest alone.
//
//   node src/agent/install.ts
// The board's address and Access token go in ~/.config/boardchief/agent.env (see connection.ts).
import { execFileSync } from "node:child_process";
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { BASE, SETTINGS } from "./connection.ts";

const repo = resolve(import.meta.dirname, "../..");
const mcp = join(repo, "src/mcp/main.ts");
const hook = join(repo, "src/agent/hook.ts");
const done: string[] = [];

function link(target: string, path: string) {
  mkdirSync(dirname(path), { recursive: true });
  if (existsSync(path) || isLink(path)) {
    if (!isLink(path)) throw new Error(`${path} exists and is not a link this installer made: move it away first.`);
    rmSync(path);
  }
  symlinkSync(target, path);
  done.push(`${path} → ${target}`);
}

/** Removes a link an earlier version of this installer made. */
function unlink(path: string) {
  if (isLink(path)) rmSync(path);
}

function isLink(path: string) {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Whether a command is on this computer: an agent that is not installed is left out, and said so. */
function has(command: string) {
  try {
    execFileSync(command, ["--version"], { stdio: "ignore" });
    return true;
  } catch {
    return false;
  }
}
const claude = has("claude");
const codex = has("codex");
if (!claude && !codex) throw new Error("Neither Claude Code (claude) nor Codex (codex) is on this computer's PATH: install one, then run this again.");

// ---------- Claude Code ----------

if (claude) {
const claudeHome = process.env.CLAUDE_CONFIG_DIR ?? join(homedir(), ".claude");
const settingsPath = join(claudeHome, "settings.json");
mkdirSync(claudeHome, { recursive: true });
const settings = existsSync(settingsPath) ? JSON.parse(readFileSync(settingsPath, "utf8")) as { hooks?: Record<string, Array<{ matcher?: string; hooks: Array<{ type: string; command: string; timeout?: number; async?: boolean }> }>>; deniedMcpServers?: Array<Record<string, unknown>> } : {};
settings.hooks ??= {};
const command = `node ${JSON.stringify(hook)}`;
// UserPromptSubmit and PostToolUse upload as the session goes, so the board shows it live. The hooks
// that only upload run in the background; SessionStart and UserPromptSubmit are waited for, since
// what they print joins the session, and SessionEnd because the session is closing.
const background = new Set(["PostToolUse", "Stop"]);
for (const name of ["SessionStart", "UserPromptSubmit", "PostToolUse", "Stop", "SessionEnd"]) {
  const kept = (settings.hooks[name] ?? []).filter((group) => !group.hooks.some((entry) => entry.command.includes("src/agent/hook.ts")));
  settings.hooks[name] = [...kept, { hooks: [{ type: "command", command, ...(background.has(name) ? { async: true } : { timeout: 10 }) }] }];
}
// The board's claude.ai connector (src/server/mcp.ts) is for Claude in the cloud. Here the local server
// does the same and more (files, conversations), so the connector is left out: no tool twice.
if (BASE.startsWith("https://")) {
  const serverUrl = `${BASE}/*`;
  settings.deniedMcpServers = [...(settings.deniedMcpServers ?? []).filter((entry) => entry.serverUrl !== serverUrl), { serverUrl }];
}
writeFileSync(settingsPath, `${JSON.stringify(settings, null, 2)}\n`);
done.push(`${settingsPath}: hooks SessionStart, UserPromptSubmit, PostToolUse, Stop, SessionEnd`);

try {
  execFileSync("claude", ["mcp", "remove", "-s", "user", "boardchief"], { stdio: "ignore" });
} catch {
  // It was not there.
}
execFileSync("claude", ["mcp", "add", "-s", "user", "boardchief", "--", "node", mcp], { stdio: "ignore" });
done.push("Claude Code: MCP server boardchief (user scope)");
unlink(join(claudeHome, "skills/bc"));
link(join(repo, "skills/boardchief"), join(claudeHome, "skills/boardchief"));
} else done.push("Claude Code: not on this computer, skipped");

// ---------- Codex ----------

if (codex) {
const codexHome = process.env.CODEX_HOME ?? join(homedir(), ".codex");
const codexConfig = join(codexHome, "config.toml");
const toml = existsSync(codexConfig) ? readFileSync(codexConfig, "utf8") : "";
const block = `[mcp_servers.boardchief]\ncommand = "node"\nargs = [${JSON.stringify(mcp)}]\n`;
const without = toml.replace(/\[mcp_servers\.boardchief\]\n(?:(?!\[)[^\n]*\n?)*/u, "");
mkdirSync(codexHome, { recursive: true });
writeFileSync(codexConfig, `${without.trimEnd()}${without.trim() ? "\n\n" : ""}${block}`);
done.push(`${codexConfig}: MCP server boardchief`);
unlink(join(codexHome, "skills/bc"));
link(join(repo, "skills/boardchief"), join(codexHome, "skills/boardchief"));
} else done.push("Codex: not on this computer, skipped");

console.log(done.map((line) => `- ${line}`).join("\n"));
console.log(`
The agents reach the board at ${BASE}${existsSync(SETTINGS) ? ` (from ${SETTINGS})` : `. For another one, put BOARDCHIEF_URL (and the Access token, if it sits behind Cloudflare Access) in ${SETTINGS}`}.
Next:
  1. Restart Claude Code and Codex to load them.
  2. In a project folder, run /boardchief: it connects the project to a board (a new one, or the one named like the folder).`);
