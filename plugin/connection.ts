// How the plugin reaches the board from this computer, and which board a project belongs to.
//
// Settings are KEY=value lines in ~/.config/boardchief/agent.env, so a key to the board stays out of
// the agents' own config files:
//   BOARDCHIEF_URL       the board's address (default http://127.0.0.1:4317)
//   BOARDCHIEF_HEADER_*  "Name: value", a header sent with every request: what the login in front of a
//                        remote board wants from a program (for Cloudflare Access, a service token's two)
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, extname, join } from "node:path";

export const SETTINGS = join(homedir(), ".config", "boardchief", "agent.env");
if (existsSync(SETTINGS)) process.loadEnvFile(SETTINGS);

export const BASE = (process.env.BOARDCHIEF_URL ?? "http://127.0.0.1:4317").replace(/\/+$/u, "");

export class BoardError extends Error {}

/** The headers the login in front of the board wants, from the BOARDCHIEF_HEADER_* lines. */
export function loginHeaders(): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [key, line] of Object.entries(process.env)) {
    if (!key.startsWith("BOARDCHIEF_HEADER_") || !line) continue;
    const at = line.indexOf(":");
    if (at < 1) throw new BoardError(`${key} is not a header: write it as "Name: value".`);
    result[line.slice(0, at).trim()] = line.slice(at + 1).trim();
  }
  return result;
}

const headers = (): Record<string, string> => ({ "content-type": "application/json", ...loginHeaders() });

export async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  return request<T>(method, path, body === undefined ? {} : { body: JSON.stringify({ ...body as object, actor: "agent" }) });
}

const TYPES: Record<string, string> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif", mp4: "video/mp4", webm: "video/webm",
  pdf: "application/pdf", txt: "text/plain", md: "text/markdown", csv: "text/csv", json: "application/json", zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};

/** Uploads a picture, video or document from this computer to a board; returns its id for the review. */
export async function upload(board: string, path: string): Promise<{ id: string; name: string }> {
  const name = basename(path);
  const type = TYPES[extname(name).slice(1).toLowerCase()];
  if (!type) throw new BoardError(`${name}: attach a picture, video or document (${Object.keys(TYPES).join(", ")}).`);
  let bytes: Buffer;
  try {
    bytes = readFileSync(path);
  } catch {
    throw new BoardError(`Cannot read ${path}: give the file's absolute path.`);
  }
  const { media } = await request<{ media: { id: string; name: string } }>("POST", `/boards/${enc(board)}/media`, { body: new Uint8Array(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer), contentType: type, fileName: name });
  return media;
}

/** Saves a file attached on a board to this computer, so the agent can look at it; returns its path. */
export async function download(board: string, id: string): Promise<string> {
  let response: Response;
  try {
    response = await fetch(`${BASE}/api/boards/${enc(board)}/media/${enc(id)}`, { headers: loginHeaders() });
  } catch (failure) {
    throw new BoardError(`The board's server at ${BASE} does not answer (${failure instanceof Error ? failure.message : String(failure)}).`);
  }
  if (!response.ok) throw new BoardError(`The board answered ${response.status} for ${id}.`);
  const ext = Object.entries(TYPES).find(([, type]) => type === response.headers.get("content-type"))?.[0];
  if (!ext) throw new BoardError(`${id} is not a file the board keeps (is there a login page in front of it?).`);
  const dir = join(tmpdir(), "boardchief-media", board);
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.${ext}`);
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
    throw new BoardError(`The board's server at ${BASE} answered ${response.status} with something that is not the board's API${response.redirected || /<html/iu.test(text) ? " (a login page? check the BOARDCHIEF_HEADER_* lines)" : ""}.`);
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

/** The git branch checked out in `cwd`, or null when detached or not a git checkout. */
export function currentBranch(cwd: string): string | null {
  try {
    return execFileSync("git", ["-C", cwd, "branch", "--show-current"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() || null;
  } catch {
    return null;
  }
}

