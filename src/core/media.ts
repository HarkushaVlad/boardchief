// Pictures and videos agents attach to a review: proof that the work does what it should, or the
// variants a question asks the owner to choose between. The files live beside the database,
//   <root>/<board>/<id>.<ext>   and   <root>/<board>/<id>.json (name, type, size)
// and the review keeps references to them (Media).
import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Media } from "./model.ts";
import { InvalidError, NotFoundError } from "./store-errors.ts";

/** What a board takes: pictures and videos the page can show. */
export const MEDIA_TYPES: Record<string, string> = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "video/mp4": "mp4",
  "video/webm": "webm",
};
/** The reverse proxy in front of the board takes 8 MB a request. */
export const MEDIA_LIMIT = 8 * 1024 * 1024;

const ID = /^m-[0-9a-f]{12}$/u;

export async function saveMedia(root: string, boardId: string, input: { name: string; type: string; bytes: Uint8Array }): Promise<Media> {
  const ext = MEDIA_TYPES[input.type];
  if (!ext) throw new InvalidError(`A ${input.type || "file of unknown type"} cannot be shown on the board: send ${Object.keys(MEDIA_TYPES).join(", ")}.`);
  if (!input.bytes.length) throw new InvalidError("The file is empty.");
  if (input.bytes.length > MEDIA_LIMIT) throw new InvalidError(`${input.name} is ${(input.bytes.length / 1024 / 1024).toFixed(1)} MB; the board takes ${MEDIA_LIMIT / 1024 / 1024} MB at most. Shorten or compress it.`);
  const media: Media = { id: `m-${randomBytes(6).toString("hex")}`, name: input.name.trim() || `file.${ext}`, type: input.type, size: input.bytes.length };
  const dir = join(root, boardId);
  await mkdir(dir, { recursive: true });
  await writeFile(join(dir, `${media.id}.${ext}`), input.bytes);
  await writeFile(join(dir, `${media.id}.json`), JSON.stringify(media));
  return media;
}

export async function readMedia(root: string, boardId: string, id: string): Promise<Media> {
  if (!ID.test(id)) throw new NotFoundError(`No file ${id}.`);
  try {
    return JSON.parse(await readFile(join(root, boardId, `${id}.json`), "utf8")) as Media;
  } catch {
    throw new NotFoundError(`No file ${id} on ${boardId}.`);
  }
}

export async function mediaFile(root: string, boardId: string, id: string): Promise<{ media: Media; bytes: Buffer }> {
  const media = await readMedia(root, boardId, id);
  return { media, bytes: await readFile(join(root, boardId, `${id}.${MEDIA_TYPES[media.type]}`)) };
}
