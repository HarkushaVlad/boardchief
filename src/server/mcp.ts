// The board's MCP endpoint, at the board's own address: the boardchief_* tools for Claude wherever it runs without the
// owner's computer (cloud sessions, threads in Claude Projects, claude.ai), added to claude.ai as a
// connector. It sits behind Cloudflare Access like every other address; Access signs Claude in
// (Managed OAuth) and the request arrives with the same token a browser's does.
//
// Stateless: each request gets its own server, so a restart loses nothing.
import type { Context } from "hono";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { z } from "zod";
import { instructions } from "../agent/instructions.ts";
import { forAgent } from "../core/media.ts";
import type { Media } from "../core/model.ts";
import { registerTools, ToolError, type ShownFile } from "../mcp/tools.ts";

const where = {
  board: z.string().optional().describe("Board id: the one in .boardchief/project.json at the top of the project's repository. Not needed with a boardchief:<board>/<card> reference."),
};

/** Text files are given whole up to this many characters. */
const TEXT_LIMIT = 40_000;
const TEXT = new Set(["text/plain", "text/markdown", "text/csv", "application/json"]);

interface Options {
  /** The board's own API, called without leaving the process. */
  request(path: string, init: RequestInit): Response | Promise<Response>;
  /** Behind Access the board is on https, though the proxy hands it plain http. */
  https: boolean;
}

export function mcpEndpoint({ request, https }: Options) {
  const answer = async (c: Context): Promise<Response> => {
    // No stream from the server and no session to close: only requests.
    if (c.req.method !== "POST") return c.json({ error: "Send MCP requests with POST." }, 405, { allow: "POST" });

    const url = new URL(c.req.url);
    const token = c.req.header("cf-access-jwt-assertion");
    const headers = { "content-type": "application/json", ...(token ? { "cf-access-jwt-assertion": token } : {}) };

    /** A renamed board's old id leads to the new one. */
    async function reach(path: string, init: RequestInit): Promise<Response> {
      const response = await request(`/api${path}`, init);
      return response.status === 307 ? request(response.headers.get("location")!, init) : response;
    }

    async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
      const init: RequestInit = { method, headers, ...(body === undefined ? {} : { body: JSON.stringify({ ...body as object, actor: "agent" }) }) };
      const response = await reach(path, init);
      if (response.status === 204) return undefined as T;
      const data = await response.json() as T & { error?: string };
      if (!response.ok) throw new ToolError(data.error ?? `The board answered ${response.status}.`);
      return data;
    }

    async function file(board: string, media: Media): Promise<Buffer> {
      const response = await reach(`/boards/${encodeURIComponent(board)}/media/${media.id}`, { headers });
      if (!response.ok) throw new ToolError(`The board answered ${response.status} for ${media.id}.`);
      return Buffer.from(await response.arrayBuffer());
    }

    async function show(board: string, media: Media): Promise<ShownFile> {
      if (media.type.startsWith("image/")) {
        return { line: `the picture ${media.id} below`, content: { type: "image", data: (await forAgent(await file(board, media))).toString("base64"), mimeType: "image/webp" } };
      }
      if (TEXT.has(media.type)) {
        const text = (await file(board, media)).toString("utf8");
        return { line: `the text ${media.id} below`, content: { type: "text", text: `${media.id} · ${media.name}\n${text.slice(0, TEXT_LIMIT)}${text.length > TEXT_LIMIT ? `\n(cut: ${text.length - TEXT_LIMIT} more characters)` : ""}` } };
      }
      return { line: `a ${media.type} file, which cannot be read from here: ask the owner what matters in it` };
    }

    const server = new McpServer({ name: "boardchief", version: "0.4.0" }, { instructions: instructions({ remote: true }) });
    registerTools(server, {
      base: `${https ? "https:" : url.protocol}//${url.host}`,
      call,
      where,
      pickBoard: ({ board }) => {
        if (!board) throw new ToolError("Say which board: the id in .boardchief/project.json at the top of the project's repository, or one from boardchief_list_boards.");
        return board;
      },
      agent: () => "claude-code",
      show,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  };
  return async (c: Context): Promise<Response> => {
    const asked = await c.req.raw.clone().json().catch(() => null) as { method?: string; params?: { name?: string } } | null;
    const response = await answer(c);
    // What agents asked and how it went, never what was in it.
    console.log(`mcp ${c.req.method} ${[asked?.method, asked?.params?.name].filter((part) => typeof part === "string").join(" ") || "-"} ${response.status} ${(c.req.header("user-agent") ?? "").slice(0, 60)}`);
    return response;
  };
}
