// Upload a project's agent conversations (Claude Code, Codex, Antigravity and OpenCode) to the board's server, so a card's
// Decisions can open the place each one was discussed. Runs on the agent's computer, from the plugin's
// hooks (plugin/hook.ts, plugin/server.ts). Only what the board does
// not have yet is sent, slimmed and with secrets masked (capture.ts); one run at a time per project.
//
//   node plugin/sync.ts [--project <dir>] [--detach]
import { spawn } from "node:child_process";
import { closeSync, createReadStream, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import readline from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { CAPTURE, captureLine, type Agent } from "./capture.ts";
import { call, findProject } from "./connection.ts";

interface Known { agent: Agent; sessionId: string | null; cwd: string | null; size: number }
/** `capture`: what the uploader kept when these sizes were noted; when it keeps more, all are looked at again. */
interface Cache { capture: number; files: Record<string, Known> }
interface Found extends Known { path: string; sessionId: string; name?: string | null; opencode?: { dbPath: string; version: string | null } }
/** A transcript that may be the project's; `is`: which session, where the transcript itself does not say. */
interface Candidate { agent: Agent; path: string; is?: { sessionId: string; cwd: string; name: string | null } }

const BATCH_BYTES = 1_500_000;
const LOCK_STALE_MS = 15 * 60_000;
const STATE = join(process.env.XDG_STATE_HOME || join(homedir(), ".local", "state"), "boardchief", "sync");

function readJson<T>(path: string): T | null {
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

function writeJson(path: string, value: unknown) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(`${path}.${process.pid}.tmp`, JSON.stringify(value, null, 2));
  renameSync(`${path}.${process.pid}.tmp`, path);
}

function inProject(cwd: string | null, projectDir: string) {
  return typeof cwd === "string" && (cwd === projectDir || cwd.startsWith(`${projectDir}/`));
}

function readHead(path: string, bytes = 256 * 1024): string[] {
  const fd = openSync(path, "r");
  try {
    const buffer = Buffer.alloc(bytes);
    const read = readSync(fd, buffer, 0, bytes, 0);
    return buffer.subarray(0, read).toString("utf8").split("\n").slice(0, -1);
  } finally {
    closeSync(fd);
  }
}

/** The byte just past the last complete line: a line still being written waits for the next run. */
function completeEnd(path: string, size: number) {
  const fd = openSync(path, "r");
  try {
    const step = 1024 * 1024;
    for (let end = size; end > 0; end -= step) {
      const start = Math.max(0, end - step);
      const buffer = Buffer.alloc(end - start);
      readSync(fd, buffer, 0, buffer.length, start);
      const index = buffer.lastIndexOf(0x0a);
      if (index >= 0) return start + index + 1;
    }
    return 0;
  } finally {
    closeSync(fd);
  }
}

/** Which session a transcript is and where it ran, from its first lines. */
function identify(agent: Agent, path: string): { sessionId: string | null; cwd: string | null } {
  for (const line of readHead(path)) {
    let entry: { type?: string; cwd?: unknown; payload?: { id?: string; cwd?: string } };
    try {
      entry = JSON.parse(line);
    } catch {
      continue;
    }
    if (agent === "codex") return entry.type === "session_meta" ? { sessionId: entry.payload?.id ?? null, cwd: entry.payload?.cwd ?? null } : { sessionId: null, cwd: null };
    if (typeof entry.cwd === "string") return { sessionId: basename(path, ".jsonl"), cwd: entry.cwd };
  }
  return { sessionId: agent === "claude-code" ? basename(path, ".jsonl") : null, cwd: null };
}

function listFiles(dir: string, depth: number, match: (name: string) => boolean): string[] {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return depth > 0 ? listFiles(path, depth - 1, match) : [];
    return entry.isFile() && match(entry.name) ? [path] : [];
  });
}

/**
 * The project's Antigravity CLI conversations. Their transcripts name neither the folder nor the title:
 * both are in the program's own list. A helper agent's conversation is left out: its parent tells of it.
 */
function antigravityTranscripts(home: string, projectDir: string): Candidate[] {
  const root = join(home, ".gemini", "antigravity-cli");
  const list = join(root, "conversation_summaries.db");
  if (!existsSync(list)) return [];
  const db = new DatabaseSync(list, { readOnly: true, timeout: 2_000 });
  try {
    const rows = db.prepare("SELECT conversation_id AS id, title, workspace_uris AS folders FROM conversation_summaries WHERE parent_conversation_id = ''").all() as { id: string; title: string; folders: string }[];
    return rows.flatMap(({ id, title, folders }) => {
      const uris = folders ? JSON.parse(folders) as string[] : [];
      const cwd = uris.filter((uri) => uri.startsWith("file://")).map((uri) => fileURLToPath(uri)).find((dir) => inProject(dir, projectDir));
      return cwd ? [{ agent: "antigravity" as const, path: join(root, "brain", id, ".system_generated", "logs", "transcript_full.jsonl"), is: { sessionId: id, cwd, name: title || null } }] : [];
    });
  } finally {
    db.close();
  }
}

function opencodeDbPath(home: string, env: NodeJS.ProcessEnv): string {
  if (env.OPENCODE_DB) return env.OPENCODE_DB;
  const data = env.OPENCODE_DATA || join(env.XDG_DATA_HOME || join(home, ".local", "share"), "opencode");
  return join(data, "opencode.db");
}

function opencodeMessageSettled(type: string, dataJson: string, busy: boolean): boolean {
  if (!busy && type !== "compaction") return true;
  if (type === "compaction") {
    try {
      return (JSON.parse(dataJson) as { status?: string }).status !== "running";
    } catch {
      return false;
    }
  }
  if (type !== "assistant") return true;
  try {
    const data = JSON.parse(dataJson) as { time?: { completed?: unknown } };
    return data.time?.completed !== undefined && data.time?.completed !== null;
  } catch {
    return false;
  }
}

/**
 * The project's OpenCode v2 conversations from opencode.db. Uses `seq + 1` of the last settled
 * message as a monotonic offset so in-flight assistant steps wait until they finish.
 */
function opencodeSessions(home: string, projectDir: string, cache: Cache, env: NodeJS.ProcessEnv): Found[] {
  const dbPath = opencodeDbPath(home, env);
  if (!existsSync(dbPath)) return [];
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(dbPath, { readOnly: true, timeout: 2_000 });
    const sessions = db.prepare("SELECT id, directory, title, version, time_busy FROM session_v2 WHERE parent_id IS NULL").all() as {
      id: string; directory: string; title: string | null; version: string | null; time_busy: number | null;
    }[];
    const messageStmt = db.prepare("SELECT type, seq, data FROM session_message WHERE session_id = ? ORDER BY seq ASC");
    const found: Found[] = [];
    for (const session of sessions) {
      if (!inProject(session.directory, projectDir)) continue;
      const rows = messageStmt.all(session.id) as { type: string; seq: number; data: string }[];
      const busy = session.time_busy !== null && session.time_busy !== undefined;
      let watermark = 0;
      for (const row of rows) {
        if (!opencodeMessageSettled(row.type, row.data, busy)) break;
        watermark = row.seq + 1;
      }
      const key = `opencode:${dbPath}#${session.id}`;
      let known = cache.files[key];
      if (!known || known.agent !== "opencode") {
        known = { agent: "opencode", sessionId: session.id, cwd: session.directory, size: 0 };
        cache.files[key] = known;
      }
      if (watermark > 0 && watermark !== known.size) {
        found.push({
          ...known,
          sessionId: session.id,
          cwd: session.directory,
          path: key,
          size: watermark,
          name: session.title || null,
          opencode: { dbPath, version: session.version || null },
        });
      }
    }
    return found;
  } catch {
    return [];
  } finally {
    db?.close();
  }
}

/** This project's transcripts on this computer that grew since the last run. */
export function findTranscripts(projectDir: string, cache: Cache, env = process.env): Found[] {
  const home = env.HOME || homedir();
  const claudeRoot = join(env.CLAUDE_CONFIG_DIR || join(home, ".claude"), "projects");
  // Claude Code names a project's folder after its path; worktrees inside it get longer names.
  const slug = projectDir.replace(/[^A-Za-z0-9]/gu, "-");
  let claudeDirs: string[] = [];
  try {
    claudeDirs = readdirSync(claudeRoot).filter((name) => name === slug || name.startsWith(`${slug}-`)).map((name) => join(claudeRoot, name));
  } catch {
    // Claude Code never ran here.
  }
  // A session in the project's own folder is the project's, wherever it started: Claude Code moves a
  // session's transcript there when the session moves to the project. Longer names (worktrees, or a
  // sibling folder whose name starts the same) still go by where the session ran.
  const own = join(claudeRoot, slug);
  const candidates: Candidate[] = [
    ...claudeDirs.flatMap((dir) => listFiles(dir, 0, (name) => name.endsWith(".jsonl")).map((path) => ({ agent: "claude-code" as const, path }))),
    ...listFiles(join(env.CODEX_HOME || join(home, ".codex"), "sessions"), 4, (name) => name.startsWith("rollout-") && name.endsWith(".jsonl")).map((path) => ({ agent: "codex" as const, path })),
    ...antigravityTranscripts(home, projectDir),
  ];
  const found: Found[] = [];
  for (const { agent, path, is } of candidates) {
    let size: number;
    try {
      size = statSync(path).size;
    } catch {
      continue;
    }
    let known = cache.files[path];
    if (!known || known.agent !== agent || (!known.sessionId && size !== known.size)) {
      known = { agent, ...(is ? { sessionId: is.sessionId, cwd: is.cwd } : identify(agent, path)), size: 0 };
      cache.files[path] = known;
    }
    if (!known.sessionId || (dirname(path) !== own && !inProject(known.cwd, projectDir))) {
      known.size = size;
      continue;
    }
    if (size !== known.size) found.push({ ...known, sessionId: known.sessionId, path, size, ...(is ? { name: is.name } : {}) });
  }
  found.push(...opencodeSessions(home, projectDir, cache, env));
  return found;
}

async function uploadOpenCode(file: Found, from: number) {
  if (file.size <= from || !file.opencode) return;
  const db = new DatabaseSync(file.opencode.dbPath, { readOnly: true, timeout: 2_000 });
  let rows: { id: string; type: string; seq: number; data: string }[];
  const partsByMessage = new Map<string, unknown[]>();
  try {
    rows = db.prepare("SELECT id, type, seq, data FROM session_message WHERE session_id = ? AND seq >= ? AND seq < ? ORDER BY seq ASC").all(file.sessionId, from, file.size) as {
      id: string; type: string; seq: number; data: string;
    }[];
    const hasParts = db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'session_part'").get();
    if (hasParts && rows.some((row) => row.type === "assistant")) {
      const partRows = db.prepare("SELECT message_id, data FROM session_part WHERE session_id = ? ORDER BY message_id ASC, ordinal ASC").all(file.sessionId) as {
        message_id: string; data: string;
      }[];
      for (const part of partRows) {
        try {
          const parsed = JSON.parse(part.data);
          const list = partsByMessage.get(part.message_id);
          if (list) list.push(parsed);
          else partsByMessage.set(part.message_id, [parsed]);
        } catch {
          // Skip malformed part rows.
        }
      }
    }
  } finally {
    db.close();
  }

  let offset = from;
  let consumed = from;
  let batch: string[] = [];
  let batchBytes = 0;
  const send = async () => {
    const answer = await call<{ ok: boolean; offset: number }>("POST", "/sessions/append", {
      agent: file.agent,
      sessionId: file.sessionId,
      cwd: file.cwd,
      name: file.name,
      offset,
      nextOffset: consumed,
      lines: batch,
      capture: CAPTURE,
    });
    if (!answer.ok) throw new Error(`The board expected ${file.sessionId} from seq ${answer.offset}, not ${offset}.`);
    offset = consumed;
    batch = [];
    batchBytes = 0;
  };

  if (from === 0 && file.opencode.version) {
    const meta = captureLine("opencode", JSON.stringify({ type: "session_meta", version: file.opencode.version, cwd: file.cwd }));
    if (meta) {
      batch.push(meta);
      batchBytes += meta.length;
    }
  }

  for (const row of rows) {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(row.data) as Record<string, unknown>;
    } catch {
      consumed = row.seq + 1;
      continue;
    }
    const entry: Record<string, unknown> = { type: row.type, ...data };
    if (row.type === "assistant") {
      const splitParts = partsByMessage.get(row.id);
      const inline = Array.isArray(data.content) ? data.content : [];
      if (splitParts?.length) entry.content = [...splitParts, ...inline];
    }
    consumed = row.seq + 1;
    const kept = captureLine("opencode", JSON.stringify(entry));
    if (kept) {
      batch.push(kept);
      batchBytes += kept.length;
    }
    if (batchBytes >= BATCH_BYTES) await send();
  }
  consumed = file.size;
  if (batch.length || consumed !== offset) await send();
}

async function uploadOne(file: Found, from: number) {
  if (file.opencode) return uploadOpenCode(file, from);
  const end = completeEnd(file.path, file.size);
  if (end <= from) return;
  let offset = from;
  let consumed = from;
  let batch: string[] = [];
  let batchBytes = 0;
  const send = async () => {
    const answer = await call<{ ok: boolean; offset: number }>("POST", "/sessions/append", { agent: file.agent, sessionId: file.sessionId, cwd: file.cwd, name: file.name, offset, nextOffset: consumed, lines: batch, capture: CAPTURE });
    if (!answer.ok) throw new Error(`The board expected ${file.sessionId} from byte ${answer.offset}, not ${offset}.`);
    offset = consumed;
    batch = [];
    batchBytes = 0;
  };
  const input = createReadStream(file.path, { start: from, end: end - 1 });
  for await (const line of readline.createInterface({ input, crlfDelay: Infinity })) {
    consumed += Buffer.byteLength(line) + 1;
    const kept = captureLine(file.agent, line);
    if (kept) {
      batch.push(kept);
      batchBytes += kept.length;
    }
    if (batchBytes >= BATCH_BYTES) await send();
  }
  consumed = end;
  if (batch.length || consumed !== offset) await send();
}

function stateName(projectDir: string) {
  return createHash("sha256").update(projectDir).digest("hex").slice(0, 16);
}

export interface SyncStatus { at: string; ok: boolean; uploaded?: number; error?: string; skipped?: string }

/** Upload what is new; the outcome is kept for the session context (lastFailure). */
export async function syncSessions(requestedDir: string): Promise<SyncStatus> {
  const project = findProject(requestedDir);
  if (!project) return { at: new Date().toISOString(), ok: true, skipped: "no board" };
  const name = stateName(project.dir);
  const lockPath = join(STATE, `${name}.lock`);
  // Asked for while another upload runs: that one goes round once more, so nothing said waits for the next turn.
  const againPath = join(STATE, `${name}.again`);
  mkdirSync(STATE, { recursive: true });
  try {
    if (Date.now() - statSync(lockPath).mtimeMs < LOCK_STALE_MS) {
      writeFileSync(againPath, "");
      return { at: new Date().toISOString(), ok: true, skipped: "another upload is running" };
    }
  } catch {
    // No lock: go ahead.
  }
  writeFileSync(lockPath, String(process.pid));
  const cachePath = join(STATE, `${name}.json`);
  const known = readJson<Cache>(cachePath);
  const cache: Cache = known?.capture === CAPTURE ? known : { capture: CAPTURE, files: {} };
  let status: SyncStatus;
  try {
    const files = findTranscripts(project.dir, cache);
    let uploaded = 0;
    if (files.length) {
      const { offsets } = await call<{ offsets: Record<string, number> }>("POST", "/sessions/offsets", { sessions: files.map(({ agent, sessionId, size }) => ({ agent, sessionId, size })), capture: CAPTURE });
      for (const file of files) {
        const have = offsets[`${file.agent}/${file.sessionId}`] ?? 0;
        // A transcript that shrank was rewritten; the archive keeps what it had and waits for new lines.
        if (have <= file.size) {
          await uploadOne(file, have);
          uploaded += 1;
        }
        cache.files[file.path]!.size = file.size;
      }
    }
    status = { at: new Date().toISOString(), ok: true, uploaded };
  } catch (error) {
    status = { at: new Date().toISOString(), ok: false, error: error instanceof Error ? error.message : String(error) };
  } finally {
    writeJson(cachePath, cache);
    rmSync(lockPath, { force: true });
  }
  writeJson(join(STATE, `${name}.status.json`), status);
  if (status.ok && existsSync(againPath)) {
    rmSync(againPath, { force: true });
    return syncSessions(requestedDir);
  }
  return status;
}

/** The last upload's failure for this project, as one line for the session context; null when it worked. */
export function lastFailure(requestedDir: string): string | null {
  const project = findProject(requestedDir);
  if (!project) return null;
  const status = readJson<SyncStatus>(join(STATE, `${stateName(project.dir)}.status.json`));
  return status && !status.ok
    ? `BoardChief could not upload this project's conversations (${status.at.slice(0, 16).replace("T", " ")} UTC), so new decisions may not open their conversation yet: ${status.error}`
    : null;
}

/** Start an upload in the background and return at once. */
export function syncInBackground(projectDir: string) {
  // Inside OpenCode's embedded Bun server, process.execPath is the `opencode` binary, not Node.
  const runtime = "Bun" in globalThis ? "node" : process.execPath;
  spawn(runtime, [fileURLToPath(import.meta.url), "--project", projectDir], { detached: true, stdio: "ignore" }).unref();
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const index = args.indexOf("--project");
  const projectDir = resolve(index >= 0 && args[index + 1] ? args[index + 1]! : process.cwd());
  if (!existsSync(projectDir)) throw new Error(`No folder ${projectDir}.`);
  if (args.includes("--detach")) syncInBackground(projectDir);
  else {
    const status = await syncSessions(projectDir);
    process.stdout.write(`${JSON.stringify(status)}\n`);
    if (!status.ok) process.exitCode = 1;
  }
}
