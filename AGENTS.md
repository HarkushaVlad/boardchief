This repo is BoardChief itself, and plans its own work on the BoardChief board `boardchief`.
Agents use the `boardchief_*` tools; their instructions come with the tools.

- Read a card (`boardchief_get_card`) before working on it, and move it to In Progress when you start.
- Keep the card true while you work: Status, Next step, and a decision recorded the moment it is made.
- When the work is done, hand it over with `boardchief_ask_owner` (what is new, steps to check,
  questions). The owner answers on the card or in Swipeview; only the owner marks a card done.

Code, docs and commits in English. Node 26 runs the TypeScript directly (type stripping: no enums,
no parameter properties, `.ts` imports). Checks: `npm test`, `npm run check`, `npm run build`.
Deploy: `deploy/vps/deploy.sh <ssh-host>`. The words the product uses: docs/CONTEXT.md.
