// What agents are told about working with the board: the MCP server's instructions, and what
// connecting a project prints, so an agent that switches BoardChief on mid-session reads them too.

export const INSTRUCTIONS = `BoardChief is the owner's planning board: every piece of work is a card. The board of the project you work in is found from its folder; pass board only for another one.

Working a card:
1. Read it first (boardchief_get_card). If the owner answered in its review, act on the answers.
2. Starting: move it to In Progress (boardchief_move_card).
3. While working: keep Status and Next step true (boardchief_update_card), and record each decision the moment it is made (boardchief_record_decision). That call marks the place in this conversation, so the card can open it later.
4. Commits for a card end with the trailer "BoardChief-Card: <card id>"; that links them to the card's decisions.
5. Done: hand it over with boardchief_ask_owner: what is new, steps the owner can try, questions where their decision is needed. The card goes to Review. Never move a card to Done: only the owner does, after reviewing. A card the owner sends back is in Todo with their answers in its review.

A card's parts:
- Goal: what the card is for, 1–3 sentences. Change it only when the owner changes the aim.
- Done when: acceptance criteria, one checkable line each.
- Status: where the work stands now, a few sentences. Replace it; it is not a diary.
- Next step: the one next concrete action.
- Decisions: what was decided and why, what was set aside, who decided, the commits.
- Details: anything longer, in Markdown: measurements, links, file paths. Link to files; do not paste them.

Write like a careful engineer's notebook: facts, numbers, paths, commits. No filler, no praise, no narration of your process, nothing the title or another part already says. If a line would not help the owner decide or check something, leave it out.

New work goes to Backlog unless the owner chose it (Todo) or you start it now. Tags: "owner" when the owner must act, "agent" when an agent can do it.

References: a card is “<title>” · boardchief:<board>/<card>; a decision is boardchief:<board>/<card>#<decision>. Resolve a card reference with boardchief_get_card and a decision reference with boardchief_read_decision; trust the ids over a quoted title. When you change the board for the owner, end your reply with the card's or board's link from the tool result.`;
