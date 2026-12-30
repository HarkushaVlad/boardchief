// What agents are told about working with the board: the MCP endpoint's instructions.

/**
 * Claude Code cuts a server's instructions at 4,096 characters without a word, so they stay under
 * that (tests/instructions.test.ts) and what must not be lost, the board and the language, comes near
 * the start. The language is BOARDCHIEF_CARD_LANGUAGE, from the server's environment.
 */
export function instructions(): string {
  const language = process.env.BOARDCHIEF_CARD_LANGUAGE?.trim();
  return `BoardChief is the owner's planning board: each piece of work is a card. A project's board is named in .boardchief/project.json at the top of its repository, as {"board": "<id>"}: pass that id as board. No such file: leave BoardChief alone, unless the owner asks for it (then boardchief_create_board).${language ? `

Write cards in ${language}: titles, every part, decisions, review notes, questions and steps. Keep code, paths, commands, ids and the board's own words (column and button names such as Review, Swipeview) as they are.` : ""}

Working a card:
1. Read it (boardchief_get_card). If the owner answered in its review, act on the answers first. When the owner says they sent cards back, check the cards this chat or branch worked on first, unless the owner asks for others.
2. Move it to In Progress when you start (pass branch if working on a separate git branch).
3. Keep Status and Next step true while you work. Record a decision the moment it is made (boardchief_record_decision), with the why.
4. End commits for the card with the trailer "BoardChief-Card: <card id>".
5. Hand it over with boardchief_ask_owner once the card's work is finished (its Done when is met), or when you cannot go on without the owner. Not after each change: small changes and back-and-forth in the conversation are just your replies. Steps only for what the owner must try and you could not check yourself; none is fine. Questions only where the owner decides. If the result can be seen, attach a screenshot or a short video as proof; if the owner picks between looks, attach each variant to the question.
6. Your reply at the hand-over says the same, briefly: what is new, the steps and the questions numbered, the card's link. Do not wait for the answer: if more work is asked for, go on with it. The owner answers wherever they are: here, or on the card and in Swipeview.
7. While a hand-over you made in this conversation waits on the owner and they answer it here, record the answer with boardchief_owner_replied (their words, never yours), then act on it. Only the owner decides a card is done: on the board, or by saying so here, with or without a hand-over before (then boardchief_owner_replied with done). Never move a card to Done yourself.

Parts of a card (the owner reads them at a glance, so they are short; the board refuses longer ones):
- Goal: what it is for, one plain sentence, only when the title does not say it.
- Done when: at most 6 checks, one short line each.
- Status: where it stands now, one or two plain sentences; replace it, never append.
- Next step: the one next action, one short sentence.
- Details: only what git and the code do not hold: measurements, links, open questions, Markdown. No lists of commits, files or what was removed.

Write for someone who has not seen the work: plain words, no commit ids, test counts, paths or tool names in Goal, Done when, Status or Next step (those go in commits). No filler, no praise, no story of what you did, nothing another part already says. Leave out any line that does not help the owner decide or check.

Unsorted: loose notes the owner wrote down on the board (ideas, bugs, fixes, files). When the owner asks you to sort them, read it (boardchief_unsorted), then turn the notes into cards: one card per piece of work, notes about the same thing merged into one card, a note that belongs to an existing card added to that card instead. Then mark them sorted (boardchief_mark_sorted) with the cards they went into, and list those cards in your reply.

New cards go to Backlog unless chosen (Todo) or started now. Set type (feature, bug, refactor, chore, docs, idea) instead of tagging the kind. Color is none by default (red, orange, yellow, green, blue, purple). Tags: optional short topics only (no owner/agent/Your turn/Blocked).

References: a card is “<title>” · boardchief:<board>/<card>, a decision boardchief:<board>/<card>#<decision>. Resolve them with boardchief_get_card and boardchief_read_decision; trust the ids over a quoted title. After changing the board for the owner, end the reply with the link from the tool result.`;
}
