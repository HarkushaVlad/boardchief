# BoardChief: the words it uses

**Board**: one project's work: its cards and their history.

**Card**: one piece of work that can be done and checked on its own.

**Group**: a card that holds other cards, one level deep. Its own column is its own; its cards
keep theirs.

**Column** (status): where a card is in the flow. Backlog (everything not chosen yet) → Todo
(chosen to do next; agents take work from here) → In Progress → Review (the owner checks) → Done.
Archived keeps cards out of the way.

**Manual order**: the owner's order of cards in a column, kept as fractional keys so a move
changes one card. Other sorts (last changed, newest, oldest, title) are views and never change it.

**The card's layout**, top to bottom:
- **Goal**: what it is for, 1–3 sentences, set once.
- **Done when**: acceptance criteria, one checkable line each.
- **Status**: where the work stands now. **Next step**: the next concrete action.
- **Decisions**: what was decided, why, what was set aside, who decided, and the commits.
- **Details**: anything longer: measurements, links, notes (Markdown).

**Decision**: one choice made while working on a card. Recorded the moment it is made.

**Conversation**: the agent's chat a decision was made in (Claude Code or Codex), uploaded from
the agent's computer with secrets masked. Recording a decision marks its place in it.

**Reference**: how a card or a decision is named for an agent: “<title>” · boardchief:<board>/<card>,
and boardchief:<board>/<card>#<decision>.

**Review**: the conversation between the agent and the owner on a card in Review: questions,
steps to check, and turns. The owner marks the card done or sends it back with answers.

**Owner** / **Agent**: who did something. Every change is recorded with one of them.

**Swipeview**: the quick review: the cards that wait on the owner, one step at a time: each question, each step
to check, then the decision. Right is yes / works / done, left is no / problem / send back, up is
skip or later. A decision can be undone for five seconds before it is sent. The card page shows
the same review as one form.
