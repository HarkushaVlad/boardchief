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

**Conversation**: the agent's chat a decision was made in (Claude Code, Codex, Antigravity or OpenCode),
uploaded from the agent's computer with secrets masked. Recording a decision marks its place in it.

**Conversations** (on a card): the agents' sessions that worked with the card (called a board
tool on it), from the same archive. They open read-only, as a chat, and follow a session still going
on. The board starts no conversations: the agents run in their own apps (Claude Code, Codex, Antigravity,
OpenCode).
A Claude Projects thread reads the same way: the owner's words without the wrapping the thread puts
around them, what the agent posts to the thread as its messages, and the coordinator, other sessions
and helper agents by name, folded.

**Reference**: how a card or a decision is named for an agent: “<title>” · boardchief:<board>/<card>,
and boardchief:<board>/<card>#<decision>.

**Review**: the conversation between the agent and the owner on a card in Review: questions,
steps to check, and turns. The owner marks the card done or sends it back with answers. Done waits
while a step has a problem. **Send back** returns the card to the agent with what to change: the
next agent that opens the card reads it and fixes it.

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

**Unsorted**: a board's pile of loose notes: the owner writes down ideas, bugs and fixes, with files, in one
go, without deciding what card each one is. When the owner asks, an agent sorts them: one card
per piece of work, notes about one thing merged, a note that belongs to an existing card added to
it. Sorted notes leave Unsorted, naming the cards they went into.

**Media**: pictures, videos and documents on a review or in Unsorted. The agent attaches proof of the work, or the
variants a question chooses between; the owner attaches what they see to an answer (Attach, or
paste or drop onto a field), and the agent gets those files with the card.

**Tags**: optional free topic words on a card. "Your turn" and "Blocked" are states, not tags:
the board shows them from the review and from Blocked by.

**Type**: what kind of card it is (`feature`, `bug`, `refactor`, `chore`, `docs`, `idea`). Shown
quietly on board tiles and editable on the card page; used instead of putting card kinds in tags.

**Color**: optional card tint on the board (`red`, `orange`, `yellow`, `green`, `blue`, `purple`;
none by default) for visual grouping or highlighting.

**Branch**: the git branch a card's work lives on, when not on the default branch. Any readable
name; several cards may share one.

**Commits**: commit hashes tied to a card, either captured automatically from `BoardChief-Card`
trailers in agent sessions or passed on hand-over / update.
