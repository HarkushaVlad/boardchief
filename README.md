# BoardChief

A planning board for you and your AI agents (Claude Code, Codex):

- agents keep the cards current and record each decision, linked to the place in the chat where it was made;
- **Unsorted** takes ideas, bugs, fixes, pictures and files in one go; an agent later sorts them into cards;
- **Swipeview** is a Tinder-like way to review their changes: swipe through finished cards, on a phone too.

To show it to someone, open `/demo`: made-up boards that come back as they were on every reload.

## Install

Ask your agent:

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

### Claude away from your computer

Cloud sessions, Claude Projects and claude.ai reach the same board through its own MCP address,
`https://board.example.com/mcp`, added to your claude.ai account as a connector:

1. In Cloudflare Access, open the board's application, Advanced settings: turn on **Managed OAuth**
   and allow the redirect URI `https://claude.ai/api/mcp/auth_callback`. Who may sign in stays as it was.
2. Optional: set `BOARDCHIEF_CARD_LANGUAGE` in the server's `.env` and deploy again.
3. On claude.ai, Customize → Connectors, add a custom connector with that address and sign in.

There Claude finds the board by the project's committed `.boardchief/project.json`. Two things need your
computer: attaching files to a review and keeping the conversation a decision was made in. On your
computer the installer keeps the connector out of Claude Code, so no tool shows up twice; in the
desktop app, turn the connector off for local sessions. A board that runs only on your computer has
no such address.

Move cards between boards:
`node src/admin/transfer-cards.ts --data <db> --from <board> --to <board> <card id>...`

Give a board another id (in links, references and `.boardchief/project.json`); cards, history and
files stay, and the old links still open:
`node src/admin/rename-board.ts --data <db> --from <board> --to <new id>`, then put the new id in
the project's `.boardchief/project.json`.

## Development

```bash
npm run dev          # the API, restarting on changes
npm run dev:web      # the page with hot reload, http://localhost:5173
npm test && npm run check && npm run build
```

- `src/core`: the model, SQLite, every read and write, the conversation archive.
- `src/server`: the HTTP API (Hono), the WebSocket that keeps open pages live, the Access check.
- `src/mcp`: the tools for agents and the MCP server on their computer (the board's own `/mcp`:
  `src/server/mcp.ts`); how agents use them: `src/agent/instructions.ts`.
- `src/agent`: what runs on the agent's computer: the installer, the hooks, the conversation upload.
- `src/web`: the page (React, BoardUI, Motion, dnd-kit).
- `docs/CONTEXT.md`: the words the product uses.
