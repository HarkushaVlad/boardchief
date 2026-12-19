// Installs the connector (main.ts) as a systemd user service, so the computer runs the board's
// conversations from login on and starts it again if it stops. Run it again after moving the checkout
// or changing PATH: it replaces its own unit.
//
//   node connector/install.ts
// Then: journalctl --user -u boardchief-connector -f   to watch it.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { BASE, PROJECTS, readProjects, SETTINGS } from "../src/agent/connection.ts";

const UNIT = "boardchief-connector.service";
const main = join(import.meta.dirname, "main.ts");

if (!existsSync(join(import.meta.dirname, "node_modules/.bin/claude-agent-acp"))) {
  execFileSync("npm", ["ci", "--prefix", import.meta.dirname], { stdio: "inherit" });
}

const unit = `[Unit]
Description=BoardChief connector: runs Claude Code and Codex for the board at ${BASE}
After=network-online.target
Wants=network-online.target

[Service]
ExecStart=${process.execPath} ${main}
Restart=always
RestartSec=5
# The agents run the owner's tools (git, npm, their own CLIs) as in the terminal: the same PATH.
Environment=PATH=${process.env.PATH ?? ""}

[Install]
WantedBy=default.target
`;

const dir = join(process.env.XDG_CONFIG_HOME ?? join(homedir(), ".config"), "systemd", "user");
mkdirSync(dir, { recursive: true });
writeFileSync(join(dir, UNIT), unit);
execFileSync("systemctl", ["--user", "daemon-reload"], { stdio: "inherit" });
execFileSync("systemctl", ["--user", "enable", UNIT], { stdio: "inherit" });
execFileSync("systemctl", ["--user", "restart", UNIT], { stdio: "inherit" });

const boards = Object.keys(readProjects());
console.log([
  `Installed ${join(dir, UNIT)} and started it.`,
  `Board: ${BASE} (from ${SETTINGS}).`,
  boards.length ? `Projects it runs agents in: ${boards.join(", ")} (${PROJECTS}).` : `No projects yet: run node src/agent/connect.ts in a project to add it to ${PROJECTS}.`,
  `Watch it: journalctl --user -u ${UNIT} -f`,
].join("\n"));
