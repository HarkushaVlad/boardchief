---
name: bc
description: Show this project's BoardChief board. Use when the user types bc or /bc, or asks to open or show the board.
---

# bc

1. Call `boardchief_get_board` with no arguments (the project's board is found from the folder).
   If the project has no board, call `boardchief_list_boards` instead.
2. Reply in two or three lines:
   - the board's link from the first line of the result, as a clickable Markdown link;
   - what waits on the owner (cards flagged "waiting on the owner") and what the owner answered
     (flagged "the owner answered"), by title, if any.
3. If this host has a built-in browser pane (a navigate tool), open the link there once. If it has
   none, or the attempt fails, the link in the reply is enough: say nothing about it.

Do not read cards, docs or code for this. A follow-up like "take the next one" means: the top card
in Todo, read with `boardchief_get_card` first.
