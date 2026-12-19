# BoardChief: the words it uses

**Board**: one project's work: its cards and their history.

**Card**: one piece of work that can be done and checked on its own.

**Column** (status): where a card is in the flow. Backlog (everything not chosen yet) → Todo
(chosen to do next; agents take work from here) → In Progress → Review (the owner checks) → Done.
Archived keeps cards out of the way.

**Manual order**: the owner's order of cards in a column, kept as fractional keys so a move
changes one card. Other sorts (last changed, newest, oldest, title) are views; dragging a card in
a column shown in one makes the column manual, in the order on screen with the move applied.

**The card's layout**, top to bottom:
- **Goal**: what it is for, one sentence, set once.
- **Done when**: acceptance criteria, one checkable line each.
- **Status**: where the work stands now, one or two plain sentences. **Next step**: the next action.
  The card's own parts are read at a glance: the board refuses long ones (Goal 240 characters,
  Status 200, Next step 160, at most 6 Done when lines of 120); the rest goes in Details.
- **Decisions**: what was decided, why, what was set aside, who decided, and the commits.
- **Details**: anything longer: measurements, links, notes (Markdown).

**Decision**: one choice made while working on a card. Recorded the moment it is made.

**Conversation**: the agent's chat a decision was made in (Claude Code or Codex), uploaded from
the agent's computer with secrets masked. Recording a decision marks its place in it.

**Conversations** (on a card): the chats the owner started there with Claude Code or Codex. Each
runs on the owner's **computer** (the connector), in the board's project, with the owner's own
settings. The owner watches it live, answers its **requests** (what the agent would ask in the
terminal) and writes to it; Stop ends the turn. A conversation is "working", "needs you" (a request
waits), "your turn" (the turn ended) or "stopped" (it failed, or the computer went away mid-turn).
While the computer is offline, no conversation starts. The message field works like the agent's
own: `/` lists its commands, `@` a file of the project, and pictures and files attach (button,
paste or drop).

**Reference**: how a card or a decision is named for an agent: “<title>” · boardchief:<board>/<card>,
and boardchief:<board>/<card>#<decision>.

**Review**: the conversation between the agent and the owner on a card in Review: questions,
steps to check, and turns. The owner marks the card done or sends it back with answers. Done waits
while a step has a problem. **Send back** starts the fix at once: in its conversation (the one that
last worked on the card, a terminal session included) or in a new Claude Code or Codex
conversation. Only while the computer is offline does it send the card back for later.

**Owner** / **Agent**: who did something. Every change is recorded with one of them.

**Swipeview**: the quick review, a deck of every card that waits on the owner. The card in
front is open at its review, one step at a time (each question, each step to check, then the
decision), with what the agent said at its top; the next card lies behind it, blurred, its top
showing. The steps still to come on the front card lie stacked under it, their edges peeking out
below. Left and right answer the step: no / yes, problem / works, skip / send (text is typed on
the card, the swipe sends it), send back / done. Picking an option only marks it (a second press
clears it); the swipe sends it. A choice's last option opens, in place, into a field for the owner's own words. A
swipe that cannot answer yet (nothing picked or typed) gives a little and springs back, and what
still needs an answer shakes. Each answer is kept on the server as it is given, so a reload or
another device opens the card at the first step still to do; Back still changes it. Pulling the front card down sends it away and brings the
next forward; up brings the one before; the deck goes round, so it never ends. Back returns to the
step before. Opened from a card's page, Swipeview holds only that card. A decision can be undone
for five seconds before it is sent. The card page shows the same review as one form.

**Media**: screenshots and videos on a review. The agent attaches proof of the work, or the
variants a question chooses between; the owner attaches what they see to an answer (Attach, or
paste or drop onto a field), and the agent gets those files on its computer with the card.

**Tags**: free words on a card; "owner" and "agent" say who can act. "Your turn" and "Blocked"
are states, not tags: the board shows them from the review and from Blocked by.
