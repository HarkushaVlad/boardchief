# BoardChief

A planning board for you and your AI agents (Claude Code, Codex, Antigravity CLI, OpenCode):

- agents keep the cards current and record each decision, linked to the place in the chat where it was made;
- **Unsorted** takes ideas, bugs, fixes, pictures and files in one go; an agent later sorts them into cards;
- **Swipeview** is a Tinder-like way to review their changes: swipe through finished cards, on a phone too.

To show it to someone, open `/demo`: made-up boards that come back as they were on every reload.

## Install

With Node 26 or newer:

```bash
git clone git@github.com:HarkushaVlad/boardchief.git && cd boardchief
npm install && npm run build
npm start
```

The board is at `http://127.0.0.1:4317`, for you in the browser and for your agents alike. Your data
stays in `data/boardchief.db`. Keep it running while you work, and connect the agents you use:

```bash
claude mcp add --scope user --transport http boardchief http://127.0.0.1:4317
codex mcp add boardchief --url http://127.0.0.1:4317
agy mcp add boardchief http://127.0.0.1:4317
opencode mcp add boardchief --global --url http://127.0.0.1:4317
```

Then ask the agent in a project: “set up BoardChief for this project”. It creates the board and names it
in `.boardchief/project.json`; commit that file. Projects without it are left alone.

### The plugin

The board works without it. What only your computer can do is in a small plugin for Claude Code,
Codex, Antigravity CLI and OpenCode: it keeps the conversations, so a decision opens the place it
was made in; lets the agent attach screenshots and files; and tells a running session what you
answered on the board. The machine needs Node.

```bash
claude plugin marketplace add HarkushaVlad/boardchief
claude plugin install boardchief@boardchief
codex plugin marketplace add HarkushaVlad/boardchief
codex plugin add boardchief@boardchief      # then trust its hooks with /hooks in Codex
agy plugin install <checkout>/plugin
opencode plugin add 'github:HarkushaVlad/boardchief#main::path:plugin'
```

For a local OpenCode checkout instead of Git, add `"<checkout>/plugin"` to `plugins` in
`~/.config/opencode/opencode.jsonc`.

### Or ask your agent

```text
Install BoardChief from HarkushaVlad/boardchief on this computer: follow the Install section of its README, connect yourself to it, and ask me whether I want the plugin.
```

Server options: `--port`, `--host`, `--data <file.db>` (or `BOARDCHIEF_PORT`, `BOARDCHIEF_HOST`,
`BOARDCHIEF_DATA`); `BOARDCHIEF_CARD_LANGUAGE` sets the language agents write cards in.

## Somewhere else than your computer

On a server the board opens from your phone and from any computer. **BoardChief has no login**: whoever
reaches it can read and change everything. Putting a login in front of it is up to you, with whatever you
like: a reverse proxy with authentication, a VPN, an access service. The server refuses to start on a
public address until you say there is one (`BOARDCHIEF_BEHIND_LOGIN=1`).

Everything stays the same but the address. An agent has to pass the login too:

| Agent | What the login must accept |
|---|---|
| Claude Code, Codex, Antigravity CLI, OpenCode on your computer | a header, or OAuth |
| Claude in the cloud, in Projects, on claude.ai (as a custom connector) | OAuth |

For logins that take a header, write it to `~/.config/boardchief/agent.env`. The plugin reads it from there:

```bash
BOARDCHIEF_URL=https://board.example.com
BOARDCHIEF_HEADER_1=X-Api-Key: ...
```

and `node <checkout>/plugin/headers.ts` prints it as JSON, for `headersHelper` in Claude Code's MCP
settings and `http_headers_helper` in Codex's. Antigravity and OpenCode keep the headers in their
own settings: `agy mcp add --header "X-Api-Key: ..." boardchief https://board.example.com` and
`opencode mcp add boardchief --global --url https://board.example.com --header "X-Api-Key=..."`.

### Example: a VPS behind Cloudflare Access

1. On the server, copy [`deploy/vps/env.example`](deploy/vps/env.example) to
   `~/projects/boardchief/.env` and fill it in. With Access's team and AUD tag the server also checks
   Access's signature on every request.
2. From your checkout: `deploy/vps/deploy.sh <ssh-host>` (Docker; the container joins the reverse
   proxy's `proxy` network). Point the domain at it, e.g. Caddy:
   `board.example.com { reverse_proxy boardchief:4317 }`.
3. In Cloudflare, put the domain behind an Access application. For Claude, turn on **Managed OAuth** in its
   advanced settings and allow the redirect URI `https://claude.ai/api/mcp/auth_callback`.
4. On claude.ai, Customize → Connectors, add `https://board.example.com` and sign in. Claude Code picks the
   connector up on your computer as well.
5. For Codex and the plugin, create an Access service token and put its two headers in `agent.env`
   (`BOARDCHIEF_HEADER_1=CF-Access-Client-Id: ...`, `BOARDCHIEF_HEADER_2=CF-Access-Client-Secret: ...`).
   In `~/.codex/config.toml`:

   ```toml
   [mcp_servers.boardchief]
   url = "https://board.example.com"
   http_headers_helper = "node /path/to/boardchief/plugin/headers.ts"
   ```

6. For Antigravity CLI, copy the two headers from `agent.env` into its settings:

   ```bash
   header() { node --env-file="$HOME/.config/boardchief/agent.env" -p "process.env.BOARDCHIEF_HEADER_$1"; }
   agy mcp add --header "$(header 1)" --header "$(header 2)" boardchief https://board.example.com
   ```

7. For OpenCode, add the remote server with `oauth: false` (since Access takes the two service-token
   headers rather than OAuth) in `~/.config/opencode/opencode.jsonc`, or pass `--header` with
   `opencode mcp add`:

   ```jsonc
   {
     "mcp": {
       "servers": {
         "boardchief": {
           "type": "remote",
           "url": "https://board.example.com",
           "oauth": false,
           "headers": {
             "CF-Access-Client-Id": "{env:CF_ACCESS_CLIENT_ID}",
             "CF-Access-Client-Secret": "{env:CF_ACCESS_CLIENT_SECRET}"
           }
         }
       }
     }
   }
   ```

## Admin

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
- `src/server`: the HTTP API (Hono), the agents' tools and their instructions, the WebSocket that keeps
  open pages live.
- `plugin`: what runs on the agent's computer: the hooks, the conversation upload, files. It stands on its
  own: an installed plugin has no other folder of the repo and no npm packages.
- `src/web`: the page (React, BoardUI, Motion, dnd-kit).
- `docs/CONTEXT.md`: the words the product uses.
