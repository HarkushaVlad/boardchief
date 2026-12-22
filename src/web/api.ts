// Talking to the board's server, and keeping a board fresh while it is open.
import { useCallback, useEffect, useRef, useState } from "react";
import type { Board, Card, CardWithDecisions, Decision, Media } from "../core/model.ts";
import type { CardSessionLink, DecisionLink } from "../core/conversation.ts";
import { reportProblem } from "./ui.tsx";

export class ApiError extends Error {}

/**
 * The demo (/demo): made-up boards, a fresh copy on the server for every page load, so anything
 * clicked is gone on reload. The page then talks to that copy's API, and hears no live updates.
 */
export const DEMO = window.location.pathname === "/demo" || window.location.pathname.startsWith("/demo/");
let base = "/api";

/** Asks the server for this page's copy of the demo boards. */
export async function startDemo(): Promise<void> {
  // Drafts left from an earlier visit belong to boards that are gone now.
  for (const key of Object.keys(localStorage)) if (/^(unsorted-draft|review-draft):.*\b(zerno|homelab)\b/u.test(key)) localStorage.removeItem(key);
  const response = await fetch("/api/demo", { method: "POST" });
  if (!response.ok) throw new ApiError(`The demo did not start: the server answered ${response.status}.`);
  base = `/api/demo/${((await response.json()) as { id: string }).id}`;
}

/** The server's address for an API path, in the demo too. */
export const apiUrl = (path: string) => `${base}${path}`;

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(apiUrl(path), {
    ...init,
    headers: { "Content-Type": "application/json", ...init.headers },
  });
  // The demo hears no socket: a change it makes reads the page again itself.
  if (DEMO && init.method && init.method !== "GET") queueMicrotask(() => { for (const listener of listeners) listener(); });
  if (response.status === 204) return undefined as T;
  const body = await response.json().catch(() => ({})) as { error?: string };
  if (!response.ok) throw new ApiError(body.error ?? `The server answered ${response.status}.`);
  return body as T;
}

export const send = <T,>(path: string, method: string, body?: unknown) =>
  api<T>(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

/** Sends a picture, video or document to a board; the server keeps pictures small (WebP, 2560px). */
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
  /** Notes in Unsorted, waiting for an agent to sort them into cards. */
  unsorted: number;
}

let socket: WebSocket | null = null;
const listeners = new Set<() => void>();

/**
 * Calls `onChange` whenever anything on the server changes, from this page or anywhere else. One
 * socket serves the whole page and stays open while it lives; when it drops, it comes back and the
 * page reads again, in case it missed a change.
 */
export function useServerChanges(onChange: () => void) {
  useEffect(() => {
    listeners.add(onChange);
    openSocket();
    return () => { listeners.delete(onChange); };
  }, [onChange]);
}

function openSocket(retry = 0) {
  if (socket || DEMO) return;
  const url = new URL("/api/socket", window.location.href);
  url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
  socket = new WebSocket(url);
  const notify = () => { for (const listener of listeners) listener(); };
  socket.addEventListener("open", () => {
    if (retry) notify();
    retry = 0;
  });
  socket.addEventListener("message", (event) => {
    const data = String(event.data);
    if (data === "changed") return notify();
    const message = JSON.parse(data) as { type: "session"; agent: string; sessionId: string };
    for (const listener of sessionListeners) listener(message.agent, message.sessionId);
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

/** An agent's session that worked with a card. */
export interface CardSession extends CardSessionLink {
  title: string | null;
  updatedAt: string | null;
  /** How many other cards it worked with. */
  otherCards: number;
}

/** The agents' sessions that worked with a card, newest first. */
export function useCardSessions(boardId: string, cardId: string) {
  const [sessions, setSessions] = useState<CardSession[] | null>(null);
  const reload = useCallback(() => {
    api<{ sessions: CardSession[] }>(cardApi(boardId, cardId, "/sessions")).then((data) => setSessions(data.sessions), (failure: unknown) => reportProblem(failure, "Could not read the conversations"));
  }, [boardId, cardId]);
  useEffect(reload, [reload]);
  // A session that just worked with this card joins the list.
  useSessionGrowth(reload);
  return sessions;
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
