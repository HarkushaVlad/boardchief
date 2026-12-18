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

## How it is built

- `src/core`: the model (`model.ts`), SQLite with migrations (`db.ts`), every read and write
  (`store.ts`), manual order as fractional keys (`rank.ts`).
- `src/server`: the HTTP API (Hono) and `/api/stream`, which tells open pages when anything
  changed, from any process.
- `src/web`: the page (React, React Router, dnd-kit). Each card has its own address,
  `/b/<board>/c/<card>`.
- `docs/CONTEXT.md`: the words the product uses.

Checks: `npm test`, `npm run check`.
