// Talking to the board's server, and keeping a board fresh while it is open.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Board, Card, CardWithDecisions, Decision, Media } from "../core/model.ts";
import type { CardSessionLink, DecisionLink } from "../core/conversation.ts";
import type { Run, RunItem } from "../core/run.ts";
import { reportProblem } from "./ui.tsx";

export class ApiError extends Error {}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(`/api${path}`, {
    ...init,
    headers: { "Content-Type": "application/json", ...init.headers },
  });
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new ApiError(body.error ?? `The server answered ${response.status}.`);
  return body as T;
}

export const send = <T,>(path: string, method: string, body?: unknown) =>
  api<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

/** Sends a picture or video to a board; the server keeps pictures small (WebP, 2560px). */
export async function uploadMedia(boardId: string, file: File): Promise<Media> {
  const { media } = await api<{ media: Media }>(`/boards/${encodeURIComponent(boardId)}/media`, {
    method: "POST",
    body: file,
    headers: { "Content-Type": file.type, "x-file-name": encodeURIComponent(file.name) },
  });
  return media;
}

export interface BoardData {
  board: Board;
  cards: Card[];
  decisions: Decision[];
  /** Conversations at work on the board's cards, or waiting on the owner. */
  runs: Run[];
  /** The computer that runs the board's agents, while it is connected. */
  computer: string | null;
}

let socket: WebSocket | null = null;
const listeners = new Set<() => void>();
/** The conversations this page watches, with what it has of each (the rev it saw last). */
const watched = new Map<string, { rev: number; listeners: Set<(run: Run, items: RunItem[]) => void> }>();

/**
 * Calls `onChange` whenever anything on the server changes, from this page or anywhere else. One
 * socket serves the whole page and stays open while it lives; when it drops, it comes back and the
 * page reads again, in case it missed a change.
 */
function useServerChanges(onChange: () => void) {
  useEffect(() => {
    listeners.add(onChange);
    openSocket();
    return () => { listeners.delete(onChange); };
  }, [onChange]);
}

function openSocket(retry = 0) {
  if (socket) return;
  const url = new URL("/api/socket", window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(url);
  const notify = () => { for (const listener of listeners) listener(); };
  const open = socket;
  socket.addEventListener("open", () => {
    if (retry) notify();
    retry = 0;
    // Watched again from what each already has: nothing streamed while away is lost.
    for (const [id, entry] of watched) open.send(JSON.stringify({ watch: id, since: entry.rev }));
  });
  socket.addEventListener("message", (event) => {
    const data = String(event.data);
    if (data === "changed") return notify();
    const message = JSON.parse(data) as { type: "run"; run: Run; items: RunItem[] } | { type: "session"; agent: string; sessionId: string };
    if (message.type === "session") {
      for (const listener of sessionListeners) listener(message.agent, message.sessionId);
      return;
    }
    const entry = watched.get(message.run.id);
    if (!entry) return;
    entry.rev = Math.max(entry.rev, message.run.rev);
    for (const listener of entry.listeners) listener(message.run, message.items);
  });
  socket.addEventListener("close", () => {
    socket = null;
    window.setTimeout(() => openSocket(retry + 1), Math.min(10_000, 500 * 2 ** retry));
  });
}

/** Pages told when a conversation in the archive grows (an agent in a terminal said more). */
const sessionListeners = new Set<(agent: string, sessionId: string) => void>();

export function useSessionGrowth(listener: (agent: string, sessionId: string) => void) {
  const latest = useRef(listener);
  latest.current = listener;
  useEffect(() => {
    const call = (agent: string, sessionId: string) => latest.current(agent, sessionId);
    sessionListeners.add(call);
    openSocket();
    return () => { sessionListeners.delete(call); };
  }, []);
}

/** Keeps a conversation started from the board live: its run and its items as the agent streams them. */
export function useRun(runId: string) {
  const [run, setRun] = useState<Run | null>(null);
  const [items, setItems] = useState<RunItem[]>([]);
  useEffect(() => {
    setRun(null);
    setItems([]);
    const listener = (next: Run, changed: RunItem[]) => {
      setRun(next);
      if (!changed.length) return;
      setItems((before) => {
        const byKey = new Map(before.map((item) => [item.key, item]));
        for (const item of changed) byKey.set(item.key, item);
        return [...byKey.values()].sort((a, b) => a.seq - b.seq);
      });
    };
    const entry = watched.get(runId) ?? { rev: 0, listeners: new Set() };
    entry.rev = 0;
    entry.listeners.add(listener);
    watched.set(runId, entry);
    openSocket();
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ watch: runId, since: 0 }));
    return () => {
      entry.listeners.delete(listener);
      if (entry.listeners.size) return;
      watched.delete(runId);
      if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ unwatch: runId }));
    };
  }, [runId]);
  return { run, items };
}

/** An agent's own session (in a terminal) that worked with a card. */
export interface CardSession extends CardSessionLink {
  title: string | null;
  updatedAt: string | null;
  /** How many other cards it worked with. */
  otherCards: number;
}

export interface CardRuns {
  runs: Run[];
  sessions: CardSession[];
  computer: string | null;
}

/** The conversations of a card, and whether the computer that runs them is there. */
export function useCardRuns(boardId: string, cardId: string) {
  const [data, setData] = useState<CardRuns | null>(null);
  const reload = useCallback(() => {
    api<CardRuns>(cardApi(boardId, cardId, "/runs")).then(setData, (failure: unknown) => reportProblem(failure, "Could not read the conversations"));
  }, [boardId, cardId]);
  useEffect(reload, [reload]);
  useServerChanges(reload);
  // A terminal session that just worked with this card joins the list.
  useSessionGrowth(reload);
  return data;
}

export function useBoard(boardId: string) {
  const [data, setData] = useState<BoardData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    api<BoardData>(`/boards/${encodeURIComponent(boardId)}`)
      .then((next) => { setData(next); setError(null); })
      .catch((failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)));
  }, [boardId]);
  useEffect(reload, [reload]);
  useServerChanges(reload);
  return { data, error, reload, setData };
}

export function useCard(boardId: string, cardId: string) {
  const [card, setCard] = useState<CardWithDecisions | null>(null);
  const [conversations, setConversations] = useState<Record<string, DecisionLink>>({});
  const [error, setError] = useState<string | null>(null);
  const reload = useCallback(() => {
    api<{ card: CardWithDecisions; conversations: Record<string, DecisionLink> }>(`/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}`)
      .then((next) => { setCard(next.card); setConversations(next.conversations); setError(null); })
      .catch((failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)));
  }, [boardId, cardId]);
  useEffect(reload, [reload]);
  useServerChanges(reload);
  return { card, conversations, error, reload };
}

export function boardPath(boardId: string) {
  return `/b/${encodeURIComponent(boardId)}`;
}

export function cardPath(boardId: string, cardId: string) {
  return `${boardPath(boardId)}/c/${encodeURIComponent(cardId)}`;
}

export function cardApi(boardId: string, cardId: string, rest = "") {
  return `/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}${rest}`;
}
