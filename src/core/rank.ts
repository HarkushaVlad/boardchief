// Manual order as fractional keys: a card placed between two others gets a key that sorts between
// theirs, so a move rewrites one row and never renumbers a column.
const DIGITS = "0123456789abcdefghijklmnopqrstuvwxyz";
const BASE = DIGITS.length;
const MIDDLE = DIGITS[BASE >> 1]!;

function digit(key: string, index: number, fallback: number): number {
  const char = key[index];
  return char === undefined ? fallback : DIGITS.indexOf(char);
}

/** A key strictly between `before` and `after`; null means the start or the end of the list. */
export function rankBetween(before: string | null, after: string | null): string {
  if (before !== null && after !== null && before >= after) {
    throw new Error(`rankBetween: "${before}" must sort before "${after}".`);
  }
  let key = "";
  for (let index = 0; ; index += 1) {
    const low = before === null ? 0 : digit(before, index, 0);
    const high = after === null ? BASE : digit(after, index, BASE);
    if (high - low > 1) return key + DIGITS[(low + high) >> 1];
    key += DIGITS[low];
    // Once the prefix is below `after`, any digit above `before`'s fits.
    if (low < high) after = null;
  }
}

/** Keys for n cards in a row, spread out so later inserts stay short. */
export function spreadRanks(count: number): string[] {
  const keys: string[] = [];
  let previous: string | null = null;
  for (let index = 0; index < count; index += 1) {
    previous = rankBetween(previous, null);
    keys.push(previous);
  }
  return keys;
}

export const FIRST_RANK = MIDDLE;
