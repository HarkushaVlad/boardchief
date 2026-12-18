# BoardChief

A planning board for working with AI agents. One owner, their agents (Claude Code, Codex), and
cards that keep what was decided and why.

## Run it

Node 26 or newer.

```bash
npm install
npm run build
npm start            # http://127.0.0.1:4317, data in data/boardchief.db
```

While working on the page: `npm run dev` (API with `--dev`) and `npm run dev:web` (Vite on :5173).

Options: `--port`, `--host`, `--data <file.db>`, or `BOARDCHIEF_PORT`, `BOARDCHIEF_HOST`,
`BOARDCHIEF_DATA`.

## Bring a board from the old BoardChief

```bash
node src/import/planban.ts --dir <old ~/.boardchief/repos/<board>> --data data/boardchief.db
```

Cards keep their ids, columns, order, groups, Goal, Done when, Status, Next step, Details (from
spec.md and plan.md), decisions and the review conversation.

## Agents (Claude Code and Codex)

`src/mcp/main.ts` is an MCP server on stdio: agents read and change the board through the
board's HTTP API, as "agent". A project names its board in `.boardchief/project.json`:

```json
{ "board": "hermes-character" }
```

Add it to Claude Code (for every project):

```bash
claude mcp add -s user boardchief -- node /path/to/boardchief/src/mcp/main.ts
```

and to Codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.boardchief]
command = "node"
args = ["/path/to/boardchief/src/mcp/main.ts"]
```

Its settings live in `~/.config/boardchief/agent.env`, so no secret lands in Claude's or Codex's
config:

```bash
BOARDCHIEF_URL=https://board.example.com
# A Cloudflare Access service token, for a board behind Access:
BOARDCHIEF_ACCESS_ID=...
BOARDCHIEF_ACCESS_SECRET=...
```

Tools: `boardchief_list_boards`, `boardchief_get_board`, `boardchief_get_card`,
`boardchief_create_card`, `boardchief_update_card`, `boardchief_move_card`,
`boardchief_record_decision`, `boardchief_ask_owner`, `boardchief_history`. Agents cannot mark a
card done: they ask the owner, who answers on the card or in Swipeview.

## On a server

Anywhere but 127.0.0.1 the server only starts behind Cloudflare Access
(`BOARDCHIEF_ACCESS_TEAM`, `BOARDCHIEF_ACCESS_AUD`) and checks Access's token on every request.

## How it is built

- `src/core`: the model (`model.ts`), SQLite with migrations (`db.ts`), every read and write
  (`store.ts`), manual order as fractional keys (`rank.ts`).
- `src/server`: the HTTP API (Hono), `/api/stream`, which tells open pages when anything
  changed, from any process, and the Cloudflare Access check.
- `src/mcp`: the MCP server for agents.
- `src/web`: the page (React, React Router, dnd-kit, Motion), built on BoardUI (React Aria +
  Tailwind CSS v4; components are source in `src/web/components`, added with
  `npx boardui add <name> --dir src/web`). Each card has its own address, `/b/<board>/c/<card>`.
- `docs/CONTEXT.md`: the words the product uses.

Checks: `npm test`, `npm run check`.
