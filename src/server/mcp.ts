// The board's MCP endpoint, at the board's own address: the boardchief_* tools for every agent. Where a
// login stands in front of the board, an agent passes it as a person does, by the login's own means;
// the board only sees requests that came through.
//
// Stateless: each request gets its own server, so a restart loses nothing.
import type { Context } from "hono";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { instructions } from "./instructions.ts";
import { forAgent } from "../core/media.ts";
import type { Media } from "../core/model.ts";
import { registerTools, ToolError, type ShownFile } from "./tools.ts";

/** Text files are given whole up to this many characters. */
const TEXT_LIMIT = 40_000;
const TEXT = new Set(["text/plain", "text/markdown", "text/csv", "application/json"]);

/** Which agent asks, by its user agent or MCP metadata: the board shows it beside a decision. */
function agentOf(userAgent: string, meta?: Record<string, unknown>): string | undefined {
  if (/claude/iu.test(userAgent)) return "claude-code";
  if (/codex/iu.test(userAgent)) return "codex";
  if (/antigravity/iu.test(userAgent)) return "antigravity";
  if (/opencode/iu.test(userAgent) || typeof meta?.["ai.opencode/sessionID"] === "string") return "opencode";
  return undefined;
}

/** request: the board's own API, called without leaving the process. */
export function mcpEndpoint(request: (path: string, init: RequestInit) => Response | Promise<Response>) {
  const answer = async (c: Context, meta?: Record<string, unknown>): Promise<Response> => {
    // No stream from the server and no session to close: only requests.
    if (c.req.method !== "POST") return c.json({ error: "Send MCP requests with POST." }, 405, { allow: "POST" });

    const url = new URL(c.req.url);
    const token = c.req.header("cf-access-jwt-assertion");
    const headers = { host: url.host, "content-type": "application/json", ...(token ? { "cf-access-jwt-assertion": token } : {}) };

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
      return { line: `a ${media.type} file, which does not come with the answer: fetch ${media.id} with the get command, if the session names one, or ask the owner what matters in it` };
    }

    const server = new McpServer({ name: "boardchief", version: "1.0.0" }, { instructions: instructions() });
    registerTools(server, {
      // A proxy in front hands the request over as plain http and says how it came.
      base: `${c.req.header("x-forwarded-proto") ?? url.protocol.slice(0, -1)}://${url.host}`,
      call,
      agent: agentOf(c.req.header("user-agent") ?? "", meta),
      show,
    });
    const transport = new WebStandardStreamableHTTPServerTransport({ enableJsonResponse: true });
    await server.connect(transport);
    return transport.handleRequest(c.req.raw);
  };
  return async (c: Context): Promise<Response> => {
    const asked = await c.req.raw.clone().json().catch(() => null) as { method?: string; params?: { name?: string; _meta?: Record<string, unknown> } } | null;
    const response = await answer(c, asked?.params?._meta);
    // What agents asked and how it went, never what was in it.
    console.log(`mcp ${c.req.method} ${[asked?.method, asked?.params?.name].filter((part) => typeof part === "string").join(" ") || "-"} ${response.status} ${(c.req.header("user-agent") ?? "").slice(0, 60)}`);
    return response;
  };
}
