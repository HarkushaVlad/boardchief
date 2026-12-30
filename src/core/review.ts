// The review conversation on a card. The agent asks: a note, questions to decide and steps to
// check, which puts the card in Review, waiting on the owner. The owner answers — on the card or
// in Swipeview — and decides: done, send back to the agent, or answer and keep going.
import { STATUS_LABELS, type Actor, type Media, type Review, type ReviewCheck, type ReviewQuestion, type ReviewTurn, type Status } from "./model.ts";
import { InvalidError } from "./store-errors.ts";

const THREAD_LIMIT = 60;
const MAX_QUESTIONS = 12;
const MAX_CHECKS = 20;
const MAX_OPTIONS = 8;

export const OWNER_VERDICTS = ["done", "send-back", "answer", "save", "move"] as const;
/** Columns the owner can move a reviewed card to with "move". */
export const MOVE_TARGETS = ["backlog", "todo", "in-progress", "archived"] as const satisfies readonly Status[];
/**
 * done: the work is accepted (Done). send-back: the agent must change something (Todo).
 * answer: answers for the agent, the card goes back to Todo to continue. save: keep answers and
 * ticks without deciding yet; the card stays in Review, waiting on the owner. move: put the card in
 * another column (moveTo) with whatever was answered; nobody is waited on.
 */
export type OwnerVerdict = (typeof OWNER_VERDICTS)[number];

export interface AskInput {
  note?: string | null;
  /** Proof of the work, shown with the note. */
  media?: Media[];
  questions?: Array<{ prompt: string; kind: ReviewQuestion["kind"]; options?: string[]; media?: Media[] }>;
  checks?: Array<string | { text: string; media?: Media[] }>;
  commits?: string[];
  agent?: string | null;
}

export interface RespondInput {
  verdict: OwnerVerdict;
  /** Answers by question id; null takes an answer back. */
  answers?: Record<string, string | null>;
  /** Steps by id: true when it works; a text when it does not, saying what is wrong; false takes the result back. */
  checks?: Record<string, true | false | string>;
  comment?: string | null;
  /** Pictures or videos the owner attaches: what they see, what it should look like. */
  media?: Media[];
  /** The column for "move". */
  moveTo?: Status;
  /** The owner said it in a conversation with the agent, which records it. */
  inChat?: boolean;
}

export function emptyReview(): Review {
  return { waitingOn: null, questions: [], checks: [], thread: [] };
}

function appended(thread: ReviewTurn[], turn: ReviewTurn): ReviewTurn[] {
  return [...thread, turn].slice(-THREAD_LIMIT);
}

function question(input: { prompt: string; kind: ReviewQuestion["kind"]; options?: string[]; media?: Media[] }, index: number): ReviewQuestion {
  const base = questionBase(input, index);
  return input.media?.length ? { ...base, media: input.media } : base;
}

function questionBase(input: { prompt: string; kind: ReviewQuestion["kind"]; options?: string[] }, index: number): ReviewQuestion {
  const prompt = input.prompt?.trim();
  if (!prompt) throw new InvalidError("Every question needs its prompt.");
  if (!["choice", "yes-no", "text"].includes(input.kind)) throw new InvalidError("A question is choice, yes-no or text.");
  if (input.kind !== "choice") {
    if (input.options?.length) throw new InvalidError("Only choice questions have options.");
    return { id: `q${index + 1}`, prompt, kind: input.kind, answer: null };
  }
  const options = [...new Set((input.options ?? []).map((option) => option.trim()).filter(Boolean))];
  if (options.length < 2 || options.length > MAX_OPTIONS) throw new InvalidError(`A choice question needs 2 to ${MAX_OPTIONS} different options.`);
  return { id: `q${index + 1}`, prompt, kind: "choice", options, answer: null };
}

/** The agent asks. Questions or checks start a new round; a note alone replies within it. */
export function ask(previous: Review | null, input: AskInput, at: string): Review {
  const before = previous ?? emptyReview();
  const questions = (input.questions ?? []).map(question);
  const checks = (input.checks ?? []).map((check) => (typeof check === "string" ? { text: check.trim() } : { ...check, text: check.text?.trim() ?? "" })).filter((check) => check.text);
  if (questions.length > MAX_QUESTIONS) throw new InvalidError(`At most ${MAX_QUESTIONS} questions at a time.`);
  if (checks.length > MAX_CHECKS) throw new InvalidError(`At most ${MAX_CHECKS} steps at a time.`);
  const note = input.note?.trim() || null;
  const newRound = input.questions !== undefined || input.checks !== undefined;
  if (!newRound && !note && !input.media?.length) throw new InvalidError("Ask something: a note, questions or steps to check.");
  return {
    waitingOn: "owner",
    questions: newRound ? questions : before.questions,
    // Handed over again with the same steps: a step that had a problem is the owner's to check again
    // (what was wrong stays in the thread).
    checks: newRound
      ? checks.map((check, index) => ({ id: `c${index + 1}`, text: check.text, done: false, problem: null, ...(check.media?.length ? { media: check.media } : {}) }))
      : before.checks.map((check) => (check.problem ? { ...check, problem: null } : check)),
    thread: appended(before.thread, { at, by: "agent", kind: "note", text: note ?? askedLine(questions.length, checks.length), ...(input.media?.length ? { media: input.media } : {}), ...(input.agent ? { agent: input.agent } : {}) }),
  };
}

function askedLine(questions: number, checks: number) {
  const parts = [
    questions ? `${questions} ${questions === 1 ? "question" : "questions"}` : null,
    checks ? `${checks} ${checks === 1 ? "step" : "steps"} to check` : null,
  ].filter(Boolean);
  return parts.length ? `Asked ${parts.join(" and ")}.` : null;
}

/** The owner answers. Returns the review and the column the card moves to (null: it stays). */
export function respond(previous: Review | null, input: RespondInput, at: string, title: string): { review: Review; status: Status | null } {
  if (!(OWNER_VERDICTS as readonly string[]).includes(input.verdict)) throw new InvalidError(`verdict must be one of: ${OWNER_VERDICTS.join(", ")}.`);
  const before = previous ?? emptyReview();
  const comment = input.comment?.trim() || null;
  const moveTo = input.verdict === "move" ? input.moveTo : undefined;
  if (input.verdict === "move" && !(MOVE_TARGETS as readonly string[]).includes(moveTo ?? "")) throw new InvalidError(`Move to one of: ${MOVE_TARGETS.join(", ")}.`);

  const answers = new Map<string, string>();
  const unanswered = new Set<string>();
  for (const [id, raw] of Object.entries(input.answers ?? {})) {
    const asked = before.questions.find((entry) => entry.id === id);
    if (!asked) throw new InvalidError(`No question ${id} on ${title}.`);
    if (raw === null) { unanswered.add(id); continue; }
    const answer = raw.trim();
    if (!answer) continue;
    // A choice is answered with one of its options, or in the owner's own words when none fits.
    if (asked.kind === "yes-no" && answer !== "yes" && answer !== "no") throw new InvalidError(`Answer ${id} with yes or no.`);
    answers.set(id, answer);
  }
  const checked = new Map<string, true | string>();
  const unchecked = new Set<string>();
  for (const [id, value] of Object.entries(input.checks ?? {})) {
    if (!before.checks.some((entry) => entry.id === id)) throw new InvalidError(`No step ${id} on ${title}.`);
    if (value === false) unchecked.add(id);
    else checked.set(id, value === true ? true : String(value).trim() || "Does not work.");
  }
  const media = input.media?.length ? input.media : undefined;
  if ((input.verdict === "send-back" || input.verdict === "answer") && !comment && !media && !answers.size && ![...checked.values()].some((value) => value !== true)) {
    throw new InvalidError("Say what the agent should do: a comment, an answer or a step that fails.");
  }

  const questions = before.questions.map((entry) => (answers.has(entry.id) ? { ...entry, answer: answers.get(entry.id)! } : unanswered.has(entry.id) ? { ...entry, answer: null } : entry));
  const checks: ReviewCheck[] = before.checks.map((entry) => {
    const value = checked.get(entry.id);
    if (unchecked.has(entry.id)) return { ...entry, done: false, problem: null };
    if (value === undefined) return entry;
    return value === true ? { ...entry, done: true, problem: null } : { ...entry, done: false, problem: value };
  });
  // Done means every step works: a step with a problem goes back to the agent first, or is taken back.
  const failing = checks.filter((entry) => entry.problem);
  if (input.verdict === "done" && failing.length) {
    throw new InvalidError(`${failing.length === 1 ? "A step has" : `${failing.length} steps have`} a problem (${failing.map((entry) => `“${entry.text}”`).join(", ")}): send the card back to the agent, or take the problem back, before marking it done.`);
  }
  if (input.verdict === "save") {
    // Kept, not sent: marked saved so the owner still sees them as their own to change.
    const mark = <T extends { id: string; saved?: boolean }>(entry: T, given: boolean, taken: boolean): T => {
      if (given) return { ...entry, saved: true };
      if (!taken) return entry;
      const { saved: _, ...rest } = entry;
      return rest as T;
    };
    return {
      review: {
        ...before,
        questions: questions.map((entry) => mark(entry, answers.has(entry.id), unanswered.has(entry.id))),
        checks: checks.map((entry) => mark(entry, checked.has(entry.id), unchecked.has(entry.id))),
      },
      status: null,
    };
  }
  const lines = [
    comment,
    ...questions.filter((entry) => entry.answer && (answers.has(entry.id) || entry.saved)).map((entry) => `${entry.prompt} → ${entry.answer}`),
    ...checks.filter((entry) => entry.problem && (checked.get(entry.id) !== undefined || entry.saved)).map((entry) => `✗ ${entry.text}: ${entry.problem}`),
  ].filter(Boolean);
  if (moveTo) lines.push(`Moved to ${STATUS_LABELS[moveTo]}.`);
  const kind: ReviewTurn["kind"] = input.verdict === "done" ? "approved" : input.verdict === "send-back" ? "changes-requested" : input.verdict === "move" ? "moved" : "answered";
  return {
    review: {
      waitingOn: input.verdict === "done" || input.verdict === "move" ? null : "agent",
      // Sent now: nothing is only saved any more.
      questions: questions.map(({ saved: _, ...entry }) => entry),
      checks: checks.map(({ saved: _, ...entry }) => entry),
      thread: appended(before.thread, { at, by: "owner" satisfies Actor, kind, text: lines.join("\n\n") || null, ...(media ? { media } : {}), ...(input.inChat ? { inChat: true as const } : {}) }),
    },
    status: moveTo ?? (input.verdict === "done" ? "done" : "todo"),
  };
}
