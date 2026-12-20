# BoardChief

A planning board for working with AI agents (Claude Code, Codex). Agents keep the cards current
and record why things were decided; you see the whole project at a glance and answer them on the
cards, from a computer or a phone.

Columns: **Backlog** → **Todo** → **In Progress** → **Review** → **Done**. An agent finishes a card
by handing it over (`boardchief_ask_owner`): what is new, steps to check, questions to decide. You
answer on the card, in **Swipeview** (one card at a time, across every board) or right in the
agent's chat. Only you mark a card done.

Each decision links to the conversation it was made in: the board keeps a read-only copy of the
agents' conversations (secrets masked) and opens one at that message, with the command that resumes
it in a terminal.

## Install

Ask your agent (Claude Code or Codex):

```text
Install BoardChief from HarkushaVlad/boardchief on this computer. Follow the Install section of its README, check that the MCP tools work after a restart, then ask whether I want to set up BoardChief for a project and whether the board should run locally or on my server.
```

By hand, with Node 26 or newer:

```bash
git clone git@github.com:HarkushaVlad/boardchief.git && cd boardchief
npm install && npm run build
npm start                      # the board: http://127.0.0.1:4317, data in data/boardchief.db
node src/agent/install.ts      # connect this computer's Claude Code and Codex
```

The installer registers the MCP server with Claude Code and Codex and adds Claude Code's hooks and
the `/boardchief` skill. Restart the agents, then type `/boardchief` in a project: it finds or
creates the project's board and names it in `.boardchief/project.json`. Until then BoardChief stays
silent in that folder. Run the installer again after moving the checkout.

Server options: `--port`, `--host`, `--data <file.db>` (or `BOARDCHIEF_PORT`, `BOARDCHIEF_HOST`,
`BOARDCHIEF_DATA`).

## On a server

To open the board from a phone, run it on a VPS behind Cloudflare Access; agents on your computer
reach it over HTTPS.

1. On the server, copy [`deploy/vps/env.example`](deploy/vps/env.example) to
   `~/projects/boardchief/.env` and fill it in.
2. From your checkout: `deploy/vps/deploy.sh <ssh-host>` (Docker; the container joins the reverse
   proxy's `proxy` network). Point the domain at it, e.g. Caddy:
   `board.example.com { reverse_proxy boardchief:4317 }`.
3. Put the domain behind Cloudflare Access. The server checks Access's token on every request and
   does not start on a public address without it.
4. Create an Access service token and write `~/.config/boardchief/agent.env` on your computer:

   ```bash
   BOARDCHIEF_URL=https://board.example.com
   BOARDCHIEF_ACCESS_ID=...
   BOARDCHIEF_ACCESS_SECRET=...
   BOARDCHIEF_CARD_LANGUAGE=English   # optional: the language agents write cards in
   ```

Move cards between boards:
`node src/admin/transfer-cards.ts --data <db> --from <board> --to <board> <card id>...`

## Development

```bash
npm run dev          # the API, restarting on changes
npm run dev:web      # the page with hot reload, http://localhost:5173
npm test && npm run check && npm run build
```

- `src/core`: the model, SQLite, every read and write, the conversation archive.
- `src/server`: the HTTP API (Hono), the WebSocket that keeps open pages live, the Access check.
- `src/mcp`: the MCP server for agents; how they use it: `src/agent/instructions.ts`.
- `src/agent`: what runs on the agent's computer: the installer, the hooks, the conversation upload.
- `src/web`: the page (React, BoardUI, Motion, dnd-kit).
- `docs/CONTEXT.md`: the words the product uses.
