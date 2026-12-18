// How cards in a column are ordered. Manual order is the board's own; the others are views.
import type { Card } from "../core/model.ts";

export const SORTS = {
  manual: { label: "Manual", hint: "Your order: drag to change it" },
  updated: { label: "Last changed", hint: "Most recently changed first" },
  newest: { label: "Newest", hint: "Most recently created first" },
  oldest: { label: "Oldest", hint: "Created longest ago first" },
  title: { label: "Title", hint: "A to Z" },
} as const;

export type SortKey = keyof typeof SORTS;

export function isSortKey(value: unknown): value is SortKey {
  return typeof value === "string" && value in SORTS;
}

const collator = new Intl.Collator(undefined, { sensitivity: "base", numeric: true });

export function sortCards(cards: Card[], sort: SortKey): Card[] {
  const sorted = [...cards];
  switch (sort) {
    case "manual": return sorted.sort((a, b) => (a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : 0));
    case "updated": return sorted.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    case "newest": return sorted.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    case "oldest": return sorted.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    case "title": return sorted.sort((a, b) => collator.compare(a.title, b.title));
  }
}

/** The view's choice per board, kept in this browser. */
export function storedSort(boardId: string): SortKey {
  const value = localStorage.getItem(`boardchief:sort:${boardId}`);
  return isSortKey(value) ? value : "manual";
}

export function storeSort(boardId: string, sort: SortKey) {
  localStorage.setItem(`boardchief:sort:${boardId}`, sort);
}
