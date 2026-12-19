// How an agent's computer reaches the board: the server's address and Cloudflare Access token, and
// which board a project belongs to. Shared by the MCP server and the conversation upload.
//
// Settings come from ~/.config/boardchief/agent.env (KEY=value lines), so the Access secret stays out
// of Claude's and Codex's own config files:
//   BOARDCHIEF_URL        where the board's server is (default http://127.0.0.1:4317)
//   BOARDCHIEF_ACCESS_ID  with BOARDCHIEF_ACCESS_SECRET: a Cloudflare Access service token, when the
//                         board sits behind Cloudflare Access
//   BOARDCHIEF_CARD_LANGUAGE  the language agents write cards in (e.g. Ukrainian); unset: no rule
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";

export const SETTINGS = join(homedir(), ".config", "boardchief", "agent.env");
if (existsSync(SETTINGS)) process.loadEnvFile(SETTINGS);

export const BASE = (process.env.BOARDCHIEF_URL ?? "http://127.0.0.1:4317").replace(/\/+$/u, "");

/** Where this computer keeps the folder of each board's project, for running agents there. */
export const PROJECTS = join(homedir(), ".config", "boardchief", "projects.json");

/** The board → project folder map; connect.ts adds to it. */
export function readProjects(): Record<string, string> {
  if (!existsSync(PROJECTS)) return {};
  return JSON.parse(readFileSync(PROJECTS, "utf8")) as Record<string, string>;
}

export function rememberProject(board: string, dir: string) {
  const projects = readProjects();
  if (projects[board] === dir) return;
  mkdirSync(dirname(PROJECTS), { recursive: true });
  writeFileSync(PROJECTS, `${JSON.stringify({ ...projects, [board]: dir }, null, 2)}\n`);
}




export class BoardError extends Error {}

/** The Cloudflare Access service token's headers, when the board sits behind Access. */
export function accessHeaders(): Record<string, string> {
  const { "content-type": _json, ...access } = headers();
  return access;
}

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

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  return request<T>(method, path, body === undefined ? {} : { body: JSON.stringify({ ...body as object, actor: "agent" }) });
}

const TYPES: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif", mp4: "video/mp4", webm: "video/webm" };

/** Uploads a picture or video from this computer to a board; returns its id for the review. */
export async function upload(board: string, path: string): Promise<{ id: string; name: string }> {
  const name = basename(path);
  const type = TYPES[extname(name).slice(1).toLowerCase()];
  if (!type) throw new BoardError(`${name}: attach a picture or video (${Object.keys(TYPES).join(", ")}).`);
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    throw new BoardError(`Cannot read ${path}: give the file's absolute path.`);
  }
  const { media } = await request<{ media: { id: string; name: string } }>("POST", `/boards/${enc(board)}/media`, { body: new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer), contentType: type, fileName: name });
  return media;
}

/**
 * Brings a picture or video from a board to this computer, so the agent can look at it; returns
 * its path. Kept by id, so a second look reads the copy already here.
 */
export async function download(board: string, media: { id: string; type: string }): Promise<string> {
  const ext = Object.entries(TYPES).find(([, type]) => type === media.type)?.[0];
  if (!ext) throw new BoardError(`${media.id} is a ${media.type}, which the board does not keep.`);
  const dir = join(tmpdir(), "boardchief-media", board);
  const path = join(dir, `${media.id}.${ext}`);
  if (existsSync(path)) return path;
  let response: Response;
  try {
    response = await fetch(`${BASE}/api/boards/${enc(board)}/media/${enc(media.id)}`, { headers: headers() });
  } catch (failure) {
    throw new BoardError(`The board's server at ${BASE} does not answer (${failure instanceof Error ? failure.message : String(failure)}).`);
  }
  if (!response.ok) throw new BoardError(`The board answered ${response.status} for ${media.id}.`);
  mkdirSync(dir, { recursive: true });
  writeFileSync(path, new Uint8Array(await response.arrayBuffer()));
  return path;
}

async function request<T>(method: string, path: string, init: { body?: string | Uint8Array<ArrayBuffer>; contentType?: string; fileName?: string }): Promise<T> {
  let response: Response;
  const sent = headers();
  if (init.contentType) sent["content-type"] = init.contentType;
  if (init.fileName) sent["x-file-name"] = encodeURIComponent(init.fileName);
  try {
    response = await fetch(`${BASE}/api${path}`, { method, headers: sent, ...(init.body === undefined ? {} : { body: init.body }) });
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

export const enc = encodeURIComponent;
export const cardPath = (board: string, card: string, rest = "") => `/boards/${enc(board)}/cards/${enc(card)}${rest}`;


/**
 * The project a directory belongs to and its board: the nearest .boardchief/project.json in the
 * directory itself, its git checkout's top, or the main checkout of a linked worktree. Null when the
 * project uses no board.
 */
export function findProject(cwd: string): { dir: string; board: string } | null {
  for (const dir of projectDirs(cwd)) {
    const file = join(dir, ".boardchief", "project.json");
    if (!existsSync(file)) continue;
    const board = (JSON.parse(readFileSync(file, "utf8")) as { board?: unknown }).board;
    if (typeof board !== "string" || !board) throw new BoardError(`${file} names no board: add "board": "<board id>".`);
    return { dir, board };
  }
  return null;
}

/** Where a project's .boardchief/project.json may be: the folder, its git checkout's top, the main checkout. */
export function projectDirs(cwd: string): string[] {
  const git = (...args: string[]) => {
    try {
      return execFileSync("git", ["-C", cwd, "rev-parse", "--path-format=absolute", ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return null; // not a git checkout
    }
  };
  const common = git("--git-common-dir");
  return [...new Set([cwd, git("--show-toplevel"), common ? dirname(common) : null].filter((dir): dir is string => Boolean(dir)))];
}

/** The board of the project in a directory; an error says how to give the project one. */
export function boardOf(cwd: string): string {
  const project = findProject(cwd);
  if (!project) throw new BoardError(`No board for ${cwd}: pass board, or add .boardchief/project.json with {"board": "<board id>"} to the project.`);
  return project.board;
}

