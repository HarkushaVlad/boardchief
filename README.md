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

Cards keep their ids, columns, order, Goal, Done when, Status, Next step, Details (from
spec.md and plan.md), decisions and the review conversation. Planban groups are dropped.

## Agents (Claude Code and Codex)

BoardChief is off in a folder until it is switched on there: until then the MCP server shows no
tools and no instructions and the hooks stay silent, so agents do not know it exists. `/boardchief`
in Claude Code or Codex switches the project on (`src/agent/connect.ts`): it finds or creates the
board, names it in `.boardchief/project.json` at the project's top (a linked worktree finds its main
checkout's), and the tools appear in the running session. Running it again shows the board.

```json
{ "board": "hermes-character" }
```

Connect this computer's agents, from this checkout:

```bash
node src/agent/install.ts
```

It registers the MCP server (`src/mcp/main.ts`) with Claude Code (user scope) and Codex
(`~/.codex/config.toml`), adds Claude Code hooks (`src/agent/hook.ts`: SessionStart,
UserPromptSubmit, PostToolUse, Stop, SessionEnd) and links the `boardchief` skill (`skills/boardchief`) for both. An agent that is not installed is skipped,
and it prints the next steps. Run it again after moving the checkout. Settings live in `~/.config/boardchief/agent.env`, so no secret lands in
Claude's or Codex's config:

```bash
BOARDCHIEF_URL=https://board.example.com
# A Cloudflare Access service token, for a board behind Access:
BOARDCHIEF_ACCESS_ID=...
BOARDCHIEF_ACCESS_SECRET=...
```

Tools: `boardchief_list_boards`, `boardchief_get_board`, `boardchief_get_card`,
`boardchief_create_card`, `boardchief_update_card`, `boardchief_move_card`,
`boardchief_record_decision`, `boardchief_read_decision`, `boardchief_ask_owner`,
`boardchief_owner_replied`, `boardchief_history`. How agents should use them is in the server's
instructions, at the top of `src/agent/instructions.ts`. An agent hands a card over once, when it is
finished, and says the same in its reply. The owner answers where they are: on the card, in
Swipeview, or in the conversation, where the agent records the answer on the card
(`boardchief_owner_replied`, marked as from the chat). Only the owner decides a card is done; a
"done" said in the conversation counts. An answer given on the card reaches a Claude Code session
still going on at its next prompt (the UserPromptSubmit hook).

When the work can be seen, `boardchief_ask_owner` takes screenshots and short videos as proof
(to the note or to a step) and the variants of a choice (to the question): the MCP server
uploads the files from the agent's computer; the server keeps them beside the database, in
`media/<board>/`, at most 8 MB each. Still pictures are stored as WebP, at most 2560px on the
longest side, with a 720px copy for previews (sharp); GIFs and videos are kept as sent. The
owner attaches pictures to an answer the same way, and `boardchief_get_card` saves those on the
agent's computer (in the temp folder) and gives their paths.

### Conversations

Each decision links to the conversation it was made in. The agent's computer uploads the
project's Claude Code and Codex transcripts (`src/agent/sync.ts`): only the conversation, slimmed,
with secrets masked before anything leaves (`src/agent/capture.ts`), and only what the board does
not have yet. Claude Code's hooks run it when a session starts, after each reply and when it ends;
for Codex the MCP server runs it while it is open. The server keeps them beside the database, in
`sessions/`, and finds each `boardchief_record_decision` call in them; commits with a
`BoardChief-Card: <card id>` trailer are linked to the card's decisions before them. On the card
page a decision opens its conversation at the place it was recorded, and the card lists the
sessions that worked with it; both open read-only, as a chat, and follow a session still going on.
Agents read a decision's conversation with `boardchief_read_decision`. The board starts no
conversations itself: agents run in their own apps.

## On a server

Anywhere but 127.0.0.1 the server only starts behind Cloudflare Access
(`BOARDCHIEF_ACCESS_TEAM`, `BOARDCHIEF_ACCESS_AUD`) and checks Access's token on every request.

## How it is built

- `src/core`: the model (`model.ts`), SQLite with migrations (`db.ts`), every read and write
  (`store.ts`), manual order as fractional keys (`rank.ts`).
- `src/server`: the HTTP API (Hono), the `/api/socket` WebSocket, which tells open pages when
  anything changed, from any process, and the Cloudflare Access check.
- `src/mcp`: the MCP server for agents; `src/agent`: what runs on the agent's computer (the
  connection, the conversation upload, Claude Code's hooks, the installer).
- `src/core/sessions.ts`: the conversation archive and its links to decisions.
- `src/web`: the page (React, React Router, dnd-kit, Motion), built on BoardUI (React Aria +
  Tailwind CSS v4; components are source in `src/web/components`, added with
  `npx boardui add <name> --dir src/web`). Each card has its own address, `/b/<board>/c/<card>`.
- `docs/CONTEXT.md`: the words the product uses.

Checks: `npm test`, `npm run check`, `npm run build`.
