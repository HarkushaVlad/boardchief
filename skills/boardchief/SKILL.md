---
name: boardchief
description: Switch BoardChief on for this project, or show its board. Only when the user types /boardchief or asks for it by name.
disable-model-invocation: true
---

# boardchief

BoardChief plans a project's work as cards on a board. It is off until the user asks for it here.

1. If the `boardchief_*` tools are not available, connect the project: run
   `node "$(realpath <this skill's folder>)/../../src/agent/connect.ts"` from the project folder
   (the skill's folder is a link into the BoardChief checkout, hence `realpath`). Pass
   `--board <id>` or `--title <title>` only if the user named the board. It finds or creates the
   board, writes `.boardchief/project.json`, and prints the board's link and the rules to work by:
   follow them from then on. If the tools still do not appear, tell the user to restart the agent.
2. Call `boardchief_get_board`.
3. Reply in two or three lines: the board's link as a clickable Markdown link, and by title what
   waits on the owner and what the owner answered, if anything.

A follow-up like "take the next one" means the top card in Todo: read it with
`boardchief_get_card` first.
