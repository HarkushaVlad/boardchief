// Pictures and videos agents attach to a review: proof that the work does what it should, or the
// variants a question asks the owner to choose between. The files live beside the database,
//   <root>/<board>/<id>.<ext>   and   <root>/<board>/<id>.json (name, type, size)
// and the review keeps references to them (Media). Still pictures are made small on the way in
// (optimize): WebP, at most 2560px, plus a 720px <id>.thumb.webp for previews.
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import sharp from "sharp";
import type { Media } from "./model.ts";
import { InvalidError, NotFoundError } from "./store-errors.ts";

/** Files that are not shown in the page but kept to download: documents, text, archives. */
export const FILE_TYPES: Record<string, string> = {
  "application/pdf": "pdf",
  "text/plain": "txt",
  "text/markdown": "md",
  "text/csv": "csv",
  "application/json": "json",
  "application/zip": "zip",
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document": "docx",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "xlsx",
  "application/vnd.openxmlformats-officedocument.presentationml.presentation": "pptx",
};

/** What a board takes: pictures and videos the page can show, and files to download. */
export const MEDIA_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "video/mp4": "mp4",
  "video/webm": "webm",
  ...FILE_TYPES,
};

/**
 * The file's type: what the browser said, or from its name's extension when the browser did not know
 * it (a .md file often comes as "" or application/octet-stream).
 */
export function typeOf(type: string, name: string): string {
  if (MEDIA_TYPES[type]) return type;
  const ext = /\.([a-z0-9]+)$/iu.exec(name)?.[1]?.toLowerCase();
  const found = Object.entries(MEDIA_TYPES).find(([, known]) => known === ext || (ext === "markdown" && known === "md") || (ext === "jpeg" && known === "jpg"));
  return found?.[0] ?? type;
}
/** The reverse proxy in front of the board takes 8 MB a request. */
export const MEDIA_LIMIT = 8 * 1024 * 1024;

const ID = /^m-[0-9a-f]{12}$/u;

export async function saveMedia(root: string, boardId: string, upload: { name: string; type: string; bytes: Uint8Array }): Promise<Media> {
  const input = { ...upload, type: typeOf(upload.type, upload.name) };
  const ext = MEDIA_TYPES[input.type];
  if (!ext) throw new InvalidError(`${input.name || "This file"} (${input.type || "unknown type"}) cannot be kept on the board: send a picture, a video, or ${[...new Set(Object.values(FILE_TYPES))].join(", ")}.`);
  if (!input.bytes.length) throw new InvalidError("The file is empty.");
  if (input.bytes.length > MEDIA_LIMIT) throw new InvalidError(`${input.name} is ${(input.bytes.length / 1024 / 1024).toFixed(1)} MB; the board takes ${MEDIA_LIMIT / 1024 / 1024} MB at most. Shorten or compress it.`);
  const id = `m-${randomBytes(6).toString("hex")}`;
  const dir = join(root, boardId);
  await mkdir(dir, { recursive: true });
  const name = input.name.trim() || `file.${ext}`;
  if (STILL.has(input.type)) {
    const picture = await optimize(input.bytes).catch((failure: unknown) => {
      throw new InvalidError(`${name} could not be read as a picture (${failure instanceof Error ? failure.message : String(failure)}).`);
    });
    const media: Media = { id, name: name.replace(/\.[a-z0-9]+$/iu, "") + ".webp", type: "image/webp", size: picture.full.length, width: picture.width, height: picture.height, thumb: true };
    await writeFile(join(dir, `${id}.webp`), picture.full);
    await writeFile(join(dir, `${id}.thumb.webp`), picture.thumb);
    await writeFile(join(dir, `${id}.json`), JSON.stringify(media));
    return media;
  }
  const media: Media = { id, name, type: input.type, size: input.bytes.length };
  await writeFile(join(dir, `${id}.${ext}`), input.bytes);
  await writeFile(join(dir, `${id}.json`), JSON.stringify(media));
  return media;
}

/** Still pictures are stored as WebP: animated GIFs and videos are kept as sent. */
const STILL = new Set(["image/png", "image/jpeg", "image/webp", "image/avif"]);
/** The longest side kept: sharp on a large screen, a fraction of a phone photo's bytes. */
const FULL_PX = 2560;
const THUMB_PX = 720;

/**
 * A picture as the board keeps it: turned upright from its EXIF, no larger than FULL_PX on its
 * longest side, as WebP at a quality where screenshots keep crisp text; and a THUMB_PX copy for
 * previews, so a card with several pictures loads a few kilobytes, not megabytes.
 */
export async function optimize(bytes: Uint8Array): Promise<{ full: Buffer; thumb: Buffer; width: number; height: number }> {
  const source = sharp(bytes, { failOn: "error" }).rotate();
  const full = await source.clone().resize({ width: FULL_PX, height: FULL_PX, fit: "inside", withoutEnlargement: true }).webp({ quality: 88, smartSubsample: true, effort: 5 }).toBuffer({ resolveWithObject: true });
  const thumb = await source.clone().resize({ width: THUMB_PX, height: THUMB_PX, fit: "inside", withoutEnlargement: true }).webp({ quality: 80, effort: 5 }).toBuffer();
  return { full: full.data, thumb, width: full.info.width, height: full.info.height };
}

/** The longest side a model looks at; more only makes the answer heavier. */
const AGENT_PX = 1568;

/** A kept picture as an agent's tool answer carries it: a WebP of a few hundred kilobytes at most. */
export async function forAgent(bytes: Uint8Array): Promise<Buffer> {
  return sharp(bytes).resize({ width: AGENT_PX, height: AGENT_PX, fit: "inside", withoutEnlargement: true }).webp({ quality: 80 }).toBuffer();
}

export async function readMedia(root: string, boardId: string, id: string): Promise<Media> {
  if (!ID.test(id)) throw new NotFoundError(`No file ${id}.`);
  try {
    return JSON.parse(await readFile(join(root, boardId, `${id}.json`), "utf8")) as Media;
  } catch {
    throw new NotFoundError(`No file ${id} on ${boardId}.`);
  }
}

export async function mediaFile(root: string, boardId: string, id: string, thumb = false): Promise<{ media: Media; bytes: Buffer }> {
  const media = await readMedia(root, boardId, id);
  if (thumb && !media.thumb) throw new NotFoundError(`${id} has no small copy.`);
  return { media, bytes: await readFile(join(root, boardId, thumb ? `${id}.thumb.webp` : `${id}.${MEDIA_TYPES[media.type]}`)) };
}
